use super::{CatalogError, Query, Scope, Snapshot, card, error, invalid, list};

use axum::{
    extract::{RawQuery, State},
    http::StatusCode,
    response::Response,
};
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::PgPool;
use std::sync::LazyLock;
use time::OffsetDateTime;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Definition {
    id: String,
    full_collection_id: Option<String>,
}

static DEFINITIONS: LazyLock<Vec<Definition>> = LazyLock::new(|| {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Manifest {
        home_collections: Vec<Definition>,
    }
    serde_json::from_str::<Manifest>(include_str!(
        "../../../../backend/src/media/catalog/editorial-catalog.manifest.json"
    ))
    .expect("editorial manifest")
    .home_collections
});

struct Group {
    title: String,
    items: Vec<Value>,
}

type Groups = IndexMap<String, Group>;

async fn load(pool: &PgPool, totals: bool, kids: bool) -> Result<(Groups, usize), CatalogError> {
    let mut snapshot = Snapshot::open(pool).await?;
    let rows = snapshot.collections(Scope::Home { kids }, None).await?;
    let total = if totals {
        snapshot.count_items().await? as usize
    } else {
        0
    };
    if kids && rows.is_empty() {
        return Ok((Groups::new(), 0));
    }
    let routes = snapshot.register_collections(&rows, None).await?;
    let mut groups = Groups::new();
    for row in &rows {
        let group = groups
            .entry(row.collection_id.clone())
            .or_insert_with(|| Group {
                title: row.collection_title.clone(),
                items: Vec::new(),
            });
        group
            .items
            .push(card(&row.item, &routes[row.item.media_ref.as_str()]));
    }
    Ok((groups, total))
}

pub(crate) fn now() -> OffsetDateTime {
    #[cfg(feature = "contract-clock")]
    if let Ok(ms) = std::fs::read_to_string("/fixture/clock") {
        return OffsetDateTime::from_unix_timestamp_nanos(ms.parse::<i128>().unwrap() * 1_000_000)
            .unwrap();
    }
    OffsetDateTime::now_utc()
}

fn rotate(items: &[Value], at: OffsetDateTime) -> Option<(Value, OffsetDateTime)> {
    if items.is_empty() {
        return None;
    }
    let hour = at.unix_timestamp().div_euclid(3600);
    let slot = hour.rem_euclid(items.len() as i64) as usize;
    // Different aliases can resolve to the same work. Nest starts at its first occurrence.
    let start = items
        .iter()
        .position(|item| item["mediaRef"] == items[slot]["mediaRef"])?;
    let mut eligible = IndexMap::new();
    for item in items {
        if item["type"] != "anime" && item.get("backdrop").is_some() {
            eligible.entry(item["mediaRef"].as_str()?).or_insert(item);
        }
    }
    let featured = items[start..]
        .iter()
        .chain(&items[..start])
        .find_map(|item| eligible.get(item["mediaRef"].as_str()?))?;
    let next = OffsetDateTime::from_unix_timestamp((hour + 1) * 3600).ok()?;
    let expiry = format!("{}T{:02}:00:00.000Z", next.date(), next.hour());
    Some((
        json!({"featured":featured,"featuredExpiresAt":expiry}),
        next,
    ))
}

fn page_items(full_total: usize, groups: Groups, offset: usize, limit: usize) -> Vec<Value> {
    let mut result = Vec::new();

    for (id, group) in groups.into_iter().skip(offset).take(limit) {
        let total = if DEFINITIONS
            .iter()
            .any(|d| d.id == id && d.full_collection_id.is_some())
        {
            full_total
        } else {
            group.items.len()
        };
        result.push(json!({"id":id,"title":group.title,"items":group.items,"total":total}));
    }
    result
}

async fn with_featured(pool: PgPool, feed: bool) -> Result<Response, CatalogError> {
    let at = now();
    let (mut groups, full_total) = load(&pool, feed, false).await?;
    let Some((mut body, expiry)) = groups
        .shift_remove("featured")
        .and_then(|group| rotate(&group.items, at))
    else {
        return Ok(error(
            StatusCode::SERVICE_UNAVAILABLE,
            "UPSTREAM_UNAVAILABLE",
            "Home feed is temporarily unavailable",
        ));
    };
    if feed {
        body["continueWatching"] = json!([]);
        body["collections"] = Value::Array(page_items(full_total, groups, 0, DEFINITIONS.len()));
    }
    let mut response = list(body);
    response.extensions_mut().insert(expiry);
    Ok(response)
}

pub(super) async fn feed(State(pool): State<PgPool>) -> Result<Response, CatalogError> {
    with_featured(pool, true).await
}

pub(super) async fn featured(State(pool): State<PgPool>) -> Result<Response, CatalogError> {
    with_featured(pool, false).await
}

pub(super) async fn page(
    State(pool): State<PgPool>,
    RawQuery(raw): RawQuery,
) -> Result<Response, CatalogError> {
    let Some(q) = Query::parse(raw, false, super::number) else {
        return Ok(invalid());
    };
    let offset = q.offset.unwrap_or(0.);
    let limit = q.limit.unwrap_or(24) as usize;
    let (mut groups, full_total) = load(&pool, true, false).await?;
    groups.shift_remove("featured");
    let total = groups.len();
    let items = page_items(full_total, groups, offset as usize, limit);
    Ok(list(
        json!({"collections":items,"offset":offset,"limit":limit,"total":total}),
    ))
}

pub(super) async fn kids(State(pool): State<PgPool>) -> Result<Response, CatalogError> {
    let at = now();
    let (groups, _) = load(&pool, false, true).await?;
    let mut candidates = IndexMap::new();
    for limit in [2, usize::MAX] {
        for group in groups.values() {
            for item in group
                .items
                .iter()
                .filter(|item| item.get("backdrop").is_some())
                .take(limit)
            {
                candidates.insert(item["mediaRef"].as_str().unwrap(), item);
            }
        }
    }
    let items: Vec<_> = candidates.into_values().take(10).cloned().collect();
    let Some((mut body, expiry)) = rotate(&items, at) else {
        return Ok(error(
            StatusCode::SERVICE_UNAVAILABLE,
            "UPSTREAM_UNAVAILABLE",
            "Kids collections are unavailable",
        ));
    };
    body["collections"] = Value::Array(
        groups
            .into_iter()
            .map(|(id, g)| json!({"id":id,"title":g.title,"items":g.items}))
            .collect(),
    );
    let mut result = super::data(body);
    result.extensions_mut().insert(expiry);
    Ok(result)
}
