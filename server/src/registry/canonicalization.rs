use super::RegistryError;
use indexmap::{IndexMap, IndexSet};
use sqlx::{PgPool, Postgres, Transaction};

#[derive(serde::Deserialize)]
#[cfg_attr(test, derive(serde::Serialize))]
#[serde(rename_all = "camelCase")]
pub struct MediaRefMapping {
    pub source_media_ref: String,
    pub canonical_media_ref: String,
}

// Read in a separate statement after acquiring the transaction lock.
pub(crate) async fn resolve_write_refs(
    tx: &mut Transaction<'_, Postgres>,
    refs: &[&str],
) -> Result<Vec<String>, RegistryError> {
    let resolved = sqlx::query_as::<_, (String, bool)>(
        "with recursive paths(pos, ref) as (
            select ord, val from unnest($1::text[]) with ordinality as input(val,ord)
            union all
            select p.pos, w.redirect_media_ref::text from paths p
            join media_works w on w.media_ref=p.ref where w.redirect_media_ref <> ''
        ) cycle ref, pos set cyclic using path
        select p.ref, p.cyclic from paths p left join media_works w on w.media_ref=p.ref
        where p.cyclic or coalesce(w.redirect_media_ref,'')='' order by p.pos",
    )
    .bind(refs)
    .fetch_all(&mut **tx)
    .await?;
    resolved
        .into_iter()
        .map(|(target, cyclic)| {
            if cyclic {
                Err(RegistryError::Cycle)
            } else {
                Ok(target)
            }
        })
        .collect()
}

pub async fn canonicalize_user_media(
    pool: &PgPool,
    mappings: Vec<MediaRefMapping>,
    user_id: &str,
) -> Result<Vec<MediaRefMapping>, RegistryError> {
    if user_id.trim().is_empty() {
        return Err(RegistryError::MissingOwner);
    }
    canonicalize(pool, mappings, Some(user_id)).await
}

pub async fn canonicalize_all_users_media(
    pool: &PgPool,
    mappings: Vec<MediaRefMapping>,
) -> Result<Vec<MediaRefMapping>, RegistryError> {
    canonicalize(pool, mappings, None).await
}

async fn canonicalize(
    pool: &PgPool,
    mut mappings: Vec<MediaRefMapping>,
    owner: Option<&str>,
) -> Result<Vec<MediaRefMapping>, RegistryError> {
    if mappings
        .iter()
        .all(|m| m.source_media_ref == m.canonical_media_ref)
    {
        return Ok(mappings);
    }
    let mut tx = pool.begin().await?;
    migrate(&mut tx, &mut mappings, owner).await?;
    tx.commit().await?;
    Ok(mappings)
}

// Choose the lock before touching rows. A personal move and the following
// write must both roll back if either fails. Never upgrade a shared lock.
pub(crate) async fn begin_user_write(
    pool: &PgPool,
    user_id: &str,
    mut mappings: Vec<MediaRefMapping>,
) -> Result<Transaction<'static, Postgres>, RegistryError> {
    if user_id.trim().is_empty() {
        return Err(RegistryError::MissingOwner);
    }
    if mappings
        .iter()
        .all(|m| m.source_media_ref == m.canonical_media_ref)
    {
        return begin_media_write(pool).await;
    }
    let mut tx = pool.begin().await?;
    migrate(&mut tx, &mut mappings, Some(user_id)).await?;
    Ok(tx)
}

pub(crate) async fn begin_media_write(
    pool: &PgPool,
) -> Result<Transaction<'static, Postgres>, RegistryError> {
    let mut tx = pool.begin().await?;
    sqlx::query("select pg_advisory_xact_lock_shared(725134, 7)")
        .execute(&mut *tx)
        .await?;
    Ok(tx)
}

async fn migrate(
    tx: &mut Transaction<'_, Postgres>,
    mappings: &mut [MediaRefMapping],
    owner: Option<&str>,
) -> Result<(), RegistryError> {
    sqlx::query("select pg_advisory_xact_lock(725134, 7)")
        .execute(&mut **tx)
        .await?;
    // Follow only destinations after the lock. An unknown ref stays unchanged.
    let refs: Vec<_> = mappings
        .iter()
        .map(|m| m.canonical_media_ref.as_str())
        .collect();
    let resolved = resolve_write_refs(tx, &refs).await?;
    let mut groups = IndexMap::<&str, IndexSet<&str>>::new();
    for (mapping, target) in mappings.iter_mut().zip(resolved) {
        mapping.canonical_media_ref = target;
        if mapping.source_media_ref != mapping.canonical_media_ref {
            groups
                .entry(&mapping.canonical_media_ref)
                .or_default()
                .insert(&mapping.source_media_ref);
        }
    }
    if !groups.is_empty()
        && let Some(id) = owner
    {
        sqlx::query("select 1 from users where id=$1::text::uuid for update")
            .bind(id)
            .execute(&mut **tx)
            .await?;
    }
    for (target, sources) in groups {
        move_library(tx, target, &sources.into_iter().collect::<Vec<_>>(), owner).await?;
    }
    Ok(())
}

pub(super) async fn move_library(
    tx: &mut Transaction<'_, Postgres>,
    target: &str,
    sources: &[&str],
    owner: Option<&str>,
) -> sqlx::Result<()> {
    // Compare timestamps in PostgreSQL, retaining the target on ties.
    for statement in [
        include_str!("history.sql"),
        "with moved as (
            delete from favorites where media_ref=any($2) and ($3::text is null or user_id=$3::text::uuid) returning *
        )
        insert into favorites(user_id,media_ref,added_at)
        select user_id,$1,max(added_at) from moved group by user_id
        on conflict (user_id,media_ref) do update set added_at=excluded.added_at
        where excluded.added_at > favorites.added_at",
        "with moved as (
            delete from continue_watching_items where media_ref=any($2)
            and ($3::text is null or user_id=$3::text::uuid) returning *
        )
        insert into continue_watching_items(user_id,media_ref,source_ref,season_number,
            episode_number,absolute_episode_number,position_seconds,duration_seconds,updated_at)
        select distinct on (user_id) user_id,$1,source_ref,season_number,episode_number,
            absolute_episode_number,position_seconds,duration_seconds,updated_at
        from moved order by user_id,updated_at desc,media_ref
        on conflict (user_id,media_ref) do update set
            source_ref=excluded.source_ref,season_number=excluded.season_number,
            episode_number=excluded.episode_number,absolute_episode_number=excluded.absolute_episode_number,
            position_seconds=excluded.position_seconds,duration_seconds=excluded.duration_seconds,
            updated_at=excluded.updated_at
        where excluded.updated_at > continue_watching_items.updated_at",
        "with moved as (
            delete from ratings where media_ref=any($2) and ($3::text is null or user_id=$3::text::uuid) returning *
        )
        insert into ratings(user_id,media_ref,value,created_at,updated_at)
        select distinct on (user_id) user_id,$1,value,created_at,updated_at
        from moved order by user_id,updated_at desc,media_ref
        on conflict (user_id,media_ref) do update set
            value=excluded.value,created_at=excluded.created_at,updated_at=excluded.updated_at
        where excluded.updated_at > ratings.updated_at",
        "with ranked as (
            select id,row_number() over (partition by user_id,event_key
                order by media_ref<>$1,created_at,id) as position
            from release_notifications where (media_ref=$1 or media_ref=any($2))
            and ($3::text is null or user_id=$3::text::uuid)
        )
        delete from release_notifications where id in (select id from ranked where position>1)",
        "update release_notifications set media_ref=$1 where media_ref=any($2)
            and ($3::text is null or user_id=$3::text::uuid)",
        "with ranked as (
            select review_id,row_number() over (partition by user_id
                order by updated_at desc,review_id desc) as position
            from reviews where (media_ref=$1 or media_ref=any($2))
            and ($3::text is null or user_id=$3::text::uuid)
            and user_id is not null and deleted_at is null
        )
        update reviews set deleted_at=clock_timestamp()
        where review_id in (select review_id from ranked where position>1)",
        "update reviews set media_ref=$1 where media_ref=any($2)
            and ($3::text is null or user_id=$3::text::uuid)",
    ] {
        sqlx::query(statement).bind(target).bind(sources).bind(owner).execute(&mut **tx).await?;
    }
    Ok(())
}
