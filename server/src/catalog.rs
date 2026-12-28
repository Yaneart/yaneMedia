//! Published editorial data shared by Home and Public. Publishing stays with NestJS.
pub(crate) mod http;
use crate::registry::{self, MediaRoute, MediaType, Registration, RegistryError};
use futures_util::future::join_all;
use indexmap::IndexMap;
use sqlx::{PgPool, Row, postgres::PgRow};
use std::collections::HashMap;

#[derive(Debug, thiserror::Error)]
pub enum CatalogError {
    #[error("Stored catalog identity is invalid for {0}")]
    InvalidIdentity(String),
    #[error("Published media catalog is unavailable")]
    Unpublished,
    #[error(transparent)]
    Registry(#[from] RegistryError),
    #[error(transparent)]
    Database(#[from] sqlx::Error),
}

#[derive(Clone)]
#[cfg_attr(test, derive(serde::Serialize), serde(rename_all = "camelCase"))]
pub struct Item {
    pub media_ref: String,
    pub r#type: MediaType,
    pub title: String,
    pub original_title: Option<String>,
    pub year: Option<i32>,
    pub short_description: Option<String>,
    pub genres: Vec<String>,
    pub rating: Option<f64>,
    pub poster_object_key: Option<String>,
    pub poster_width: Option<i32>,
    pub poster_height: Option<i32>,
    pub backdrop_object_key: Option<String>,
    pub backdrop_width: Option<i32>,
    pub backdrop_height: Option<i32>,
}

fn item(row: &PgRow) -> sqlx::Result<Item> {
    Ok(Item {
        media_ref: row.try_get("media_ref")?,
        r#type: match row.try_get("type")? {
            "movie" => MediaType::Movie,
            "series" => MediaType::Series,
            "anime" => MediaType::Anime,
            _ => return Err(sqlx::Error::Protocol("unknown media type".into())),
        },
        title: row.try_get("title")?,
        original_title: row.try_get("original_title")?,
        year: row.try_get("year")?,
        short_description: row.try_get("short_description")?,
        genres: row.try_get("genres")?,
        rating: row.try_get("rating")?,
        poster_object_key: row.try_get("poster")?,
        poster_width: row.try_get("poster_width")?,
        poster_height: row.try_get("poster_height")?,
        backdrop_object_key: row.try_get("backdrop")?,
        backdrop_width: row.try_get("backdrop_width")?,
        backdrop_height: row.try_get("backdrop_height")?,
    })
}

#[cfg_attr(test, derive(serde::Serialize), serde(rename_all = "camelCase"))]
pub struct CollectionRow {
    pub collection_id: String,
    pub collection_title: String,
    pub collection_position: i32,
    pub media_position: i32,
    #[cfg_attr(test, serde(flatten))]
    pub item: Item,
}

#[derive(Clone, Copy)]
pub enum Scope<'a> {
    Catalog(Option<&'a str>),
    Home { kids: bool },
}

impl<'a> Scope<'a> {
    fn filters(self) -> (&'static str, Option<&'a str>, bool) {
        match self {
            Self::Catalog(kind) => ("catalog", kind, false),
            Self::Home { kids } => ("home", None, kids),
        }
    }
}

// Editorial refs use a stricter grammar than general registry locators.
pub(crate) fn external_id(key: &str) -> Option<(&'static str, &str)> {
    let (name, value) = key.split_once(':')?;
    let (name, digits) = match name {
        "imdb" if value.starts_with("tt") && value.len() >= 9 => ("imdb", &value[2..]),
        "kinopoisk" => ("kinopoisk", value),
        "shikimori" => ("shikimori", value),
        "myanimelist" => ("myAnimeList", value),
        "anilist" => ("aniList", value),
        _ => return None,
    };
    (!digits.is_empty() && digits.len() <= 12 && digits.bytes().all(|b| b.is_ascii_digit()))
        .then_some((name, value))
}

// Keep all editorial reads in one PostgreSQL snapshot. Release the connection
// before any registry operation, which may need its own write transaction.
pub(crate) struct Snapshot<'p> {
    pool: &'p PgPool,
    tx: sqlx::Transaction<'static, sqlx::Postgres>,
}

impl<'p> Snapshot<'p> {
    pub(crate) async fn open(pool: &'p PgPool) -> sqlx::Result<Self> {
        let tx = pool
            .begin_with("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
            .await?;
        Ok(Self { pool, tx })
    }
    async fn collections(
        &mut self,
        scope: Scope<'_>,
        page: Option<(i64, i64)>,
    ) -> sqlx::Result<Vec<CollectionRow>> {
        let (scope, kind, kids) = scope.filters();
        let (offset, limit) = page.unzip();
        sqlx::query(include_str!("catalog/collections.sql"))
            .bind(scope)
            .bind(kind)
            .bind(kids)
            .bind(limit)
            .bind(offset)
            .try_map(|row: PgRow| {
                Ok(CollectionRow {
                    collection_id: row.try_get("stable_id")?,
                    collection_title: row.try_get("collection_title")?,
                    collection_position: row.try_get("position")?,
                    media_position: row.try_get("media_position")?,
                    item: item(&row)?,
                })
            })
            .fetch_all(&mut *self.tx)
            .await
    }

    // Like Nest, count all untyped Home collections regardless of the kids filter.
    async fn count_collections(&mut self, scope: Scope<'_>) -> sqlx::Result<i32> {
        let (scope, kind, _) = scope.filters();
        sqlx::query_scalar(include_str!("catalog/count_collections.sql"))
            .bind(scope)
            .bind(kind)
            .fetch_one(&mut *self.tx)
            .await
    }

    async fn count_items(&mut self) -> sqlx::Result<i32> {
        sqlx::query_scalar(include_str!("catalog/count_items.sql"))
            .fetch_one(&mut *self.tx)
            .await
    }

    pub(crate) async fn editorial_ids(
        &mut self,
        locator: &str,
    ) -> Result<Vec<String>, sqlx::Error> {
        sqlx::query_scalar(
            "select a.external_media_ref from media_catalog_identities m
            join catalog_revisions r on r.id=m.revision_id
            join media_catalog_identities a using (revision_id, media_ref)
            where r.status='published' and m.external_media_ref=$1",
        )
        .bind(locator)
        .fetch_all(&mut *self.tx)
        .await
    }

    // Old links still match ready items removed from active collections.
    pub(crate) async fn item_matches<'a>(
        &mut self,
        refs: &[&'a str],
    ) -> sqlx::Result<Vec<(&'a str, Item)>> {
        if refs.is_empty() {
            return Ok(vec![]);
        }
        let rows = sqlx::query(include_str!("catalog/matches.sql"))
            .bind(refs)
            .fetch_all(&mut *self.tx)
            .await?;
        let mut found = HashMap::new();
        for row in &rows {
            found.insert(row.try_get::<&str, _>("external_media_ref")?, item(row)?);
        }
        Ok(refs
            .iter()
            .filter_map(|&key| Some((key, found.get(key)?.clone())))
            .collect())
    }

    async fn register_collections(
        self,
        rows: &[CollectionRow],
        total: Option<i32>,
    ) -> Result<IndexMap<&str, MediaRoute>, CatalogError> {
        if total.map_or(rows.is_empty(), |n| n == 0) {
            return Err(CatalogError::Unpublished);
        }
        self.register(rows.iter().map(|row| &row.item)).await
    }

    pub(crate) async fn register<'a>(
        mut self,
        rows: impl IntoIterator<Item = &'a Item>,
    ) -> Result<IndexMap<&'a str, MediaRoute>, CatalogError> {
        let unique: IndexMap<_, _> = rows
            .into_iter()
            .map(|r| (r.media_ref.as_str(), r))
            .collect();
        let keys: Vec<_> = unique.keys().copied().collect();
        if keys.is_empty() {
            return Ok(IndexMap::new());
        }
        let identities =
            sqlx::query_as::<_, (String, String)>(include_str!("catalog/identities.sql"))
                .bind(keys)
                .fetch_all(&mut *self.tx)
                .await?;
        self.tx.commit().await?;
        let pool = self.pool;
        let mut grouped = HashMap::<_, IndexMap<&str, String>>::new();
        for (key, alias) in identities {
            let invalid = || CatalogError::InvalidIdentity(key.clone());
            let (name, value) = external_id(&alias).ok_or_else(invalid)?;
            let ids = grouped.entry(key.clone()).or_default();
            if ids
                .insert(name, value.into())
                .is_some_and(|old| old != value)
            {
                return Err(invalid());
            }
        }
        let mut candidates = Vec::new();
        for (key, row) in unique {
            let ids = if let Some(ids) = grouped.remove(key) {
                ids
            } else {
                let (name, value) = external_id(key).ok_or(RegistryError::Unavailable)?;
                IndexMap::from([(name, value.to_owned())])
            };
            let aliases: Vec<_> = ids.iter().map(|(name, v)| format!("{name}:{v}")).collect();
            candidates.push((key, row, ids, aliases));
        }
        let aliases: Vec<_> = candidates
            .iter()
            .flat_map(|(_, _, _, a)| a.iter().map(String::as_str))
            .collect();
        let known = registry::resolve_routes(pool, &aliases).await?;
        // As in Nest, each unknown work owns its transaction. A conflict in one
        // registration must not cancel independent writes later in the same batch.
        // Promise.all reports the first error to finish, not the first in row order.
        let first_error = std::sync::OnceLock::new();
        let mut refresh = false;
        let pending = candidates.iter().map(|(key, row, ids, aliases)| {
            let existing = known.get(aliases[0].as_str()).filter(|first| {
                aliases.iter().all(|a| {
                    known
                        .get(a.as_str())
                        .is_some_and(|r| r.media_ref == first.media_ref)
                })
            });
            let error = &first_error;
            refresh |= existing.is_none() && aliases.len() > 1;
            async move {
                if let Some(route) = existing {
                    return Some((*key, route.clone()));
                }
                let input = Registration {
                    r#type: row.r#type,
                    ids: ids
                        .iter()
                        .map(|(&name, v)| (name.into(), v.as_str().into()))
                        .collect(),
                    title: row.title.clone(),
                    original_title: row.original_title.clone(),
                    year: row.year,
                };
                match registry::resolve_or_merge_verified(pool, &input).await {
                    Ok(identity) => Some((*key, identity.route)),
                    Err(e) => {
                        let _ = error.set(e);
                        None
                    }
                }
            }
        });
        let entries = join_all(pending).await;
        if let Some(error) = first_error.into_inner() {
            return Err(error.into());
        }
        let mut routes: IndexMap<_, _> = entries.into_iter().flatten().collect();
        // A verified merge can redirect even a previously known route on this page.
        if refresh && routes.len() > 1 {
            let refs: Vec<_> = routes.values().map(|r| r.media_ref.clone()).collect();
            let keys: Vec<_> = refs.iter().map(String::as_str).collect();
            let current = registry::resolve_routes(pool, &keys).await?;
            for route in routes.values_mut() {
                if let Some(updated) = current.get(route.media_ref.as_str()) {
                    *route = updated.clone()
                }
            }
        }
        Ok(routes)
    }
}
#[cfg(test)]
mod tests;
