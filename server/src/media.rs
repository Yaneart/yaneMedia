//! One immutable engine per server or catalog sync process.
mod network;
mod policy;
#[cfg(test)]
mod tests;

use axum::http::{HeaderMap, HeaderValue, header::*};
use media_engine::{
    Engine, EngineConfig, Error, Failure, FailureCode, IdentityRequest, StreamRequest,
    StreamResponse, StreamingConfig,
};
use network::Network;
use serde_json::{Value, json};
use std::sync::Arc;
use url::Url;

pub(super) fn load() -> Result<Engine, &'static str> {
    let (config, transport) =
        configure(|name| std::env::var(name).unwrap_or_default().trim().into())?;
    Ok(engine(config, transport))
}

fn engine(config: EngineConfig, transport: Transport) -> Engine {
    let metadata = Arc::new(transport);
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
