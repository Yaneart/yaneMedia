use super::*;
use crate::auth::{self, Session, limits::Limits};
use axum::{
    Extension, Router,
    extract::{ConnectInfo, Request, State},
    http::{Method, StatusCode as S},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use catalog::http::{error, internal_error, response};
use indexmap::IndexMap;
use rank::Identity;
use release::Release;
use std::{net::SocketAddr, sync::Mutex, time::Duration};
use tokio::time::Instant;
use unicode_normalization::UnicodeNormalization;
mod admission;
mod catalogs;
mod rank;
mod release;
mod trackers;
pub use catalogs::probe;

const TTL: Duration = Duration::from_secs(600);
struct Candidate {
    owner: String,
    magnet: String,
    until: Instant,
}
pub(super) struct Discovery {
    catalogs: catalogs::Catalogs,
    candidates: Mutex<IndexMap<String, Candidate>>,
    budgets: admission::Budgets,
    proxy: Limits,
    secure: bool,
}
impl Discovery {
    pub(super) fn load() -> Result<Self, &'static str> {
        Ok(Self {
            catalogs: catalogs::Catalogs::load()?,
            candidates: Mutex::default(),
            budgets: Default::default(),
            proxy: Limits::new(),
            secure: std::env::var("NODE_ENV").as_deref() == Ok("production"),
        })
    }
}
fn normalize(s: &str) -> String {
    s.nfkd()
        .filter(|&ch| !unicode_normalization::char::is_combining_mark(ch))
        .collect()
}
fn cut(s: &str, n: usize) -> String {
    let mut len = 0;
    s.chars()
        .take_while(|c| {
            len += c.len_utf16();
            len <= n
        })
        .collect()
}
fn safe(s: &str) -> String {
    s.replace(|c: char| c.is_ascii_control(), " ")
}
pub(super) fn router(origin: HeaderValue) -> Router<Arc<App>> {
    Router::new()
        .route("/api/v1/torrent-discovery/candidates", get(handle))
        .route("/api/v1/torrent-discovery/resolve", post(handle))
        .layer(Extension(origin))
}
fn failure(s: S, code: &str) -> Response {
    error(s, code, code)
}
fn invalid() -> Response {
    failure(S::BAD_REQUEST, "VALIDATION_FAILED")
}
fn ok(data: Value) -> Response {
    response(S::OK, json!({"data":data}))
}

async fn handle(
    State(app): State<Arc<App>>,
    Extension(origin): Extension<HeaderValue>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    req: Request,
) -> Response {
    let d = &app.service.discovery;
    let mut cookie = None;
    let mut res = dispatch(&app, d, &origin, peer, req, &mut cookie)
        .await
        .unwrap_or_else(|e| e);
    let denied = matches!(res.status(), S::FORBIDDEN | S::TOO_MANY_REQUESTS);
    let headers = res.headers_mut();
    if let Some(c) = cookie {
        headers.insert(SET_COOKIE, c.parse().unwrap());
    }
    headers.insert(
        "cross-origin-resource-policy",
        HeaderValue::from_static("same-site"),
    );
    headers.insert(
        CACHE_CONTROL,
        HeaderValue::from_static(if !denied {
            "no-store"
        } else {
            "private, no-store"
        }),
    );
    res
}
async fn dispatch(
    app: &App,
    d: &Discovery,
    origin: &HeaderValue,
    peer: SocketAddr,
    req: Request,
    cookie: &mut Option<String>,
) -> Result<Response, Response> {
    let h = req.headers();
    d.budgets.ip(d.proxy.client(peer.ip(), h))?;
    if !admission::allowed(h, origin) {
        return Err(failure(S::FORBIDDEN, "ACTION_FORBIDDEN"));
    }
    let owner = match Session::optional(&app.pool, h)
        .await
        .map_err(IntoResponse::into_response)?
    {
        Some(user) => format!("account:{}", user.id),
        None => {
            let token = match auth::cookie(h, "yanemedia_discovery")
                .filter(|t| t.len() == 64 && t.bytes().all(|b| matches!(b,b'0'..=b'9'|b'a'..=b'f')))
            {
                Some(t) => t,
                None => {
                    let mut bytes = [0; 32];
                    getrandom::fill(&mut bytes).map_err(|_| internal_error())?;
                    let t = auth::digest(bytes);
                    let secure = if d.secure { "; Secure" } else { "" };
                    let expires = httpdate::fmt_http_date(
                        std::time::SystemTime::now() + Duration::from_secs(2592000),
                    );
                    *cookie = Some(format!(
                        "yanemedia_discovery={t}; Max-Age=2592000; Path=/api/v1/torrent-discovery; Expires={expires}; HttpOnly{secure}; SameSite=Lax"
                    ));
                    t
                }
            };
            format!("guest:{}", auth::digest(token))
        }
    };
    auth::csrf(req.method(), h, origin).map_err(IntoResponse::into_response)?;
    let resolve = req.method() == Method::POST;
    let _slot = d.budgets.acquire(&owner, resolve)?;
    if resolve {
        let (_, body) = auth::json_body(req).await?;
        let key = body["candidateRef"]
            .as_str()
            .filter(|_| body.as_object().is_some_and(|o| o.len() == 1))
            .ok_or_else(invalid)?;
        Ok(d.resolve(&owner, key))
    } else {
        d.search(app, &owner, req.uri().query().unwrap_or_default())
            .await
    }
}
impl Discovery {
    fn resolve(&self, owner: &str, key: &str) -> Response {
        let entries = self.candidates.lock().unwrap();
        let now = Instant::now();
        let Some(c) = entries
            .get(key)
            .filter(|c| c.owner == owner && c.until > now)
        else {
            return failure(S::NOT_FOUND, "TORRENT_CANDIDATE_NOT_FOUND");
        };
        let expires =
            time::OffsetDateTime::now_utc() + (c.until - now).min(Duration::from_secs(120));
        ok(json!({"locator":{"kind":"magnet","value":c.magnet},"expiresAt":release::iso(expires)}))
    }
    async fn search(&self, app: &App, owner: &str, query: &str) -> Result<Response, Response> {
        let mut fields = IndexMap::new();
        for (k, v) in url::form_urlencoded::parse(query.as_bytes()) {
            if !matches!(k.as_ref(), "mediaRef" | "season" | "episode")
                || fields.insert(k, v).is_some()
            {
                return Err(invalid());
            }
        }
        let key = fields.get("mediaRef").ok_or_else(invalid)?.as_ref();
        let number = |name: &str, min, max| {
            fields
                .get(name)
                .map(|v| {
                    v.parse::<u64>()
                        .ok()
                        .filter(|n| (min..=max).contains(n) && n.to_string() == *v)
                        .ok_or_else(invalid)
                })
                .transpose()
        };
        let season = number("season", 0, 99)?;
        let episode = number("episode", 1, 999)?;
        if !key.strip_prefix("work_").is_some_and(|s| {
            s.len() == 36 && s.bytes().all(|b| matches!(b,b'0'..=b'9'|b'a'..=b'f'|b'-'))
        }) {
            return Err(failure(S::BAD_REQUEST, "MEDIA_REF_INVALID"));
        }
        if episode.is_some() && season.is_none() {
            return Err(invalid());
        }
        let work = registry::resolve(&app.pool, key)
            .await
            .map_err(|_| internal_error())?
            .filter(|w| w.route.media_ref == key)
            .ok_or_else(|| failure(S::NOT_FOUND, "MEDIA_NOT_FOUND"))?;
        let kind = match work.r#type.as_str() {
            "movie" if season.is_some() => return Err(invalid()),
            "series" => "tv",
            k => k,
        };
        self.budgets.admit(owner)?;
        let (card, _, _) = app
            .details(key, DetailView::Summary)
            .await
            .map_err(IntoResponse::into_response)?
            .filter(|(v, _, _)| v["mediaRef"] == key)
            .ok_or_else(|| failure(S::SERVICE_UNAVAILABLE, "MEDIA_METADATA_UNAVAILABLE"))?;
        let mut titles = vec![];
        for name in ["originalTitle", "title"] {
            if let Some(s) = card[name].as_str().map(str::trim).filter(|s| !s.is_empty())
                && !titles.contains(&s)
            {
                titles.push(s)
            }
        }
        let id = Identity {
            titles,
            year: card["year"].as_u64(),
            kind,
            season,
            episode,
        };
        let mut batches = vec![];
        let mut degraded = false;
        let deadline = Instant::now() + Duration::from_secs(25);
        let mut queries = indexmap::IndexSet::new();
        for name in &id.titles {
            let q = cut(
                &safe(name).split_whitespace().collect::<Vec<_>>().join(" "),
                120,
            );
            if q.encode_utf16().count() < 2 || !queries.insert(q.clone()) {
                continue;
            }
            match tokio::time::timeout_at(deadline, self.catalogs.search(&q, kind)).await {
                Ok(Some(b)) => {
                    degraded |= b.degraded;
                    batches.push(b)
                }
                Ok(None) => degraded = true,
                Err(_) => {
                    degraded = true;
                    break;
                }
            }
        }
        if degraded && batches.is_empty() {
            return Err(failure(
                S::SERVICE_UNAVAILABLE,
                "TORRENT_DISCOVERY_UNAVAILABLE",
            ));
        }
        self.publish(owner, key, &id, &batches, degraded)
    }
    fn publish(
        &self,
        owner: &str,
        key: &str,
        id: &Identity,
        batches: &[catalogs::Batch],
        degraded: bool,
    ) -> Result<Response, Response> {
        let mut unique = IndexMap::new();
        for b in batches {
            for r in b.rows.iter() {
                let entry = unique
                    .entry((r.tracker.to_lowercase(), &r.hash))
                    .or_insert((r, b.stale));
                if entry.1 && !b.stale {
                    *entry = (r, false)
                }
            }
        }
        let names = id
            .titles
            .iter()
            .filter_map(|s| {
                regex::RegexBuilder::new(&regex::escape(s))
                    .case_insensitive(true)
                    .build()
                    .ok()
            })
            .collect::<Vec<_>>();
        let mut ranked = unique
            .into_values()
            .filter(|(r, _)| r.seeders != Some(0) && r.size <= 200 << 30)
            .map(|(r, stale)| (r, stale, rank::rank(r, id, &names)))
            .collect::<Vec<_>>();
        ranked.sort_by_cached_key(|(r, _, v)| {
            (
                std::cmp::Reverse(v["score"].as_i64()),
                r.tracker.to_lowercase(),
                r.title.to_lowercase(),
                r.size,
            )
        });
        let mut candidates = vec![];
        let mut pending = vec![];
        for (r, stale, mut dto) in ranked {
            let mut bytes = [0; 18];
            getrandom::fill(&mut bytes).map_err(|_| internal_error())?;
            let token = format!("candidate_{}", URL_SAFE_NO_PAD.encode(bytes));
            let mut item = json!({
                "candidateRef":token, "title":cut(&safe(&r.title),256),
                "tracker":r.tracker, "catalog":r.catalog, "stale":stale,
                "size":r.size, "seeders":r.seeders, "publishedAt":r.published.map(release::iso)
            });
            dto.as_object_mut()
                .unwrap()
                .append(item.as_object_mut().unwrap());
            candidates.push(dto);
            pending.push((token, r.magnet.clone()));
        }
        {
            let mut entries = self.candidates.lock().unwrap();
            let now = Instant::now();
            entries.retain(|_, v| v.until > now);
            let excess = (entries.len() + pending.len()).saturating_sub(10000);
            entries.drain(..excess);
            for (token, magnet) in pending {
                entries.insert(
                    token,
                    Candidate {
                        owner: owner.into(),
                        magnet,
                        until: now + TTL,
                    },
                );
            }
        }
        Ok(ok(
            json!({"mediaRef":key,"candidates":candidates,"degraded":degraded,"expiresInSeconds":600}),
        ))
    }
}

#[cfg(test)]
mod tests;
