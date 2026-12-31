use super::*;
use axum::{
    Router,
    body::Bytes,
    extract::{Path, RawQuery, State},
    http::StatusCode as S,
    response::{IntoResponse, Response},
    routing::{get, post},
};
use catalog::http::{error, internal_error, number, response};
use futures_util::future::join_all;
use regex::Regex;
use std::{collections::HashSet, sync::LazyLock};

pub(super) fn uuid(s: &str) -> bool {
    static UUID: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"(?i-u)^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$",
        )
        .unwrap()
    });
    UUID.is_match(s)
        || s == "00000000-0000-0000-0000-000000000000"
        || s.eq_ignore_ascii_case("ffffffff-ffff-ffff-ffff-ffffffffffff")
}

pub(crate) fn router(
    pool: PgPool,
    service: Service,
    warmup: &mut Option<tokio::task::JoinHandle<()>>,
    #[cfg(feature = "contract-bot")] workers: &mut bot::Workers,
    root: std::path::PathBuf,
    template: Option<Url>,
    origin: HeaderValue,
) -> Router {
    let app = Arc::new(App {
        pool: pool.clone(),
        service,
        summaries: Default::default(),
        seasons: Default::default(),
        embeds: Default::default(),
        ages: Default::default(),
        releases: Default::default(),
        artwork: artwork::Cache::new(root),
        pages: seo::Pages::new(origin.to_str().unwrap().to_owned(), template),
    });
    if std::env::var("YANEMEDIA_RELEASE_WARMUP").as_deref() == Ok("1") {
        *warmup = Some(tokio::spawn(app.clone().warm()));
    }
    let recommendations = Router::new()
        .route(
            "/api/v1/media/{locator}/recommendations",
            get(feeds::recommendations),
        )
        .with_state(app.clone());
    let releases = Router::new()
        .route("/api/v1/media/releases", get(releases::page))
        .route_layer(axum::middleware::from_fn(catalog::http::cache::validate))
        .with_state(app.clone());
    let routes = Router::new();
    #[cfg(feature = "contract-bot")]
    let bot = bot::Bot::load().map(Arc::new);
    #[cfg(feature = "contract-bot")]
    let routes = routes.merge(bot::router(origin.clone(), &app, workers, bot.clone()));
    #[cfg(feature = "contract-comments")]
    let routes = routes.merge(comments::router(origin.clone()));
    #[cfg(feature = "contract-friends")]
    let routes = routes.merge(friends::router(origin.clone()));
    #[cfg(feature = "contract-friends")]
    let hub = friends::Hub::start(
        pool.clone(),
        #[cfg(feature = "contract-notifications")]
        bot,
    );
    #[cfg(feature = "contract-notifications")]
    let routes = routes.merge(notifications::router(origin.clone(), &hub, &app, workers));
    #[cfg(feature = "contract-friends")]
    let routes = routes.layer(axum::Extension(hub));
    routes
        .route("/api/v1/media/kids/search", get(feeds::search))
        .route("/api/v1/media/kids/details/{locator}", get(feeds::details))
        .route("/api/v1/media/search", get(search))
        .route("/api/v1/media/{locator}", get(details))
        .route(
            "/api/v1/media/{locator}/availability",
            get(availability::get),
        )
        .route(
            "/api/v1/media/{locator}/availability/stream",
            get(availability::stream),
        )
        .route("/api/v1/media/summaries/resolve", post(resolve))
        .merge(profiles::router())
        .merge(discovery::router(origin.clone()))
        .merge(ad_videos::router(origin.clone()))
        .merge(moderation::router(origin.clone()))
        .merge(reviews::router(origin.clone()))
        .merge(ratings::router(origin.clone()))
        .merge(favorites::router(origin.clone()))
        .merge(watching::router(origin.clone()))
        .merge(history::router(origin))
        .route_layer(axum::middleware::map_response(async |mut r: Response| {
            r.headers_mut()
                .entry(CACHE_CONTROL)
                .or_insert(HeaderValue::from_static("no-store"));
            r
        }))
        .route("/api/v1/media/artwork/external", get(artwork::serve))
        .route("/api/v1/media/artwork/poster", get(artwork::serve))
        .route("/api/v1/media/artwork/backdrop", get(artwork::serve))
        .fallback(seo::serve)
        .with_state(app)
        .merge(catalog::http::router(pool, recommendations))
        .merge(releases)
}
impl IntoResponse for Problem {
    fn into_response(self) -> Response {
        match self {
            Self::Catalog(e) => e.into_response(),
            Self::Bad(s) => error(S::BAD_REQUEST, "VALIDATION_FAILED", s),
            Self::Conflict(s) => error(S::CONFLICT, "RESOURCE_CONFLICT", s),
            Self::Unavailable(s) => error(S::SERVICE_UNAVAILABLE, "UPSTREAM_UNAVAILABLE", s),
            Self::Missing => error(S::NOT_FOUND, "RESOURCE_NOT_FOUND", "Not Found"),
            Self::Internal => internal_error(),
        }
    }
}
pub(super) const INVALID: Problem = Problem::Bad("Bad Request Exception");
pub(super) fn trim(v: &str) -> &str {
    v.trim_matches(|c: char| c == '\u{feff}' || c.is_whitespace() && c != '\u{85}')
}
fn parse(raw: &str) -> Result<(SearchQuery, Option<String>), Problem> {
    let mut q = SearchQuery {
        language: Some("ru".into()),
        ..Default::default()
    };
    let mut seen = HashSet::new();
    let mut country = None;
    for (k, v) in url::form_urlencoded::parse(raw.as_bytes()) {
        let value = trim(&v);
        let int = || number(value).ok_or(INVALID);
        match k.as_ref() {
            "query" | "genre" if value.chars().count() <= 100 => {
                let s = (!value.is_empty()).then(|| value.into());
                if k == "query" {
                    q.title = s
                } else {
                    q.genre = s
                }
            }
            "type" => q.r#type = Some(serde_json::from_value(json!(v)).map_err(|_| INVALID)?),
            "country" => {
                let code = value.to_uppercase();
                if code.len() != 2 || !code.bytes().all(|b| b.is_ascii_uppercase()) {
                    return Err(INVALID);
                }
                country = Some(code)
            }
            "year" if int()? <= 65535. => q.year = Some(int()? as u16),
            "minimumRating" => {
                let n = number(value)
                    .or_else(|| value.parse().ok())
                    .filter(|n| (0.0..=10.).contains(n))
                    .ok_or(INVALID)?;
                q.minimum_rating = Some(n)
            }
            "limit" if (1.0..=100.).contains(&int()?) => q.limit = Some(int()? as usize),
            "offset" if int()? <= 250. => q.offset = int()? as usize,
            "query" | "genre" | "year" | "limit" | "offset" => return Err(INVALID),
            _ => continue,
        }
        if !seen.insert(k) {
            return Err(INVALID);
        }
    }
    let filters = q.genre.is_some() || q.year.is_some() || q.minimum_rating.is_some();
    if country.is_some() && q.r#type.is_none() {
        return Err(Problem::Bad("Country search requires a media type"));
    }
    if country.is_none() && !filters && q.title.is_none() {
        return Err(Problem::Bad("Search requires a title or catalog filter"));
    }
    if filters || seen.contains("offset") || q.limit.is_some() || country.is_some() {
        q.limit = Some(q.limit.unwrap_or(50).min(250 - q.offset))
    }
    Ok((q, country))
}
async fn search(State(app): State<Arc<App>>, RawQuery(raw): RawQuery) -> Result<Response, Problem> {
    let (q, country) = parse(raw.as_deref().unwrap_or_default())?;
    let cards = search_cards(&app, q, country).await?;
    Ok(response(S::OK, json!({"data":cards})))
}

pub(super) async fn search_cards(
    app: &App,
    q: SearchQuery,
    country: Option<String>,
) -> Result<Vec<Value>, Problem> {
    let (mut items, failed) = if let Some(code) = country {
        (
            app.service
                .transport
                .country(q, &code)
                .await
                .map_err(|_| Problem::Unavailable("Country search is unavailable"))?,
            false,
        )
    } else {
        let reply = app.service.engine.search(q).await?;
        (reply.data, !reply.providers.failed.is_empty())
    };
    items.retain(|m| !m.item.ids.is_empty());
    let mut cards = vec![];
    for (m, r) in items
        .iter()
        .zip(join_all(items.iter().map(|m| app.register(m, ExternalIds::new()))).await)
    {
        match r {
            Ok(route) => cards.push(app.summary(m, &route)),
            Err(
                RegistryError::AliasConflict
                | RegistryError::TypeConflict
                | RegistryError::RouteConflict,
            ) => (),
            Err(e) => return Err(e.into()),
        }
    }
    if cards.is_empty() && failed {
        return Err(PROVIDERS);
    }
    Ok(cards)
}
async fn details(
    State(app): State<Arc<App>>,
    Path(key): Path<String>,
) -> Result<Response, Problem> {
    let (data, ..) = app
        .details(&key, DetailView::Full)
        .await?
        .ok_or(Problem::Missing)?;
    Ok(response(S::OK, json!({"data":data})))
}
pub(super) fn valid_ref(value: &str) -> bool {
    static REF: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i-u)^(?:work_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|imdb:tt\d{7,12}|wikidata:q[1-9]\d{0,11}|(?:tmdb|kinopoisk|tvdb|shikimori|anilist|myanimelist|worldart):\d{1,12})$").unwrap()
    });
    REF.is_match(value)
}
async fn resolve(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, Problem> {
    if !headers
        .get(CONTENT_TYPE)
        .and_then(|h| h.to_str().ok())
        .is_some_and(|s| {
            s.split(';')
                .next()
                .unwrap()
                .trim()
                .eq_ignore_ascii_case("application/json")
        })
        || body.is_empty()
    {
        return Err(INVALID);
    }
    let body: Value =
        serde_json::from_slice(&body).map_err(|_| Problem::Bad("Invalid request body"))?;
    if !body.is_object() && !body.is_array() {
        return Err(Problem::Bad("Invalid request body"));
    }
    let refs = batch_refs(&body)?;
    Ok(response(
        S::CREATED,
        json!({"data":app.resolve(&refs).await?}),
    ))
}

pub(super) fn batch_refs(body: &Value) -> Result<Vec<String>, Problem> {
    let refs: Vec<String> =
        serde_json::from_value(body["mediaRefs"].clone()).map_err(|_| INVALID)?;
    let mut unique = HashSet::new();
    if !(1..=100).contains(&refs.len()) || refs.iter().any(|s| !valid_ref(s) || !unique.insert(s)) {
        return Err(INVALID);
    }
    Ok(refs)
}

pub(super) fn component(s: &str) -> String {
    const COMPONENT: &percent_encoding::AsciiSet = &percent_encoding::NON_ALPHANUMERIC
        .remove(b'-')
        .remove(b'_')
        .remove(b'.')
        .remove(b'~')
        .remove(b'!')
        .remove(b'(')
        .remove(b')')
        .remove(b'*')
        .remove(b'\'');
    percent_encoding::utf8_percent_encode(s, COMPONENT).to_string()
}
