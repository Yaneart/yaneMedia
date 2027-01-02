use super::*;
use axum::{body::Bytes, http::StatusCode};
use http_body_util::{BodyExt, Full};
use hyper::{Response, body::Incoming, client::conn::http1};
use hyper_util::rt::TokioIo;
use media_engine::FailureCode::*;
use std::{
    collections::HashMap,
    net::{IpAddr, SocketAddr},
    sync::Mutex,
    time::{Duration, SystemTime},
};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    net::{TcpStream, UnixStream, lookup_host},
    time::{Instant, sleep_until, timeout},
};
use tokio_rustls::{
    TlsConnector,
    rustls::{ClientConfig, RootCertStore, pki_types::ServerName},
};
use tokio_util::task::AbortOnDropHandle;

type Result<T> = std::result::Result<T, FailureCode>;
const INVALID: FailureCode = ProviderInvalidResponse;
const DOWN: FailureCode = ProviderUnavailable;

pub(super) struct Reply {
    pub url: Url,
    pub status: StatusCode,
    pub headers: HeaderMap,
    pub bytes: Vec<u8>,
}

struct Pending {
    response: Response<Incoming>,
    // Hyper's connection driver must stop even when a body or its caller is dropped.
    _driver: AbortOnDropHandle<std::result::Result<(), hyper::Error>>,
}

pub(super) struct Network {
    happ: String,
    direct: String,
    #[cfg(test)]
    pub(super) answers: Option<Vec<IpAddr>>,
    pub(super) tls: TlsConnector,
    artwork_pauses: Mutex<HashMap<String, Instant>>,
    pauses: Mutex<HashMap<String, Instant>>,
    bypass: Mutex<HashMap<String, Instant>>,
}

// Aderom moved its public iframe. Only the headerless status check may cross origins.
fn aderom_redirect(req: &Request, next: &Url) -> bool {
    let Some(id) = req.url.as_str().strip_prefix("https://gencit.info/tvb/") else {
        return false;
    };
    req.streaming
        && req.optional
        && req.limit == 0
        && req.headers.is_empty()
        && (1..=12).contains(&id.len())
        && id.bytes().all(|b| b.is_ascii_digit())
        && next.as_str().strip_prefix("https://ceramet.net/tvb/") == Some(id)
}

fn pause(map: &Mutex<HashMap<String, Instant>>, key: &str, delay: Duration) {
    let mut map = map.lock().unwrap();
    let now = Instant::now();
    map.retain(|_, end| *end > now);
    if map.len() < 64 || map.contains_key(key) {
        let end = map.entry(key.into()).or_insert(now);
        *end = (*end).max(now + delay);
    }
}

fn remaining(map: &Mutex<HashMap<String, Instant>>, key: &str) -> Option<Instant> {
    map.lock()
        .unwrap()
        .get(key)
        .copied()
        .filter(|end| *end > Instant::now())
}

fn retry_after(s: &str) -> Option<Duration> {
    s.parse().ok().map(Duration::from_secs).or_else(|| {
        httpdate::parse_http_date(s)
            .ok()
            .map(|date| date.duration_since(SystemTime::now()).unwrap_or_default())
    })
}

fn cooldown(status: StatusCode, headers: &HeaderMap) -> Option<Duration> {
    if status != 429 && !status.is_server_error() {
        return None;
    }
    headers
        .get(RETRY_AFTER)
        .and_then(|v| v.to_str().ok())
        .and_then(retry_after)
        .or_else(|| (status == 429).then_some(Duration::from_secs(1)))
}

// AniList can return a successful HTTP status with a GraphQL rate-limit error.
// Preserve the original response for the engine's error classification.
fn anilist_cooldown(bytes: &[u8]) -> Option<Duration> {
    let doc: Value = serde_json::from_slice(bytes).ok()?;
    let errors = doc["errors"].as_array()?;
    let mut limited = false;
    for error in errors {
        let ext = &error["extensions"];
        let headers = &ext["http"]["headers"];
        for (name, scale) in [("retryAfterMs", 0.001), ("retryAfterSeconds", 1.0)] {
            let v = &ext[name];
            if let Some(n) = v.as_f64().or_else(|| v.as_str()?.parse().ok())
                && n.is_finite()
                && n >= 0.0
            {
                return Some(Duration::from_secs_f64((n * scale).min(30.0)));
            }
        }
        for hint in [
            &ext["retryAfter"],
            &headers["retry-after"],
            &headers["Retry-After"],
        ] {
            if let Some(d) = hint
                .as_u64()
                .map(Duration::from_secs)
                .or_else(|| retry_after(hint.as_str()?))
            {
                return Some(d);
            }
        }
        limited |= [&error["status"], &ext["status"], &ext["http"]["status"]]
            .iter()
            .any(|v| **v == 429 || **v == "429");
        for field in [&ext["code"], &error["message"]] {
            let text = field
                .as_str()
                .unwrap_or_default()
                .to_ascii_lowercase()
                .replace([' ', '_', '-'], "");
            limited |= ["ratelimit", "toomanyrequests", "throttl"]
                .iter()
                .any(|s| text.contains(s));
        }
    }
    limited.then_some(Duration::from_secs(1))
}

impl Network {
    pub(super) fn proxy_enabled(&self) -> bool {
        !self.happ.is_empty()
    }
    pub(super) fn new(happ: String, direct: String) -> std::result::Result<Self, &'static str> {
        for socket in [&happ, &direct] {
            if !socket.is_empty()
                && (!socket.starts_with('/') || !(2..=105).contains(&socket.len()))
            {
                return Err("invalid media egress socket");
            }
        }
        let direct = if happ.is_empty() || happ == direct {
            String::new()
        } else {
            direct
        };
        let roots = RootCertStore::from_iter(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
        let config = ClientConfig::builder_with_provider(Arc::new(
            tokio_rustls::rustls::crypto::aws_lc_rs::default_provider(),
        ))
        .with_safe_default_protocol_versions()
        .expect("TLS versions")
        .with_root_certificates(roots)
        .with_no_client_auth();
        Ok(Self {
            happ,
            direct,
            #[cfg(test)]
            answers: None,
            tls: TlsConnector::from(Arc::new(config)),
            artwork_pauses: Mutex::default(),
            pauses: Mutex::default(),
            bypass: Mutex::default(),
        })
    }

    pub(super) async fn fetch(&self, mut req: Request) -> Result<Reply> {
        let mut visited = Vec::new();
        loop {
            if !policy::valid(&req.url) || visited.contains(&req.url) {
                return Err(INVALID);
            }
            let host = req.url.host_str().unwrap();
            while let Some(end) = remaining(&self.pauses, host) {
                sleep_until(end).await
            }
            let mut pending = self.route(&req, false).await?;
            let response = &mut pending.response;
            let status = response.status();
            let headers = response.headers().clone();
            if let Some(delay) = cooldown(status, &headers) {
                pause(&self.pauses, host, delay.min(Duration::from_secs(30)))
            }
            if matches!(status.as_u16(), 301 | 302 | 303 | 307 | 308) {
                let location = headers
                    .get(LOCATION)
                    .and_then(|v| v.to_str().ok())
                    .ok_or(INVALID)?;
                let next = req.url.join(location).map_err(|_| INVALID)?;
                // Never forward provider credentials, POST data or custom headers to another origin.
                if visited.len() >= req.redirects
                    || (next.origin() != req.url.origin() && !aderom_redirect(&req, &next))
                    || req.body.is_some()
                {
                    return Err(INVALID);
                }
                visited.push(req.url);
                req.url = next;
                continue;
            }
            let bytes = match status.as_u16() {
                200..=299 => bounded(response, req.limit).await?,
                404 if req.optional => b"null".to_vec(),
                401 | 403 => return Err(ProviderUnauthorized),
                429 => return Err(ProviderRateLimited),
                500.. => return Err(DOWN),
                _ => return Err(ProviderError),
            };
            if host == "graphql.anilist.co"
                && status.is_success()
                && let Some(delay) = anilist_cooldown(&bytes)
            {
                pause(&self.pauses, host, delay.min(Duration::from_secs(30)));
            }
            return Ok(Reply {
                url: req.url,
                status,
                headers,
                bytes,
            });
        }
    }

    async fn route(&self, req: &Request, artwork: bool) -> Result<Pending> {
        let replay = req.body.as_ref().is_none_or(|b| {
            b["operationName"].is_null()
                && b["query"].as_str().is_some_and(|s| {
                    let s = s.trim_start();
                    s.starts_with('{')
                        || s.split(|c: char| !c.is_ascii_alphanumeric() && c != '_')
                            .next()
                            == Some("query")
                })
        });
        if self.direct.is_empty() || !replay {
            return self.open(req, false).await;
        }
        let origin = req.url.origin().ascii_serialization();
        let shiki = matches!(req.url.host_str(), Some("shikimori.io" | "shikimori.one"));
        let ms = if artwork {
            3000
        } else if shiki {
            1500
        } else if req.streaming {
            1900
        } else {
            900
        };
        for _ in 0..if shiki && !artwork { 3 } else { 1 } {
            if remaining(&self.bypass, &origin).is_some() {
                break;
            }
            match timeout(Duration::from_millis(ms), self.open(req, false)).await {
                Ok(Ok(r)) => {
                    self.bypass.lock().unwrap().remove(&origin);
                    return Ok(r);
                }
                Ok(Err(ProviderUnavailable)) | Err(_) => (),
                Ok(Err(e)) => return Err(e),
            }
        }
        let result = self.open(req, true).await?;
        if result.response.status().is_success() && remaining(&self.bypass, &origin).is_none() {
            pause(&self.bypass, &origin, Duration::from_secs(15));
        }
        Ok(result)
    }

    async fn open(&self, req: &Request, direct: bool) -> Result<Pending> {
        // Only the isolated contract binary accepts synthetic HTTP over this socket.
        #[cfg(feature = "contract-metadata")]
        if self.happ == "/fixture/providers.sock" {
            return Self::exchange(
                UnixStream::connect(&self.happ).await.map_err(|_| DOWN)?,
                &req.url,
                &req.headers,
                req.body.as_ref(),
            )
            .await;
        }
        let port = req.url.port_or_known_default().ok_or(INVALID)?;
        let host = req.url.host_str().unwrap();
        let ips = match req.url.host().unwrap() {
            url::Host::Ipv4(ip) => vec![ip.into()],
            url::Host::Ipv6(ip) => vec![ip.into()],
            _ if direct => timeout(Duration::from_millis(1500), self.resolve_direct(host))
                .await
                .map_err(|_| DOWN)??,
            #[cfg(test)]
            _ if self.answers.is_some() => self.answers.clone().unwrap(),
            _ => lookup_host((host, port))
                .await
                .map_err(|_| DOWN)?
                .map(|addr| addr.ip())
                .collect(),
        };
        let addr = address(ips, port)?;
        self.send(
            &req.url,
            &req.headers,
            req.body.as_ref(),
            if direct { &self.direct } else { &self.happ },
            addr,
        )
        .await
    }

    // Resolve through the direct tunnel even if the system resolver is stuck behind Happ.
    async fn resolve_direct(&self, host: &str) -> Result<Vec<IpAddr>> {
        let mut url = Url::parse("https://1.1.1.1/dns-query").unwrap();
        url.query_pairs_mut()
            .append_pair("name", host)
            .append_pair("type", "A");
        let mut headers = HeaderMap::new();
        headers.insert(ACCEPT, HeaderValue::from_static("application/dns-json"));
        let mut pending = self
            .send(
                &url,
                &headers,
                None,
                &self.direct,
                ([1, 1, 1, 1], 443).into(),
            )
            .await?;
        if !pending.response.status().is_success() {
            return Err(DOWN);
        }
        let data: Value = serde_json::from_slice(&bounded(&mut pending.response, 65536).await?)
            .map_err(|_| DOWN)?;
        if data["Status"] != 0 {
            return Err(DOWN);
        }
        data["Answer"]
            .as_array()
            .ok_or(DOWN)?
            .iter()
            .filter(|v| v["type"] == 1)
            .map(|v| {
                v["data"]
                    .as_str()
                    .ok_or(DOWN)?
                    .parse()
                    .map(IpAddr::V4)
                    .map_err(|_| DOWN)
            })
            .collect()
    }

    async fn send(
        &self,
        url: &Url,
        headers: &HeaderMap,
        body: Option<&Value>,
        socket: &str,
        addr: SocketAddr,
    ) -> Result<Pending> {
        let mut io: Box<dyn Stream> = if socket.is_empty() {
            Box::new(TcpStream::connect(addr).await.map_err(|_| DOWN)?)
        } else {
            let mut tunnel = UnixStream::connect(socket).await.map_err(|_| DOWN)?;
            tunnel
                .write_all(format!("CONNECT {addr} HTTP/1.1\r\nHost: {addr}\r\n\r\n").as_bytes())
                .await
                .map_err(|_| DOWN)?;
            let mut reply = Vec::new();
            while !reply.ends_with(b"\r\n\r\n") {
                if reply.len() >= 8192 {
                    return Err(DOWN);
                }
                reply.push(tunnel.read_u8().await.map_err(|_| DOWN)?);
            }
            if !reply.starts_with(b"HTTP/1.1 200 ") && !reply.starts_with(b"HTTP/1.0 200 ") {
                return Err(DOWN);
            }
            Box::new(tunnel)
        };
        if url.scheme() == "https" {
            let name =
                ServerName::try_from(url.host_str().unwrap().trim_matches(['[', ']']).to_owned())
                    .map_err(|_| INVALID)?;
            io = Box::new(self.tls.connect(name, io).await.map_err(|_| DOWN)?);
        }
        Self::exchange(io, url, headers, body).await
    }
    async fn exchange(
        io: impl Stream + 'static,
        url: &Url,
        headers: &HeaderMap,
        body: Option<&Value>,
    ) -> Result<Pending> {
        let (mut sender, conn) = http1::handshake(TokioIo::new(io)).await.map_err(|_| DOWN)?;
        let driver = AbortOnDropHandle::new(tokio::spawn(conn));
        let mut builder = hyper::Request::builder()
            .uri(&url[url::Position::BeforePath..])
            .header(
                HOST,
                &url[url::Position::BeforeHost..url::Position::AfterPort],
            );
        let data = if let Some(body) = body {
            builder = builder
                .method("POST")
                .header(CONTENT_TYPE, "application/json");
            Bytes::from(body.to_string())
        } else {
            Bytes::new()
        };
        let mut request = builder.body(Full::new(data)).map_err(|_| INVALID)?;
        request.headers_mut().extend(headers.clone());
        let response = sender.send_request(request).await.map_err(|_| DOWN)?;
        Ok(Pending {
            response,
            _driver: driver,
        })
    }
}

trait Stream: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Stream for T {}

fn address(ips: Vec<IpAddr>, port: u16) -> Result<SocketAddr> {
    if ips.iter().any(|ip| !policy::public(*ip)) {
        return Err(INVALID);
    }
    let ip = ips.into_iter().min_by_key(IpAddr::is_ipv6).ok_or(DOWN)?;
    Ok(SocketAddr::new(ip, port))
}

async fn bounded(response: &mut Response<Incoming>, limit: usize) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    if limit == 0 {
        return Ok(bytes);
    }
    if response
        .headers()
        .get(CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok()?.parse::<u64>().ok())
        .is_some_and(|n| n > limit as u64)
    {
        return Err(ProviderResponseTooLarge);
    }
    while let Some(frame) = response.body_mut().frame().await {
        if let Ok(data) = frame.map_err(|_| DOWN)?.into_data() {
            if data.len() > limit - bytes.len() {
                return Err(ProviderResponseTooLarge);
            }
            bytes.extend_from_slice(&data);
        }
    }
    Ok(bytes)
}

impl Network {
    // Only a server-configured frontend endpoint may use private addresses.
    pub(super) async fn template(&self, url: &Url) -> Result<String> {
        let host = url.host_str().ok_or(INVALID)?.trim_matches(['[', ']']);
        let port = url.port_or_known_default().ok_or(INVALID)?;
        let mut pending = self
            .send(
                url,
                &HeaderMap::new(),
                None,
                "",
                lookup_host((host, port))
                    .await
                    .map_err(|_| DOWN)?
                    .next()
                    .ok_or(DOWN)?,
            )
            .await?;
        if !pending.response.status().is_success() {
            return Err(DOWN);
        }
        String::from_utf8(bounded(&mut pending.response, 2 * 1024 * 1024).await?)
            .map_err(|_| INVALID)
    }

    pub(super) async fn artwork(
        &self,
        url: Url,
    ) -> std::result::Result<(Bytes, String), artwork::Failure> {
        use artwork::Failure::{Down, Limited, Missing};
        let mut req = Request {
            url,
            headers: HeaderMap::new(),
            body: None,
            streaming: false,
            redirects: 3,
            limit: artwork::MAX,
            optional: false,
        };
        for _ in 0..=req.redirects {
            if !dto::allowed(&req.url) || req.url.as_str().len() > 2048 {
                return Err(Down);
            }
            let host = req.url.host_str().unwrap();
            if remaining(&self.artwork_pauses, host).is_some() {
                return Err(Limited);
            }
            let mut pending = self.route(&req, true).await.map_err(|_| Down)?;
            let response = &mut pending.response;
            let headers = response.headers();
            match response.status().as_u16() {
                301 | 302 | 303 | 307 | 308 => {
                    let location = headers
                        .get(LOCATION)
                        .and_then(|s| s.to_str().ok())
                        .ok_or(Down)?;
                    req.url = req.url.join(location).map_err(|_| Down)?;
                }
                404 => return Err(Missing),
                429 => {
                    let delay = headers
                        .get(RETRY_AFTER)
                        .and_then(|v| v.to_str().ok())
                        .and_then(retry_after)
                        .filter(|d| !d.is_zero())
                        .unwrap_or(Duration::from_secs(5));
                    pause(
                        &self.artwork_pauses,
                        host,
                        delay.min(Duration::from_secs(60)),
                    );
                    return Err(Down);
                }
                200..=299 => {
                    let mime = headers
                        .get(CONTENT_TYPE)
                        .and_then(|v| v.to_str().ok())
                        .ok_or(Down)?
                        .split(';')
                        .next()
                        .unwrap()
                        .trim()
                        .to_ascii_lowercase();
                    if !artwork::supported(&mime) {
                        return Err(Down);
                    }
                    let bytes = bounded(response, req.limit).await.map_err(|_| Down)?;
                    return Ok((bytes.into(), mime));
                }
                _ => return Err(Down),
            }
        }
        Err(Down)
    }
}

impl Network {
    // The CLI owns the retry budget. Do not share the HTTP artwork cache or its cooldown.
    pub(super) async fn catalog_asset(
        &self,
        url: Url,
    ) -> std::result::Result<(Vec<u8>, String), (&'static str, Option<Duration>)> {
        let mut req = Request {
            url,
            headers: HeaderMap::new(),
            body: None,
            streaming: false,
            redirects: 3,
            limit: artwork::MAX,
            optional: false,
        };
        let retry = ("download failed", Some(Duration::ZERO));
        for _ in 0..=req.redirects {
            if !dto::allowed(&req.url) {
                return Err(("invalid artwork destination", None));
            }
            let mut pending = self.route(&req, true).await.map_err(|_| retry)?;
            let response = &mut pending.response;
            let headers = response.headers();
            match response.status().as_u16() {
                301 | 302 | 303 | 307 | 308 => {
                    req.url = headers
                        .get(LOCATION)
                        .and_then(|v| v.to_str().ok())
                        .and_then(|s| req.url.join(s).ok())
                        .ok_or(("invalid redirect", None))?;
                }
                200 => {
                    let mime = headers
                        .get(CONTENT_TYPE)
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or_default()
                        .split(';')
                        .next()
                        .unwrap()
                        .trim()
                        .to_ascii_lowercase();
                    let bytes = bounded(response, req.limit).await.map_err(|code| {
                        if code == ProviderResponseTooLarge {
                            ("image too large", None)
                        } else {
                            retry
                        }
                    })?;
                    return Ok((bytes, mime));
                }
                408 | 429 | 500.. => {
                    let wait = headers
                        .get(RETRY_AFTER)
                        .and_then(|v| v.to_str().ok())
                        .and_then(retry_after)
                        .unwrap_or_default();
                    return Err((
                        "provider unavailable",
                        Some(wait.min(Duration::from_secs(120))),
                    ));
                }
                _ => return Err(("unexpected artwork status", None)),
            }
        }
        Err(("too many redirects", None))
    }
}
