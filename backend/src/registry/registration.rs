use super::{Identity, MediaRoute, NAMESPACES, RegistryError, identity, normalize_id};
use serde::Deserialize;
use serde_json::{Map, Value};
use sqlx::{PgPool, Postgres, Transaction};
use unicode_normalization::UnicodeNormalization;

#[derive(Clone, Copy, Deserialize, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum MediaType {
    Movie,
    Series,
    Anime,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Registration {
    pub r#type: MediaType,
    pub ids: Map<String, Value>,
    pub title: String,
    pub original_title: Option<String>,
    pub year: Option<i32>,
}

fn slug(title: &str) -> String {
    const LETTERS: [&str; 32] = [
        "a", "b", "v", "g", "d", "e", "zh", "z", "i", "y", "k", "l", "m", "n", "o", "p", "r", "s",
        "t", "u", "f", "h", "ts", "ch", "sh", "sch", "", "y", "", "e", "yu", "ya",
    ];
    let mut result = String::new();
    // NFKD decomposes ё and й before transliteration.
    for c in title.nfkd().flat_map(char::to_lowercase) {
        match c {
            'а'..='я' => result.push_str(LETTERS[c as usize - 'а' as usize]),
            'a'..='z' | '0'..='9' => result.push(c),
            '\u{0300}'..='\u{036f}' => (),
            _ if !result.is_empty() && !result.ends_with('-') => result.push('-'),
            _ => (),
        }
    }
    if result.ends_with('-') {
        result.pop();
    }
    result.truncate(240);
    if result.is_empty() {
        "media".into()
    } else {
        result
    }
}

async fn allocate(
    tx: &mut Transaction<'_, Postgres>,
    input: &Registration,
    kind: &str,
) -> Result<MediaRoute, RegistryError> {
    let media_ref: String = sqlx::query_scalar("select 'work_' || gen_random_uuid()::text")
        .fetch_one(&mut **tx)
        .await?;
    let base = input
        .original_title
        .as_deref()
        .map(slug)
        .filter(|s| s != "media")
        .unwrap_or_else(|| slug(&input.title));
    let candidates = [
        Some(base.clone()),
        input
            .year
            .filter(|&y| y != 0)
            .map(|y| format!("{base}-{y}")),
        Some(format!("{base}-{kind}")),
        Some(format!("{base}-{}", &media_ref[media_ref.len() - 8..])),
    ];
    for slug in candidates.into_iter().flatten() {
        let inserted = sqlx::query(
            "insert into media_works(media_ref,type,slug)
            values ($1,$2::text::media_type,$3) on conflict do nothing",
        )
        .bind(&media_ref)
        .bind(kind)
        .bind(&slug)
        .execute(&mut **tx)
        .await?;
        if inserted.rows_affected() == 1 {
            return Ok(MediaRoute { media_ref, slug });
        }
    }
    Err(RegistryError::RouteConflict)
}

async fn matches(
    tx: &mut Transaction<'_, Postgres>,
    names: &[&str],
    values: &[String],
) -> sqlx::Result<Vec<String>> {
    sqlx::query_scalar(
        "select distinct media_ref from media_work_aliases
        join unnest($1::text[], $2::text[]) as input(namespace,value) using(namespace,value)",
    )
    .bind(names)
    .bind(values)
    .fetch_all(&mut **tx)
    .await
}

pub async fn resolve_or_create(
    pool: &PgPool,
    input: &Registration,
) -> Result<Identity, RegistryError> {
    upsert(pool, input, false).await
}

pub async fn resolve_or_merge_verified(
    pool: &PgPool,
    input: &Registration,
) -> Result<Identity, RegistryError> {
    upsert(pool, input, true).await
}

async fn upsert(
    pool: &PgPool,
    input: &Registration,
    verified: bool,
) -> Result<Identity, RegistryError> {
    let kind = match input.r#type {
        MediaType::Movie => "movie",
        MediaType::Series => "series",
        MediaType::Anime => "anime",
    };
    let (names, values): (Vec<_>, Vec<_>) = NAMESPACES
        .into_iter()
        .filter_map(|name| {
            let value = match input.ids.get(name)? {
                Value::String(s) => normalize_id(name, s)?,
                Value::Number(n) => {
                    let number = n.as_f64()?;
                    if number.fract() != 0.0 || number.abs() > 9_007_199_254_740_991.0 {
                        return None;
                    }
                    normalize_id(name, &(number as i64).to_string())?
                }
                _ => return None,
            };
            Some((name, value))
        })
        .unzip();
    if names.is_empty() {
        return Err(RegistryError::Unavailable);
    }
    let mut tx = pool.begin().await?;
    for (name, value) in names.iter().zip(&values) {
        sqlx::query("select pg_advisory_xact_lock(hashtext($1))")
            .bind(format!("{name}:{value}"))
            .execute(&mut *tx)
            .await?;
    }
    let mut refs = matches(&mut tx, &names, &values).await?;
    if !refs.is_empty() {
        let lock = if refs.len() == 1 {
            "select pg_advisory_xact_lock_shared(725134, 7)"
        } else {
            "select pg_advisory_xact_lock(725134, 7)"
        };
        sqlx::query(lock).execute(&mut *tx).await?;
        // Another transaction may have moved aliases while we waited.
        refs = matches(&mut tx, &names, &values).await?;
    }
    if refs.len() > 1 && !verified {
        return Err(RegistryError::AliasConflict);
    }
    let (route, kind) = if refs.is_empty() {
        (allocate(&mut tx, input, kind).await?, kind.to_owned())
    } else {
        let works = sqlx::query_as::<_, (String, String, String, i64)>(
            "select media_ref,slug,type::text,floor(extract(epoch from created_at)*1000)::bigint
             from media_works where media_ref=any($1) order by media_ref for no key update",
        )
        .bind(&refs)
        .fetch_all(&mut *tx)
        .await?;
        // Nest compares JS Dates (milliseconds), then lowercase work UUIDs.
        let (media_ref, slug, stored_kind, _) = if works.len() == 1 {
            &works[0]
        } else {
            works
                .iter()
                .filter(|w| w.2 == kind)
                .min_by_key(|w| (w.3, &w.0))
                .ok_or(RegistryError::AliasConflict)?
        };
        if stored_kind != kind && !verified {
            return Err(RegistryError::TypeConflict);
        }
        if works.len() > 1 {
            let conflict: bool = sqlx::query_scalar(
                "select exists(
                select from media_work_aliases where media_ref=any($1)
                group by namespace having count(distinct value)>1)",
            )
            .bind(&refs)
            .fetch_one(&mut *tx)
            .await?;
            if conflict {
                return Err(RegistryError::AliasConflict);
            }
            let sources: Vec<_> = refs
                .iter()
                .filter(|r| *r != media_ref)
                .map(String::as_str)
                .collect();
            super::merge::merge(&mut tx, media_ref, &sources).await?;
        }
        let stored_kind = stored_kind.clone();
        let conflict: bool = sqlx::query_scalar("select exists(
            select from media_work_aliases a join unnest($2::text[], $3::text[]) as i(namespace,value)
            using(namespace) where a.media_ref=$1 and a.value <> i.value)")
            .bind(media_ref).bind(&names).bind(&values).fetch_one(&mut *tx).await?;
        if conflict {
            return Err(RegistryError::AliasConflict);
        }
        (
            MediaRoute {
                media_ref: media_ref.clone(),
                slug: slug.clone(),
            },
            stored_kind,
        )
    };
    sqlx::query(
        "insert into media_work_aliases(media_ref, namespace, value)
        select $1, * from unnest($2::text[], $3::text[]) on conflict do nothing",
    )
    .bind(&route.media_ref)
    .bind(names)
    .bind(values)
    .execute(&mut *tx)
    .await?;
    let rows = sqlx::query("select namespace,value from media_work_aliases where media_ref=$1")
        .bind(&route.media_ref)
        .fetch_all(&mut *tx)
        .await?;
    let result = identity(route, kind, &rows)?;
    tx.commit().await?;
    Ok(result)
}
