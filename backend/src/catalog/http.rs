pub(crate) mod cache;
pub(crate) use home::now;
mod home;
use cache::data;

use super::{CatalogError, Item, Scope, Snapshot};
use crate::registry::{self, MediaRoute, MediaType, RegistryError};
use axum::{
    Router,
    extract::{Path, RawQuery, State},
    http::{StatusCode, header::CONTENT_TYPE},
    response::{IntoResponse, Response},
    routing::get,
};
use indexmap::IndexMap;
use serde_json::{Value, json};
use sqlx::PgPool;

pub(crate) fn router(pool: PgPool, recommendations: Router) -> Router {
    Router::new()
        .route("/api/v1/media/kids", get(home::kids))
        .route("/api/v1/media/home", get(home::feed))
        .route("/api/v1/media/home/featured", get(home::featured))
        .route("/api/v1/media/home/collections", get(home::page))
        .route("/api/v1/media/catalog", get(catalog))
        .route("/api/v1/media/catalog/{locator}", get(summary))
        .route("/api/v1/media/collections/editorial-picks", get(picks))
        .with_state(pool)
        .merge(recommendations)
        .route_layer(axum::middleware::from_fn_with_state(
            std::sync::Arc::new(std::sync::Mutex::new(cache::Cache::default())),
            cache::serve,
        ))
}

pub(crate) fn response(status: StatusCode, body: Value) -> Response {
    (status, [(CONTENT_TYPE, crate::JSON)], body.to_string()).into_response()
}

fn list(mut body: Value) -> Response {
    for flag in ["partial", "degraded", "stale"] {
        body[flag] = Value::Bool(false);
    }
    data(body)
}

pub(crate) fn error(status: StatusCode, code: &str, message: &str) -> Response {
    response(status, json!({"error":{"code":code,"message":message}}))
}

pub(crate) fn internal_error() -> Response {
    error(
        StatusCode::INTERNAL_SERVER_ERROR,
        "INTERNAL_ERROR",
        "Internal server error",
    )
}

impl IntoResponse for CatalogError {
    fn into_response(self) -> Response {
        use StatusCode as S;
        match self {
            Self::Unpublished => error(
                S::SERVICE_UNAVAILABLE,
                "UPSTREAM_UNAVAILABLE",
                &self.to_string(),
            ),
            Self::Registry(RegistryError::Unavailable | RegistryError::MissingTarget) => {
                error(S::NOT_FOUND, "RESOURCE_NOT_FOUND", "Not Found")
            }
            Self::Database(_)
            | Self::InvalidIdentity(_)
            | Self::Registry(RegistryError::Database(_)) => internal_error(),
            Self::Registry(_) => error(S::CONFLICT, "RESOURCE_CONFLICT", &self.to_string()),
        }
    }
}

// Nest applies Number() before checking integer and range constraints.
pub(crate) fn number(raw: &str) -> Option<f64> {
    let s = trim_number(raw);
    if s.is_empty() {
        return Some(0.0);
    }
    if let Some((digits, base)) = radix_digits(s) {
        let n = digits.chars().try_fold(0.0, |n, c| {
            Some(n * f64::from(base) + f64::from(c.to_digit(base)?))
        })?;
        return (!digits.is_empty() && n.is_finite()).then_some(n);
    }
    let n = s.parse::<f64>().ok()?;
    (n.fract() == 0. && n >= 0.).then_some(n)
}

fn trim_number(raw: &str) -> &str {
    raw.trim_matches(|c: char| c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}'))
}

fn radix_digits(s: &str) -> Option<(&str, u32)> {
    let prefix = s.get(..2)?;
    [("0x", 16), ("0b", 2), ("0o", 8)]
        .into_iter()
        .find(|(p, _)| prefix.eq_ignore_ascii_case(p))
        .map(|(_, base)| (&s[2..], base))
}

// Number() rounds i64::MAX up to 2^63. Keep SQL OFFSET exact through JSON.
fn catalog_offset(raw: &str) -> Option<i64> {
    let s = trim_number(raw);
    if s.is_empty() {
        return Some(0);
    }
    if let Some((digits, base)) = radix_digits(s) {
        return (!digits.starts_with(['+', '-']))
            .then(|| i64::from_str_radix(digits, base).ok())?;
    }
    if !s.contains(['.', 'e', 'E']) {
        return s.parse().ok().filter(|n| *n >= 0);
    }

    // Validate decimal syntax, then shift only whole powers of ten.
    number(s)?;
    let (mantissa, exponent) = s.split_once(['e', 'E']).unwrap_or((s, "0"));
    let (whole, fraction) = mantissa.split_once('.').unwrap_or((mantissa, ""));
    let digits = format!("{whole}{fraction}");
    let significant = digits.trim_end_matches('0');
    if matches!(significant, "" | "+" | "-") {
        return Some(0);
    }
    let power = exponent
        .parse::<i32>()
        .ok()?
        .checked_sub(fraction.len() as i32)?
        .checked_add((digits.len() - significant.len()) as i32)?;
    significant
        .parse::<i64>()
        .ok()
        .filter(|n| *n >= 0)?
        .checked_mul(10_i64.checked_pow(power.try_into().ok()?)?)
}

#[derive(Default)]
struct Query<T> {
    kind: Option<String>,
    offset: Option<T>,
    limit: Option<i64>,
}

impl<T: Default> Query<T> {
    fn parse(
        raw: Option<String>,
        catalog: bool,
        parse_offset: fn(&str) -> Option<T>,
    ) -> Option<Self> {
        let max = if catalog { 20 } else { 24 };
        let mut q = Self::default();
        for (key, value) in
            url::form_urlencoded::parse(raw.as_deref().unwrap_or_default().as_bytes())
        {
            match key.as_ref() {
                "type" if catalog => {
                    if q.kind.is_some() || !matches!(value.as_ref(), "movie" | "series" | "anime") {
                        return None;
                    }
                    q.kind = Some(value.into_owned());
                }
                "offset" => {
                    if q.offset.replace(parse_offset(&value)?).is_some() {
                        return None;
                    }
                }
                "limit" => {
                    let n = number(&value)? as i64;
                    if !(1..=max).contains(&n) || q.limit.replace(n).is_some() {
                        return None;
                    }
                }
                _ => (),
            }
        }
        Some(q)
    }
}

fn invalid() -> Response {
    error(
        StatusCode::BAD_REQUEST,
        "VALIDATION_FAILED",
        "Bad Request Exception",
    )
}

fn artwork(
    kind: &str,
    key: Option<&str>,
    width: Option<i32>,
    height: Option<i32>,
) -> Option<Value> {
    let key = key.filter(|s| !s.is_empty())?;
    let mut image =
        json!({"url":format!("/api/v1/media/assets/{kind}/{key}"),"width":width,"height":height});
    image.as_object_mut().unwrap().retain(|_, v| !v.is_null());
    Some(image)
}

pub(crate) fn card(item: &Item, route: &MediaRoute) -> Value {
    let mut value = json!({
        "mediaRef":route.media_ref,"slug":route.slug,"type":item.r#type,"title":item.title,
        "originalTitle":item.original_title,"year":item.year,"shortDescription":item.short_description,
        "poster":artwork("poster",item.poster_object_key.as_deref(),item.poster_width,item.poster_height),
        "backdrop":artwork("backdrop",item.backdrop_object_key.as_deref(),item.backdrop_width,item.backdrop_height),
        "genres":item.genres,"rating":item.rating.map(|value|json!({"value":value,"scale":10}))
    });
    value.as_object_mut().unwrap().retain(|_, v| !v.is_null());
    value
}

async fn catalog(
    State(pool): State<PgPool>,
    RawQuery(raw): RawQuery,
) -> Result<Response, CatalogError> {
    let Some(Query {
        kind: Some(kind),
        offset,
        limit,
    }) = Query::parse(raw, true, catalog_offset)
    else {
        return Ok(invalid());
    };
    let page = match (offset, limit) {
        (None, None) => None,
        (Some(o), Some(l)) => Some((o, l)),
        _ => return Ok(invalid()),
    };
    Ok(list(catalog_data(&pool, &kind, page).await?))
}

pub(crate) async fn seo_items(pool: &PgPool, kind: &str) -> Result<Value, CatalogError> {
    Ok(catalog_data(pool, kind, None).await?["items"].take())
}

async fn catalog_data(
    pool: &PgPool,
    kind: &str,
    page: Option<(i64, i64)>,
) -> Result<Value, CatalogError> {
    let scope = Scope::Catalog(Some(kind));
    let mut snapshot = Snapshot::open(pool).await?;
    let rows = snapshot.collections(scope, page).await?;
    let total = if page.is_some() {
        Some(snapshot.count_collections(scope).await?)
    } else {
        None
    };
    let routes = snapshot.register_collections(&rows, total).await?;
    let mut groups = IndexMap::new();
    let mut items = IndexMap::new();
    for row in &rows {
        let key = row.item.media_ref.as_str();
        let route = &routes[key];
        let (_, refs) = groups
            .entry(&row.collection_id)
            .or_insert_with(|| (&row.collection_title, Vec::new()));
        refs.push(&route.media_ref);
        items.insert(key, &row.item);
    }
    let prefix = format!("{kind}-");
    let groups: Vec<_> = groups
        .into_iter()
        .map(|(id, (title, refs))| {
            let id = id.replacen(&prefix, "", 1);
            json!({"id": id, "title": title, "mediaRefs": refs})
        })
        .collect();
    let items: Vec<_> = items
        .into_iter()
        .map(|(key, item)| card(item, &routes[key]))
        .collect();
    let mut body = json!({"items":items,"collections":groups});
    if let (Some((offset, limit)), Some(total)) = (page, total) {
        body["offset"] = json!(offset);
        body["limit"] = json!(limit);
        body["total"] = json!(total);
    }
    Ok(body)
}

async fn picks(
    State(pool): State<PgPool>,
    RawQuery(raw): RawQuery,
) -> Result<Response, CatalogError> {
    let Some(q) = Query::parse(raw, false, number) else {
        return Ok(invalid());
    };
    let offset = q.offset.unwrap_or(0.0);
    let limit = q.limit.unwrap_or(24) as usize;
    let mut snapshot = Snapshot::open(&pool).await?;
    let rows = snapshot.collections(Scope::Catalog(None), None).await?;
    let routes = snapshot.register_collections(&rows, None).await?;
    let mut types = [IndexMap::new(), IndexMap::new(), IndexMap::new()];
    for row in &rows {
        let index = match row.item.r#type {
            MediaType::Movie => 0,
            MediaType::Series => 1,
            MediaType::Anime => 2,
        };
        types[index].insert(row.item.media_ref.as_str(), &row.item);
    }
    let total: usize = types.iter().map(IndexMap::len).sum();
    let rounds = types.iter().map(IndexMap::len).max().unwrap_or_default();
    let items: Vec<_> = (0..rounds)
        .flat_map(|i| types.iter().filter_map(move |group| group.get_index(i)))
        .skip(offset as usize)
        .take(limit)
        .map(|(key, item)| card(item, &routes[*key]))
        .collect();
    Ok(list(
        json!({"items":items,"total":total,"offset":offset,"limit":limit}),
    ))
}

async fn summary(
    State(pool): State<PgPool>,
    Path(locator): Path<String>,
) -> Result<Response, CatalogError> {
    Ok(match published(&pool, &locator).await? {
        Some(value) => data(value),
        None => crate::not_found().await,
    })
}

pub(crate) async fn published(pool: &PgPool, locator: &str) -> Result<Option<Value>, CatalogError> {
    let identity = registry::resolve(pool, locator).await?;
    let aliases = match &identity {
        Some(id) => id.aliases.iter().map(String::as_str).collect(),
        None => vec![locator],
    };
    let mut snapshot = Snapshot::open(pool).await?;
    let Some((_, item)) = snapshot.item_matches(&aliases).await?.into_iter().next() else {
        return Ok(None);
    };
    let route = match identity {
        Some(id) => id.route,
        None => snapshot
            .register([&item])
            .await?
            .swap_remove(item.media_ref.as_str())
            .ok_or(RegistryError::Unavailable)?,
    };
    Ok(Some(card(&item, &route)))
}

#[cfg(test)]
mod tests {
    use super::catalog_offset;

    #[test]
    fn sql_offset_is_an_exact_nonnegative_integer() {
        for (value, expected) in [
            ("", 0),
            ("-0.0", 0),
            (" +1 ", 1),
            ("0b10", 2),
            ("0O7", 7),
            ("10e-1", 1),
            (".25e2", 25),
            ("9007199254740993", 9007199254740993),
            ("92233720368547758070e-1", i64::MAX),
        ] {
            assert_eq!(catalog_offset(value), Some(expected), "{value}");
        }
        for value in [
            "-1",
            "0x-1",
            "0b+1",
            "0o",
            "1e-500",
            "1.00000000000000001",
            "9223372036854775808",
            "9.223372036854775808e18",
            "1e19",
            "1e500",
        ] {
            assert_eq!(catalog_offset(value), None, "{value}");
        }
    }
}
