//! One-shot publisher. Keep all catalog writes on the session holding the Nest lock.
mod assets;
mod manifest;
mod publish;
use super::*;
use futures_util::{StreamExt, stream};
use indexmap::IndexSet;
use manifest::Item;
use sqlx::{PgConnection, Row};
use std::{env, time::Duration};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

pub async fn sync_catalog() -> Result<Value> {
    let mut dry = false;
    let mut rebuild = false;
    for arg in env::args().skip(1) {
        match arg.as_str() {
            "--dry-run" => dry = true,
            "--rebuild" => rebuild = true,
            _ => return Err(format!("Unknown argument: {arg}").into()),
        }
    }
    if dry && rebuild {
        return Err("--dry-run and --rebuild cannot be used together".into());
    }
    let plan = manifest::load()?;
    let (pool, mut db) = locked().await?;
    let existing = sqlx::query_as::<_, (String, String)>(
        "select id::text, status::text from catalog_revisions
         where source=$1 and status in ('published','staging') order by created_at desc limit 1",
    )
    .bind(&plan.source)
    .fetch_optional(&mut db)
    .await?;
    let skip = !rebuild
        && existing
            .as_ref()
            .is_some_and(|(_, status)| status == "published");
    let mut report = json!({
        "source": plan.source, "skipped": skip, "dryRun": dry,
        "items": plan.items.len(), "collections": plan.collections.len(),
        "downloadedAssets": 0, "reusedAssets": 0,
        "changes": {"add": [], "update": [], "deactivate": []}
    });
    if skip {
        return Ok(report);
    }
    report["changes"] = publish::changes(&mut db, &plan.items).await?;
    if dry {
        return Ok(report);
    }
    let root = std::path::PathBuf::from(env::var("MEDIA_ASSETS_ROOT")?);
    let (mut config, transport) = configure(|k| env::var(k).unwrap_or_default().trim().into())?;
    config.fresh_details = true;
    let transport = Arc::new(transport);
    let engine = engine(config, transport.clone());
    let revision = if let Some((id, _)) = existing.filter(|(_, status)| status == "staging") {
        id
    } else {
        sqlx::query_scalar("insert into catalog_revisions(source) values ($1) returning id::text")
            .bind(&plan.source)
            .fetch_one(&mut db)
            .await?
    };
    let mut cards = vec![];
    let mut requests = IndexSet::new();
    progress("metadata", 0, plan.items.len());
    let mut pending = stream::iter(&plan.items)
        .map(|item| metadata(&pool, &engine, item))
        .buffered(3);
    while let Some(card) = pending.next().await {
        let (card, urls) = card?;
        for pair in urls {
            requests.insert(pair);
        }
        cards.push(card);
        progress("metadata", cards.len(), plan.items.len());
    }
    let files = assets::prepare(
        &mut db,
        &transport.network,
        &root,
        requests,
        rebuild.then_some(revision.as_str()),
    )
    .await?;
    report["downloadedAssets"] = json!(files.downloaded);
    report["reusedAssets"] = json!(files.ids.len() - files.downloaded);
    for card in &mut cards {
        for kind in ["poster", "backdrop"] {
            card[kind] = json!(files.ids[&(kind, card[kind].as_str().unwrap().to_owned())]);
        }
    }
    progress("database", 0, 1);
    publish::publish(&mut db, &revision, &cards, &plan.collections).await?;
    progress("database", 1, 1);
    Ok(report)
}

fn progress(phase: &str, n: usize, total: usize) {
    if n == total || n.is_multiple_of(10) {
        println!("[{phase}] {n}/{total}")
    }
}

async fn metadata(
    pool: &PgPool,
    engine: &Engine,
    item: &Item,
) -> Result<(Value, [assets::Key; 2])> {
    for delay in [1, 10, 30, 0] {
        let attempt: Result<_> = async {
            let response = engine
                .details(DetailsQuery {
                    ids: item.ids.clone(),
                    r#type: None,
                    language: Some("ru".into()),
                })
                .await
                .map_err(|_| "provider failure")?;
            let m = response
                .data
                .filter(|_| !response.stale)
                .ok_or("missing fresh metadata")?;
            if json!(m.item.r#type) != item.kind
                || http::trim(&m.item.title).is_empty()
                || m.item.title.encode_utf16().count() > 300
            {
                return Err("invalid metadata".into());
            }
            let host = if item.kind == "anime" {
                "shikimori.io"
            } else {
                "image.tmdb.org"
            };
            let artwork = |url: &Option<String>| -> Result<String> {
                let src = url.as_ref().ok_or("missing artwork")?;
                let u = Url::parse(src)?;
                if u.host_str() != Some(host) || !dto::allowed(&u) {
                    return Err("unexpected artwork URL".into());
                }
                Ok(src.clone())
            };
            let poster = artwork(&m.fields.poster)?;
            let backdrop = artwork(&m.fields.backdrop)?;
            let route = register_metadata(pool, &m, item.ids.clone()).await?;
            let mut card = App::card(&m, &route);
            card["mediaRef"] = json!(item.key);
            card["aliases"] = json!(item.aliases);
            card["poster"] = json!(poster);
            card["backdrop"] = json!(backdrop);
            Ok((card, [("poster", poster), ("backdrop", backdrop)]))
        }
        .await;
        match attempt {
            Ok(v) => return Ok(v),
            Err(e) => {
                let message = format!("Failed to resolve metadata for {}: {e}", item.key);
                if delay == 0 {
                    return Err(message.into());
                }
                eprintln!("{message}. Retry in {delay}s");
                tokio::time::sleep(Duration::from_secs(delay)).await;
            }
        }
    }
    unreachable!()
}

fn digest(bytes: impl AsRef<[u8]>) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

pub(crate) async fn locked() -> Result<(PgPool, PgConnection)> {
    let pool = crate::database::connect(&env::var("DATABASE_URL")?).await?;
    let mut db = pool.acquire().await?.detach();
    if !sqlx::query_scalar::<_, bool>("select pg_try_advisory_lock(72152,1)")
        .fetch_one(&mut db)
        .await?
    {
        return Err("Another catalog command is running".into());
    }
    Ok((pool, db))
}
