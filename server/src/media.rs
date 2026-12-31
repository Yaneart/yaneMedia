//! One immutable engine per server or catalog sync process.
mod ad_videos;
mod artwork;
mod availability;
#[cfg(feature = "contract-bot")]
pub(crate) mod bot;
#[cfg(feature = "contract-comments")]
mod comments;
mod country;
mod cursor;
mod discovery;
pub use discovery::probe as probe_torrent_discovery;
mod dto;
mod favorites;
mod feeds;
#[cfg(feature = "contract-friends")]
mod friends;
pub(crate) mod history;
mod http;
mod moderation;
mod network;
#[cfg(feature = "contract-notifications")]
mod notifications;
mod policy;
mod profiles;
mod publication;
mod ratings;
mod releases;
mod reviews;
mod seasons;
mod seo;
mod summaries;
pub(crate) mod sync;
#[cfg(test)]
mod tests;
mod watching;

use crate::{
    catalog::{self, CatalogError},
    registry::{self, MediaRoute, RegistryError},
};
use axum::http::{HeaderMap, HeaderValue, header::*};
pub(super) use http::router;
use media_engine::{
    DetailsQuery, Engine, EngineConfig, Error, ExternalIds, Failure, FailureCode, IdentityRequest,
    MediaType, Metadata, Namespace, SearchQuery, StreamRequest, StreamResponse, StreamingConfig,
};
use network::Network;
use serde_json::{Value, json};
use sqlx::PgPool;
use std::sync::Arc;
use url::Url;

pub(super) struct Service {
    discovery: discovery::Discovery,
    engine: Engine,
    transport: Arc<Transport>,
}
pub(super) fn load() -> Result<Service, &'static str> {
    let (config, transport) =
        configure(|name| std::env::var(name).unwrap_or_default().trim().into())?;
    let transport = Arc::new(transport);
    Ok(Service {
        discovery: discovery::Discovery::load()?,
        engine: engine(config, transport.clone()),
        transport,
    })
}

fn engine(config: EngineConfig, metadata: Arc<Transport>) -> Engine {
    let streaming = metadata.clone();
    Engine::new(
        config,
        move |request| metadata.clone().metadata(request),
        move |request| streaming.clone().stream(request),
    )
}

struct Transport {
    network: Network,
    tmdb: String,
    agent: HeaderValue,
    filmix: Url,
}

fn configure(read: impl Fn(&str) -> String) -> Result<(EngineConfig, Transport), &'static str> {
    let tmdb = read("TMDB_API_KEY");
    let agent = read("MEDIA_ENGINE_SHIKIMORI_USER_AGENT");
    let base = read("FILMIX_API_BASE_URL");
    let filmix = Url::parse(if base.is_empty() {
        "http://filmixapp.cyou/api/v2"
    } else {
        &base
    })
    .ok()
    .filter(policy::valid)
    .ok_or("invalid FILMIX_API_BASE_URL")?;
    let config = EngineConfig {
        tmdb_configured: !tmdb.is_empty(),
        shikimori_configured: !agent.is_empty(),
        fresh_details: read("YANEMEDIA_CATALOG_SYNC") == "1",
        streaming: StreamingConfig {
            kodik: read("KODIK_API_KEY"),
            filmix: read("FILMIX_API_KEY"),
            filmix_base: Some(filmix.to_string()),
            filmix_device: format!(
                "{:016x}",
                getrandom::u64().map_err(|_| "device ID unavailable")?
            ),
            allow_filmix_http: filmix.scheme() == "http",
            collaps: read("COLLAPS_API_KEY"),
            alloha: read("ALOHA_API_KEY"),
            mirage: read("MIRAGE_API_KEY"),
            veoveo: read("VEOVEO_API_KEY"),
            allow_public_embed_tokens: true,
        },
    };
    Ok((
        config,
        Transport {
            network: Network::new(
                read("MEDIA_EGRESS_SOCKET"),
                read("MEDIA_EGRESS_DIRECT_SOCKET"),
            )?,
            tmdb,
            filmix,
            agent: agent.parse().map_err(|_| "invalid Shikimori user agent")?,
        },
    ))
}

struct Request {
    url: Url,
    headers: HeaderMap,
    body: Option<Value>,
    streaming: bool,
    redirects: usize,
    limit: usize,
    optional: bool,
}

fn failure(provider: &str, code: FailureCode) -> Error {
    Error::Providers(vec![Failure {
        provider: provider.into(),
        retryable: matches!(
            code,
            FailureCode::ProviderUnavailable
                | FailureCode::ProviderTimeout
                | FailureCode::ProviderRateLimited
        ),
        code,
        message: "Provider request failed".into(),
    }])
}

impl Transport {
    fn prepare(&self, q: IdentityRequest) -> Result<Request, Error> {
        let mut url = Url::parse(&q.url).map_err(|_| Error::InvalidQuery)?;
        let mut headers = HeaderMap::new();
        headers.insert(ACCEPT, HeaderValue::from_static("application/json"));
        if let Some(agent) = q.user_agent {
            headers.insert(USER_AGENT, HeaderValue::from_static(agent));
        }
        if !policy::metadata(q.source, &url) {
            return Err(Error::InvalidQuery);
        }
        match q.source {
            "tmdb-official" => {
                url.query_pairs_mut().append_pair("api_key", &self.tmdb);
            }
            "shikimori-graphql" => {
                headers.insert(USER_AGENT, self.agent.clone());
            }
            _ => {}
        }
        // Only missing detail documents are successful misses. A broken
        // search endpoint must not populate the empty-result cache.
        let path = url.path();
        let optional = match q.source {
            "tmdb-official" => ["/3/movie/", "/3/tv/", "/3/find/"]
                .iter()
                .any(|prefix| path.starts_with(prefix)),
            "tmdb" | "cinemeta" => path.contains("/meta/"),
            "tvmaze" => path == "/lookup/shows",
            _ => false,
        };
        Ok(Request {
            url,
            headers,
            body: q.body,
            streaming: false,
            redirects: 2,
            limit: q.max_bytes,
            optional,
        })
    }

    async fn metadata(self: Arc<Self>, q: IdentityRequest) -> Result<Vec<u8>, Error> {
        let provider = q.source;
        let request = self.prepare(q)?;
        self.network
            .fetch(request)
            .await
            .map(|r| r.bytes)
            .map_err(|code| failure(provider, code))
    }

    async fn stream(self: Arc<Self>, q: StreamRequest) -> Result<Value, Error> {
        let p = q.provider;
        let invalid = || failure(p, FailureCode::ProviderInvalidResponse);
        if !policy::stream(&q, &self.filmix) {
            return Err(invalid());
        }
        let mut headers = HeaderMap::new();
        for (key, value) in &q.headers {
            let name = match key.as_str() {
                "Accept" => ACCEPT,
                "User-Agent" => USER_AGENT,
                _ => return Err(invalid()),
            };
            headers.insert(name, value.parse().map_err(|_| invalid())?);
        }
        let request = Request {
            headers,
            streaming: true,
            body: None,
            optional: q.optional_404,
            redirects: match p {
                "collaps-streaming" | "alloha-streaming" | "mirage-streaming" => 0,
                "aderom-streaming" | "aniliberty-streaming" => 3,
                _ => 2,
            },
            limit: policy::limit(&q),
            url: q.url,
        };
        let r = self
            .network
            .fetch(request)
            .await
            .map_err(|code| failure(p, code))?;
        if r.status == 404 {
            return Ok(Value::Null);
        }
        Ok(match q.response {
            StreamResponse::Json => serde_json::from_slice(&r.bytes).map_err(|_| invalid())?,
            StreamResponse::Html => {
                Value::String(String::from_utf8(r.bytes).map_err(|_| invalid())?)
            }
            StreamResponse::Status => Value::Bool(true),
            StreamResponse::Manifest => {
                json!({"url":r.url.as_str(),"contentType":r.headers.get(CONTENT_TYPE).and_then(|v|v.to_str().ok())})
            }
        })
    }
}

enum DetailView {
    Summary,
    Full,
    Seo,
}

struct App {
    pool: PgPool,
    service: Service,
    summaries: summaries::Cache,
    seasons: seasons::Cache,
    embeds: availability::Cache,
    ages: feeds::AgeCache,
    releases: releases::Cache,
    artwork: artwork::Cache,
    pages: seo::Pages,
}

enum Problem {
    Catalog(CatalogError),
    Bad(&'static str),
    Conflict(&'static str),
    Unavailable(&'static str),
    Missing,
    Internal,
}
const PROVIDERS: Problem = Problem::Unavailable("Media providers are temporarily unavailable");
impl From<CatalogError> for Problem {
    fn from(e: CatalogError) -> Self {
        Self::Catalog(e)
    }
}
impl From<RegistryError> for Problem {
    fn from(e: RegistryError) -> Self {
        Self::Catalog(e.into())
    }
}
impl From<sqlx::Error> for Problem {
    fn from(e: sqlx::Error) -> Self {
        Self::Catalog(e.into())
    }
}
impl From<Error> for Problem {
    fn from(e: Error) -> Self {
        match e {
            Error::InvalidQuery => Self::Internal,
            _ => PROVIDERS,
        }
    }
}

fn anime_ids(ids: &mut ExternalIds) {
    use Namespace::*;
    if [AniList, MyAnimeList, Shikimori]
        .iter()
        .any(|k| ids.contains_key(k))
    {
        ids.retain(|k, _| matches!(k, AniList | MyAnimeList | Shikimori));
    }
}

struct Lookup {
    ids: ExternalIds,
    kind: Option<MediaType>,
    published: Option<catalog::Item>,
    route: Option<MediaRoute>,
}

impl App {
    async fn register(&self, m: &Metadata, ids: ExternalIds) -> Result<MediaRoute, RegistryError> {
        register_metadata(&self.pool, m, ids).await
    }

    async fn lookup(&self, locator: &str) -> Result<Option<Lookup>, Problem> {
        let known = registry::resolve(&self.pool, locator).await?;
        let mut snapshot = catalog::Snapshot::open(&self.pool).await?;
        let (ids, kind, aliases) = if let Some(work) = known.as_ref() {
            let kind = serde_json::from_value(json!(work.r#type)).map_err(|_| Problem::Internal)?;
            let mut ids: ExternalIds =
                serde_json::from_value(json!(work.ids)).map_err(|_| Problem::Internal)?;
            if kind == MediaType::Anime {
                anime_ids(&mut ids);
                if ids.contains_key(&Namespace::Shikimori) {
                    ids.remove(&Namespace::MyAnimeList);
                }
            }
            (ids, Some(kind), work.aliases.clone())
        } else {
            let mut refs = snapshot.editorial_ids(locator).await?;
            if refs.is_empty() {
                refs.push(locator.into())
            }
            let mut ids = ExternalIds::new();
            for key in refs {
                let (name, id) =
                    catalog::external_id(&key).ok_or(Problem::Bad("Invalid media reference"))?;
                let ns = serde_json::from_value(json!(name)).map_err(|_| Problem::Internal)?;
                // Unregistered links must agree with B02's numeric aliases.
                // IMDb's zero padding is significant, unlike a numeric release ID.
                let Some(id) = media_engine::normalize_id(ns, &json!(id)) else {
                    return Ok(None);
                };
                if ids.insert(ns, id).is_some() {
                    return Err(Problem::Internal);
                }
            }
            (ids, None, vec![locator.to_owned()])
        };
        let keys: Vec<_> = aliases.iter().map(String::as_str).collect();
        let published = snapshot
            .item_matches(&keys)
            .await?
            .into_iter()
            .next()
            .map(|(_, i)| i);
        drop(snapshot);
        let kind = published
            .as_ref()
            .map(|p| match p.r#type {
                registry::MediaType::Anime => MediaType::Anime,
                registry::MediaType::Movie => MediaType::Movie,
                registry::MediaType::Series => MediaType::Series,
            })
            .or(kind);
        Ok(Some(Lookup {
            ids,
            kind,
            published,
            route: known.map(|w| w.route),
        }))
    }

    async fn details(
        &self,
        locator: &str,
        view: DetailView,
    ) -> Result<Option<(Value, bool, bool)>, Problem> {
        let Some(Lookup {
            ids,
            kind,
            published,
            ..
        }) = self.lookup(locator).await?
        else {
            return Ok(None);
        };
        let reply = self
            .service
            .engine
            .details(DetailsQuery {
                ids: ids.clone(),
                r#type: kind,
                language: Some("ru".into()),
            })
            .await?;
        let Some(m) = reply.data else {
            // A temporary upstream failure must not tell crawlers the page is gone.
            if matches!(view, DetailView::Seo)
                && (reply.stale || !reply.providers.failed.is_empty())
            {
                return Err(PROVIDERS);
            }
            return Ok(None);
        };
        if published.is_some_and(|p| {
            Some(m.item.r#type) != kind
                || p.year
                    .zip(m.item.year)
                    .is_some_and(|(a, b)| a != i32::from(b))
        }) {
            return Ok(None);
        }
        let route = self.register(&m, ids.clone()).await?;
        let degraded =
            reply.stale || !reply.providers.failed.is_empty() || !reply.warnings.is_empty();
        let mut value = self.summary(&m, &route);
        if matches!(view, DetailView::Seo) {
            if let Some(description) = &m.fields.description {
                value["description"] = json!(description);
            }
        } else if matches!(view, DetailView::Full) {
            self.extend_details(&mut value, &m)?;
            value = json!({"details":value,"degraded":degraded});
            if m.item.r#type == MediaType::Anime
                && let Some(chain) = self.chain(&route, &m, ids).await?
                && chain.as_array().is_some_and(|v| v.len() > 1)
            {
                value["animeSeasonChain"] = chain
            }
        }
        Ok(Some((value, degraded, reply.stale)))
    }
}

async fn register_metadata(
    pool: &PgPool,
    m: &Metadata,
    mut ids: ExternalIds,
) -> Result<MediaRoute, RegistryError> {
    let item = &m.item;
    ids.extend(item.ids.clone());
    if item.r#type == MediaType::Anime && m.fields.anime_kind.as_deref() != Some("movie") {
        anime_ids(&mut ids)
    }
    let input = registry::Registration {
        r#type: match item.r#type {
            MediaType::Movie => registry::MediaType::Movie,
            MediaType::Series => registry::MediaType::Series,
            MediaType::Anime => registry::MediaType::Anime,
        },
        ids: serde_json::from_value(json!(ids)).unwrap(),
        title: item.title.clone(),
        original_title: item.original_title.clone(),
        year: item.year.map(i32::from),
    };
    Ok(registry::resolve_or_merge_verified(pool, &input)
        .await?
        .route)
}
