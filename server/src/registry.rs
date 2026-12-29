use indexmap::IndexMap;
use sqlx::{PgPool, Row, postgres::PgRow};
use std::collections::{BTreeMap, HashMap, HashSet};

mod canonicalization;
pub use canonicalization::{
    MediaRefMapping, canonicalize_all_users_media, canonicalize_user_media,
};
pub(crate) use canonicalization::{begin_media_write, begin_user_write, resolve_write_refs};
mod merge;
mod registration;
pub use registration::{MediaType, Registration, resolve_or_create, resolve_or_merge_verified};

#[derive(Debug, thiserror::Error)]
pub enum RegistryError {
    #[error("User ID is required")]
    MissingOwner,
    #[error("Cyclic media redirect")]
    Cycle,
    #[error("Media redirect target is unavailable")]
    MissingTarget,
    #[error("Media identity is unavailable")]
    Unavailable,
    #[error("Conflicting media aliases")]
    AliasConflict,
    #[error("Conflicting media type")]
    TypeConflict,
    #[error("Could not allocate a media route")]
    RouteConflict,
    #[error(transparent)]
    Database(#[from] sqlx::Error),
}

#[derive(Clone, Debug)]
#[cfg_attr(test, derive(serde::Serialize), serde(rename_all = "camelCase"))]
pub struct MediaRoute {
    pub media_ref: String,
    pub slug: String,
}

#[derive(Debug)]
#[cfg_attr(test, derive(serde::Serialize))]
pub struct Identity {
    #[cfg_attr(test, serde(flatten))]
    pub route: MediaRoute,
    pub r#type: String,
    pub ids: BTreeMap<String, String>,
    pub aliases: Vec<String>,
}

const NAMESPACES: [&str; 9] = [
    "imdb",
    "tmdb",
    "kinopoisk",
    "tvdb",
    "wikidata",
    "shikimori",
    "myAnimeList",
    "aniList",
    "worldArt",
];

fn parse_alias(locator: &str) -> Option<(&'static str, String)> {
    let (name, raw) = locator.split_once(':')?;
    let name = name.to_lowercase();
    let namespace = NAMESPACES
        .into_iter()
        .find(|n| n.eq_ignore_ascii_case(&name))?;
    Some((namespace, normalize_id(namespace, raw)?))
}

fn normalize_id(namespace: &str, raw: &str) -> Option<String> {
    // ECMAScript trim includes BOM but excludes NEXT LINE.
    let value = raw.trim_matches(|c: char| c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}'));
    if value.is_empty() || value.len() > 128 {
        return None;
    }
    let digits = |s: &str| s.bytes().all(|b| b.is_ascii_digit());
    let normalized = match namespace {
        "imdb" => {
            let id = value.to_ascii_lowercase();
            let suffix = id.strip_prefix("tt")?;
            if !(7..=12).contains(&suffix.len()) || !digits(suffix) {
                return None;
            }
            id
        }
        "wikidata" => {
            let id = value.to_ascii_uppercase();
            let suffix = id.strip_prefix('Q')?;
            if suffix.is_empty() || suffix.starts_with('0') || !digits(suffix) {
                return None;
            }
            id
        }
        _ => {
            let id = value.trim_start_matches('0');
            if id.is_empty() || !digits(id) {
                return None;
            }
            id.to_owned()
        }
    };
    Some(normalized)
}

// Resolve roots and all hops in one PostgreSQL statement per batch.
async fn lookup(pool: &PgPool, inputs: &[&str], full: bool) -> Result<Vec<PgRow>, RegistryError> {
    let (names, values): (Vec<_>, Vec<_>) = inputs
        .iter()
        .map(|s| parse_alias(s).map_or((None, None), |(n, v)| (Some(n), Some(v))))
        .unzip();
    let rows = sqlx::query(include_str!("registry/routes.sql"))
        .bind(inputs)
        .bind(names)
        .bind(values)
        .bind(full)
        .fetch_all(pool)
        .await?;
    for row in &rows {
        if row.try_get::<bool, _>("cyclic")? {
            return Err(RegistryError::Cycle);
        }
        for field in ["ref", "slug"] {
            if row
                .try_get::<Option<&str>, _>(field)?
                .is_none_or(|s| !full && s.is_empty())
            {
                return Err(RegistryError::MissingTarget);
            }
        }
    }
    Ok(rows)
}

fn route(row: &PgRow) -> sqlx::Result<MediaRoute> {
    Ok(MediaRoute {
        media_ref: row.try_get("ref")?,
        slug: row.try_get("slug")?,
    })
}

pub async fn resolve(pool: &PgPool, locator: &str) -> Result<Option<Identity>, RegistryError> {
    let rows = lookup(pool, &[locator], true).await?;
    let Some(work) = rows.first() else {
        return Ok(None);
    };
    identity(route(work)?, work.try_get("kind")?, &rows)
        .map(Some)
        .map_err(Into::into)
}

fn identity(route: MediaRoute, kind: String, rows: &[PgRow]) -> sqlx::Result<Identity> {
    let mut ids = BTreeMap::new();
    let mut aliases = Vec::new();
    for row in rows {
        if let Some(namespace) = row.try_get::<Option<String>, _>("namespace")? {
            let value: String = row.try_get("value")?;
            aliases.push(format!("{namespace}:{value}"));
            ids.insert(namespace, value);
        }
    }
    aliases.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    Ok(Identity {
        route,
        r#type: kind,
        ids,
        aliases,
    })
}

pub async fn resolve_routes<'a>(
    pool: &PgPool,
    locators: &[&'a str],
) -> Result<IndexMap<&'a str, MediaRoute>, RegistryError> {
    let mut seen = HashSet::new();
    let unique: Vec<_> = locators
        .iter()
        .copied()
        .filter(|s| seen.insert(*s))
        .collect();
    let mut result = IndexMap::new();
    for batch in unique.chunks(100) {
        let rows = lookup(pool, batch, false).await?;
        let mut found = HashMap::new();
        for row in &rows {
            found.insert(row.try_get::<&str, _>("locator")?, route(row)?);
        }
        for &key in batch {
            if let Some(route) = found.remove(key) {
                result.insert(key, route);
            }
        }
    }
    Ok(result)
}

pub async fn resolve_refs<'a>(
    pool: &PgPool,
    locators: &[&'a str],
) -> Result<IndexMap<&'a str, String>, RegistryError> {
    Ok(resolve_routes(pool, locators)
        .await?
        .into_iter()
        .map(|(key, route)| (key, route.media_ref))
        .collect())
}

#[cfg(test)]
mod tests;
