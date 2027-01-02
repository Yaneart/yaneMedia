use super::*;
use media_engine::{FailureCode::*, RelatedQuery};
use std::{path::PathBuf, time::Duration};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWriteExt},
    net::{UnixListener, UnixStream},
    time::{Instant, timeout},
};
use tokio_rustls::{
    TlsAcceptor, TlsConnector,
    rustls::{
        ClientConfig, RootCertStore, ServerConfig, crypto::aws_lc_rs, pki_types::PrivatePkcs8KeyDer,
    },
};

struct Proxy {
    path: PathBuf,
    listener: UnixListener,
    tls: TlsAcceptor,
}
impl Drop for Proxy {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

async fn head(io: &mut (impl AsyncRead + Unpin)) -> String {
    let mut bytes = Vec::new();
    while !bytes.ends_with(b"\r\n\r\n") {
        bytes.push(io.read_u8().await.unwrap())
    }
    String::from_utf8(bytes).unwrap()
}

impl Proxy {
    fn new(tls: TlsAcceptor) -> Self {
        let path = std::env::temp_dir().join(format!("proxy-{:x}", getrandom::u64().unwrap()));
        let listener = UnixListener::bind(&path).unwrap();
        Self {
            path,
            listener,
            tls,
        }
    }
    async fn tunnel(&self, addr: &str) -> UnixStream {
        let (mut io, _) = timeout(Duration::from_secs(5), self.listener.accept())
            .await
            .expect("missing CONNECT")
            .unwrap();
        assert_eq!(
            head(&mut io).await,
            format!("CONNECT {addr}:443 HTTP/1.1\r\nHost: {addr}:443\r\n\r\n")
        );
        io.write_all(b"HTTP/1.1 200 OK\r\n\r\n").await.unwrap();
        io
    }
    async fn reply(&self, addr: &str, reply: &str) -> String {
        let mut io = self.tls.accept(self.tunnel(addr).await).await.unwrap();
        let request = head(&mut io).await;
        io.write_all(format!("HTTP/1.1 {reply}").as_bytes())
            .await
            .unwrap();
        io.shutdown().await.unwrap();
        request
    }
}

fn fixture(direct_enabled: bool) -> (Transport, Proxy, Proxy) {
    let key = rcgen::generate_simple_self_signed(
        [
            "shikimori.one",
            "shikimori.io",
            "api.themoviedb.org",
            "1.1.1.1",
            "cdn.example",
            "gencit.info",
            "ceramet.net",
            "graphql.anilist.co",
            "apicollaps.cc",
        ]
        .map(String::from),
    )
    .unwrap();
    let crypto = Arc::new(aws_lc_rs::default_provider());
    let server = ServerConfig::builder_with_provider(crypto.clone())
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(
            vec![key.cert.der().clone()],
            PrivatePkcs8KeyDer::from(key.signing_key.serialize_der()).into(),
        )
        .unwrap();
    let mut roots = RootCertStore::empty();
    roots.add(key.cert.der().clone()).unwrap();
    let client = ClientConfig::builder_with_provider(crypto)
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_root_certificates(roots)
        .with_no_client_auth();
    let tls = TlsAcceptor::from(Arc::new(server));
    let happ = Proxy::new(tls.clone());
    let direct = Proxy::new(tls);
    let (_, mut t) = configure(|name| match name {
        "MEDIA_EGRESS_SOCKET" => happ.path.display().to_string(),
        "MEDIA_EGRESS_DIRECT_SOCKET" if direct_enabled => direct.path.display().to_string(),
        "TMDB_API_KEY" => "private-key".into(),
        "MEDIA_ENGINE_SHIKIMORI_USER_AGENT" => "private-agent".into(),
        _ => String::new(),
    })
    .unwrap();
    t.network.tls = TlsConnector::from(Arc::new(client));
    t.network.answers = Some(vec![IP.parse().unwrap()]);
    (t, happ, direct)
}

const IP: &str = "8.8.8.8";
const OK: &str = "200 OK\r\nContent-Length: 2\r\n\r\n[]";
fn request() -> IdentityRequest {
    IdentityRequest {
        source: "tmdb-official",
        url: "https://api.themoviedb.org/3/test".into(),
        user_agent: None,
        body: None,
        max_bytes: 2,
    }
}
fn related(id: usize) -> RelatedQuery {
    serde_json::from_value(
        json!({"type":"anime","language":"ru","ids":{"shikimori":id.to_string()},"limit":100}),
    )
    .unwrap()
}

#[test]
fn settings_and_credentials_are_scoped() {
    let (empty, _) = configure(|_| String::new()).unwrap();
    assert!(!empty.tmdb_configured && !empty.shikimori_configured && !empty.fresh_details);
    let (all, t) = configure(|key| match key {
        "YANEMEDIA_CATALOG_SYNC" => "1".into(),
        "MEDIA_ENGINE_SHIKIMORI_USER_AGENT" => "agent".into(),
        k if k.ends_with("_API_KEY") => k.into(),
        _ => String::new(),
    })
    .unwrap();
    assert!(all.tmdb_configured && all.shikimori_configured && all.fresh_details);
    let s = all.streaming;
    assert_eq!(
        [s.kodik, s.filmix, s.collaps, s.alloha, s.mirage, s.veoveo],
        [
            "KODIK_API_KEY",
            "FILMIX_API_KEY",
            "COLLAPS_API_KEY",
            "ALOHA_API_KEY",
            "MIRAGE_API_KEY",
            "VEOVEO_API_KEY"
        ]
    );
    assert!(s.allow_public_embed_tokens && s.allow_filmix_http && s.filmix_device.len() == 16);
    let mut q = request();
    q.url = "https://shikimori.io/api/graphql".into();
    assert!(t.prepare(q.clone()).is_err());
    q.source = "shikimori-graphql";
    let r = t.prepare(q).unwrap();
    assert_eq!(r.headers[USER_AGENT], "agent");
    assert!(r.url.query().is_none());
    for bad in [
        "http://user:a@public.test",
        "file:///etc",
        "http://[::ffff:127.0.0.1]",
        "http://127.1",
        "http://[2001:db8::1]",
        "http://169.254.169.254",
    ] {
        assert!(!policy::valid(&Url::parse(bad).unwrap()))
    }
}

#[tokio::test]
async fn registered_providers() {
    for enabled in [false, true] {
        let (config, _) = configure(|key| {
            if enabled && key.ends_with("_API_KEY") {
                "key".into()
            } else {
                String::new()
            }
        })
        .unwrap();
        let engine = Engine::new(
            config,
            |_| async { Ok(b"{}".to_vec()) },
            |_| async { Ok(Value::Null) },
        );
        for kind in ["series", "anime"] {
            let q = serde_json::from_value(
                json!({"type":kind,"ids":{"kinopoisk":"43"},"title":"Orbit"}),
            )
            .unwrap();
            let result = engine.availability(q, "Test/1", None).await;
            let names = match result {
                Ok(v) => v["meta"]["providers"]["requested"].clone(),
                Err(Error::Providers(f)) => {
                    json!(f.iter().map(|e| &e.provider).collect::<Vec<_>>())
                }
                _ => panic!(),
            };
            let mut expected = vec![];
            if enabled {
                expected.push("kodik-streaming");
                if kind == "series" {
                    expected.push("filmix-streaming")
                }
                expected.extend(["collaps-streaming", "alloha-streaming", "mirage-streaming"]);
            }
            expected.push("aderom-streaming");
            if kind == "anime" {
                expected.push("aniliberty-streaming")
            }
            if enabled {
                expected.extend(["veoveo-streaming", "veoveo-embed"])
            }
            expected.push("videohub-streaming");
            assert_eq!(names, json!(expected));
        }
    }
}

#[tokio::test]
async fn pinned_tls_limits_redirects_and_safe_errors() {
    let (mut t, _happ, _) = fixture(true);
    t.network
        .answers
        .as_mut()
        .unwrap()
        .push("10.0.0.1".parse().unwrap());
    let t = Arc::new(t);
    assert_eq!(
        t.clone().metadata(request()).await,
        Err(failure("tmdb-official", ProviderInvalidResponse))
    );
    let (t, happ, _direct) = fixture(true);
    let t = Arc::new(t);
    let details = IdentityRequest {
        url: "https://api.themoviedb.org/3/movie/42".into(),
        max_bytes: 64,
        ..request()
    };
    let (result, _) = tokio::join!(
        t.clone().metadata(details),
        happ.reply(IP, "404 Missing\r\n\r\n")
    );
    assert_eq!(result.unwrap(), b"null");
    for (reply, code) in [
        (
            "200 OK\r\nContent-Length: 3\r\n\r\n123",
            ProviderResponseTooLarge,
        ),
        (
            "200 OK\r\nTransfer-Encoding: chunked\r\n\r\n1\r\na\r\n2\r\nbc\r\n0\r\n\r\n",
            ProviderResponseTooLarge,
        ),
        (
            "302 Found\r\nLocation: https://evil.test/\r\n\r\n",
            ProviderInvalidResponse,
        ),
        (
            "302 Found\r\nLocation: http://127.0.0.1/\r\n\r\n",
            ProviderInvalidResponse,
        ),
        ("403 Forbidden\r\n\r\n", ProviderUnauthorized),
        ("404 Missing\r\n\r\n", ProviderError),
        ("408 Timeout\r\n\r\n", ProviderError),
        ("504 Timeout\r\n\r\n", ProviderUnavailable),
        ("503 Error\r\n\r\n", ProviderUnavailable),
    ] {
        let (result, headers) = tokio::join!(t.clone().metadata(request()), happ.reply(IP, reply));
        assert!(
            headers.contains("GET /3/test?api_key=private-key ")
                && headers.contains("host: api.themoviedb.org")
        );
        assert_eq!(result, Err(failure("tmdb-official", code)));
        let diagnostic = format!("{result:?}");
        assert!(!diagnostic.contains("private") && !diagnostic.contains("http"));
    }
}

#[tokio::test]
async fn aderom_only_follows_the_same_public_player() {
    let (t, happ, _) = fixture(false);
    let t = Arc::new(t);
    let request = || StreamRequest {
        provider: "aderom-streaming",
        response: StreamResponse::Status,
        optional_404: true,
        headers: Default::default(),
        url: Url::parse("https://gencit.info/tvb/464963").unwrap(),
    };
    for target in [
        "https://ceramet.net/tvb/1",
        "https://ceramet.net/tvb/464963?key=x",
        "https://ceramet.net.evil.test/tvb/464963",
        "http://ceramet.net/tvb/464963",
    ] {
        let reply = format!("301 Moved Permanently\r\nLocation: {target}\r\n\r\n");
        let (result, _) = tokio::join!(t.clone().stream(request()), happ.reply(IP, &reply));
        assert_eq!(
            result,
            Err(failure("aderom-streaming", ProviderInvalidResponse))
        );
    }
    let redirect = "301 Moved Permanently\r\nLocation: https://ceramet.net/tvb/464963\r\n\r\n";
    let mut private = request();
    private
        .headers
        .insert("User-Agent".into(), "private".into());
    let (result, _) = tokio::join!(t.clone().stream(private), happ.reply(IP, redirect));
    assert_eq!(
        result,
        Err(failure("aderom-streaming", ProviderInvalidResponse))
    );
    let (result, headers) = tokio::join!(t.stream(request()), async {
        happ.reply(IP, redirect).await;
        timeout(Duration::from_secs(2), happ.reply(IP, OK)).await
    });
    assert_eq!(result.unwrap(), json!(true));
    assert!(headers.unwrap().contains("host: ceramet.net"));
}

#[tokio::test]
async fn manifest_follows_relative_redirect_without_reading_body() {
    let (t, happ, _) = fixture(false);
    let q = StreamRequest {
        provider: "veoveo-streaming",
        response: StreamResponse::Manifest,
        optional_404: false,
        headers: Default::default(),
        url: Url::parse("https://cdn.example/a.m3u8").unwrap(),
    };
    let (result, _) = tokio::join!(Arc::new(t).stream(q), async {
        happ.reply(IP, "302 Found\r\nLocation: /b.m3u8\r\n\r\n")
            .await;
        happ.reply(
            IP,
            "200 OK\r\nContent-Type: application/x-mpegURL\r\nContent-Length: 99999999\r\n\r\n",
        )
        .await;
    });
    assert_eq!(
        result.unwrap(),
        json!({"url":"https://cdn.example/b.m3u8","contentType":"application/x-mpegURL"})
    );
}

#[tokio::test]
async fn happ_timeout_direct_doh_and_recovery() {
    let (t, happ, direct) = fixture(true);
    let t = Arc::new(t);
    let start = Instant::now();
    let ((), ()) = tokio::join!(
        async {
            for _ in 0..2 {
                assert_eq!(t.clone().metadata(request()).await.unwrap(), b"[]")
            }
        },
        async {
            let mut stalled = happ.listener.accept().await.unwrap().0;
            head(&mut stalled).await;
            assert_eq!(
                stalled.read_u8().await.unwrap_err().kind(),
                std::io::ErrorKind::UnexpectedEof
            );
            assert!(start.elapsed() >= Duration::from_millis(900));
            for _ in 0..2 {
                let data = r#"{"Status":0,"Answer":[{"type":1,"data":"9.9.9.9"}]}"#;
                let req = direct
                    .reply(
                        "1.1.1.1",
                        &format!("200 OK\r\nContent-Length: {}\r\n\r\n{data}", data.len()),
                    )
                    .await;
                assert!(req.starts_with("GET /dns-query?name=api.themoviedb.org&type=A "));
                assert!(
                    direct
                        .reply("9.9.9.9", OK)
                        .await
                        .contains("host: api.themoviedb.org")
                );
            }
        }
    );
    tokio::time::pause();
    tokio::time::advance(Duration::from_secs(16)).await;
    tokio::time::resume();
    let (answer, _) = tokio::join!(t.metadata(request()), happ.reply(IP, OK));
    assert_eq!(answer.unwrap(), b"[]");
}

#[tokio::test]
async fn engine_retries_once_and_shares_retry_after_by_host() {
    let (t, happ, _direct) = fixture(true);
    let e = engine(EngineConfig::default(), Arc::new(t));
    let start = Instant::now();
    let (answer, ()) = tokio::join!(e.related(related(1)), async {
        happ.reply(IP, "429 Slow\r\nRetry-After: 1\r\n\r\n").await;
        happ.reply(IP, OK).await;
        assert!(start.elapsed() >= Duration::from_secs(1));
    });
    answer.unwrap();
    assert!(e.clone().related(related(1)).await.unwrap().cached);
    let (answer, ()) = tokio::join!(e.related(related(2)), async {
        for _ in 0..2 {
            happ.reply(IP, "503 Down\r\n\r\n").await;
        }
    });
    assert!(matches!(answer,Err(Error::Providers(f)) if f[0].code==ProviderUnavailable));
}

#[tokio::test]
async fn cancel_active_and_queued_requests_then_reuse_slots() {
    let (t, happ, _) = fixture(false);
    let e = engine(EngineConfig::default(), Arc::new(t));
    let mut tasks = Vec::new();
    for id in 1..=102 {
        let clone = e.clone();
        tasks.push(tokio::spawn(
            async move { clone.related(related(id)).await },
        ));
        tokio::task::yield_now().await;
    }
    let mut active = Vec::new();
    for _ in 0..2 {
        let mut io = happ.tls.accept(happ.tunnel(IP).await).await.unwrap();
        head(&mut io).await;
        io.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n[")
            .await
            .unwrap();
        active.push(io);
    }
    assert!(
        matches!(e.related(related(103)).await,Err(Error::Providers(f)) if f[0].code==ProviderUnavailable)
    );
    for task in tasks.iter().rev() {
        task.abort()
    }
    for task in tasks {
        assert!(task.await.unwrap_err().is_cancelled())
    }
    for mut io in active {
        assert!(
            timeout(Duration::from_secs(1), io.read_u8())
                .await
                .unwrap()
                .is_err()
        )
    }
    let (answer, _) = tokio::join!(e.related(related(999)), happ.reply(IP, OK));
    answer.unwrap();
}

#[tokio::test]
async fn cooldown_is_shared_only_by_the_affected_domain() {
    let (t, happ, _) = fixture(false);
    let t = Arc::new(t);
    let date = httpdate::fmt_http_date(std::time::SystemTime::now() + Duration::from_secs(90));
    let reply = format!("503 Busy\r\nRetry-After: {date}\r\n\r\n");
    let (first, _) = tokio::join!(t.clone().metadata(request()), happ.reply(IP, &reply));
    assert_eq!(first, Err(failure("tmdb-official", ProviderUnavailable)));
    let mut other = request();
    other.source = "shikimori";
    other.url = "https://shikimori.one/test".into();
    let (answer, _) = tokio::join!(t.clone().metadata(other), happ.reply(IP, OK));
    answer.unwrap();
    tokio::time::pause();
    assert!(
        timeout(Duration::from_secs(29), t.clone().metadata(request()))
            .await
            .is_err()
    );
    tokio::time::advance(Duration::from_secs(2)).await;
    tokio::time::resume();
    let (answer, _) = tokio::join!(t.metadata(request()), happ.reply(IP, OK));
    answer.unwrap();
}

#[tokio::test]
async fn shikimori_only_replays_queries() {
    let (t, happ, direct) = fixture(true);
    let t = Arc::new(t);
    for (query, attempts) in [("mutation { update }", 1), ("query Fetch { item }", 3)] {
        let q = IdentityRequest {
            source: "shikimori-graphql",
            url: "https://shikimori.io/api/graphql".into(),
            body: Some(json!({"query":query})),
            ..request()
        };
        let (answer, ()) = tokio::join!(
            timeout(Duration::from_secs(2), t.clone().metadata(q)),
            async {
                for _ in 0..attempts {
                    let mut io = happ.tls.accept(happ.tunnel(IP).await).await.unwrap();
                    let headers = head(&mut io).await;
                    assert!(
                        headers.starts_with("POST /api/graphql ")
                            && headers.contains("user-agent: private-agent")
                    );
                }
                if attempts == 3 {
                    direct.reply("1.1.1.1", "503 Error\r\n\r\n").await;
                }
            }
        );
        assert_eq!(
            answer.unwrap(),
            Err(failure("shikimori-graphql", ProviderUnavailable))
        );
    }
}

#[tokio::test]
async fn anilist_graphql_limit_also_delays_identity_calls() {
    let (t, happ, _) = fixture(false);
    let t = Arc::new(t);
    let mut q = IdentityRequest {
        source: "anilist",
        url: "https://graphql.anilist.co/".into(),
        body: Some(json!({"query":"query { Media { id } }"})),
        user_agent: None,
        max_bytes: 1024,
    };
    let data = r#"{"errors":[{"extensions":{"code":"RATE_LIMITED","retryAfterMs":2000}}]}"#;
    let reply = format!("200 OK\r\nContent-Length: {}\r\n\r\n{data}", data.len());
    let (answer, _) = tokio::join!(t.clone().metadata(q.clone()), happ.reply(IP, &reply));
    assert_eq!(answer.unwrap(), data.as_bytes());
    q.source = "anilist-identity";
    tokio::time::pause();
    let mut next = Box::pin(t.metadata(q));
    tokio::select! { _ = &mut next => panic!("early response"), _ = happ.listener.accept() => panic!("early CONNECT"), _ = tokio::time::sleep(Duration::from_millis(1900)) => () }
    tokio::time::resume();
    let (answer, _) = tokio::join!(&mut next, happ.reply(IP, OK));
    answer.unwrap();
}

#[tokio::test]
async fn artwork_cooldown_is_bounded_and_does_not_block_other_hosts() {
    use artwork::Failure::{Down, Limited, Missing};
    let (transport, happ, _) = fixture(false);
    let net = &transport.network;
    let source = Url::parse("https://shikimori.one/uploads/poster/1.jpg").unwrap();
    let other = Url::parse("https://shikimori.io/uploads/poster/1.jpg").unwrap();
    for (header, delay) in [("0", 5), ("90", 60)] {
        let response = format!("429 Busy\r\nRetry-After: {header}\r\n\r\n");
        let (result, _) = tokio::join!(net.artwork(source.clone()), happ.reply(IP, &response));
        assert!(matches!(result, Err(Down)));
        let missing = "404 Missing\r\nContent-Length: 0\r\n\r\n";
        let (result, _) = tokio::join!(net.artwork(other.clone()), happ.reply(IP, missing));
        assert!(matches!(result, Err(Missing)));
        tokio::time::pause();
        tokio::time::advance(Duration::from_secs(delay - 1)).await;
        assert!(matches!(net.artwork(source.clone()).await, Err(Limited)));
        tokio::time::advance(Duration::from_secs(2)).await;
        tokio::time::resume();
        let (result, _) = tokio::join!(net.artwork(source.clone()), happ.reply(IP, missing));
        assert!(matches!(result, Err(Missing)));
    }
}
