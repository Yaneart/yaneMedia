use super::{READ, asset, variants};
use rustix::fs::{AtFlags, Dir, FileType, Mode, OFlags, open, openat, statat, unlinkat};
use serde::Serialize;
use serde_json::{Value, json};
use sqlx::Connection;
use std::{collections::HashSet, env, fs::File, io};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Candidate {
    kind: String,
    object_key: String,
    origin: &'static str,
    created_at: String,
}

fn remove(dir: &File, key: &str) -> io::Result<bool> {
    match unlinkat(dir, key, AtFlags::empty()) {
        Ok(()) => Ok(true),
        Err(rustix::io::Errno::NOENT) => Ok(false),
        Err(e) => Err(e.into()),
    }
}

fn delete(dir: &File, c: &Candidate) -> io::Result<bool> {
    let key = &c.object_key;
    // Serialize with Axum variant generation. Leave the original for retries on error.
    let source = match super::regular(dir, key) {
        Ok(file) => {
            file.lock()?;
            Some(file)
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => None,
        Err(e) => return Err(e),
    };
    let suffix = if c.kind == "poster" {
        "telegram-v1.jpg"
    } else {
        "card-v1.webp"
    };
    remove(dir, &format!("{key}.{suffix}"))?;
    for (kind, profile, widths) in variants::WIDTHS {
        if kind == c.kind {
            for w in widths {
                remove(dir, &format!("{key}.{profile}-{w}.webp"))?;
            }
        }
    }
    if source.is_none() {
        return Ok(false);
    }
    remove(dir, key)
}

pub async fn cleanup_catalog() -> Result<Value> {
    let mut apply = false;
    for arg in env::args().skip(1) {
        if arg != "--delete" {
            return Err(format!("Unknown argument: {arg}").into());
        }
        apply = true;
    }
    let days = env::var("MEDIA_ASSET_CLEANUP_GRACE_DAYS")
        .unwrap_or_else(|_| "30".into())
        .parse::<i64>()?;
    if !(1..=3650).contains(&days) {
        return Err("Invalid cleanup grace period".into());
    }
    let (_pool, mut db) = crate::media::sync::locked().await?;
    if apply
        && sqlx::query_scalar::<_, bool>(
            "select exists(select from catalog_revisions where status='staging')",
        )
        .fetch_one(&mut db)
        .await?
    {
        return Err("Cannot delete assets while a staging revision exists".into());
    }
    let cutoff = OffsetDateTime::now_utc() - time::Duration::days(days);
    let root = open(
        env::var("MEDIA_ASSETS_ROOT")?,
        READ | OFlags::DIRECTORY,
        Mode::empty(),
    )?;
    let mut known = HashSet::new();
    let mut candidates = Vec::new();
    let rows = sqlx::query_as::<_, (String, String, String, bool)>(
        "select kind::text, object_key, to_char(created_at at time zone 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'),
         created_at <= $1::text::timestamptz and not exists (
          select from media_catalog_items where poster_asset_id=a.id or backdrop_asset_id=a.id)
         from media_assets a",
    )
    .bind(cutoff.format(&Rfc3339)?)
    .fetch_all(&mut db)
    .await?;
    for (kind, object_key, created_at, eligible) in rows {
        if asset(&kind, &object_key).is_none() {
            return Err("Invalid stored asset key".into());
        }
        known.insert(object_key.clone());
        if eligible {
            candidates.push(Candidate {
                kind,
                object_key,
                origin: "database",
                created_at,
            });
        }
    }
    let mut dirs = std::collections::HashMap::new();
    for kind in ["poster", "backdrop"] {
        let dir = File::from(openat(
            &root,
            format!("{kind}s"),
            READ | OFlags::DIRECTORY,
            Mode::empty(),
        )?);
        for entry in Dir::read_from(&dir)? {
            let entry = entry?;
            let Ok(key) = entry.file_name().to_str() else {
                continue;
            };
            if asset(kind, key).is_none() || known.contains(key) {
                continue;
            }
            let stat = statat(&dir, key, AtFlags::SYMLINK_NOFOLLOW)?;
            if FileType::from_raw_mode(stat.st_mode) != FileType::RegularFile {
                continue;
            }
            let modified = OffsetDateTime::from_unix_timestamp(stat.st_mtime as i64)?
                .replace_nanosecond(stat.st_mtime_nsec as u32)?;
            if modified <= cutoff {
                let mut created_at = modified.format(&Rfc3339)?;
                created_at.truncate(19);
                created_at.push_str(&format!(".{:03}Z", modified.millisecond()));
                candidates.push(Candidate {
                    kind: kind.into(),
                    object_key: key.into(),
                    origin: "filesystem",
                    created_at,
                });
            }
        }
        dirs.insert(kind, dir);
    }
    candidates.sort_by(|a, b| (&a.kind, &a.object_key).cmp(&(&b.kind, &b.object_key)));
    let mut deleted = 0;
    let mut skipped = 0;
    if apply {
        for c in &candidates {
            // Keep the database candidate discoverable if unlink fails, even
            // when only variants remain. Earlier candidates can commit independently.
            let mut tx = db.begin().await?;
            let database = c.origin == "database";
            let allowed = if database {
                sqlx::query(
                    "delete from media_assets a where object_key=$1 and kind::text=$2
                   and created_at <= $3::text::timestamptz and not exists (
                    select from media_catalog_items where poster_asset_id=a.id or backdrop_asset_id=a.id)",
                )
                .bind(&c.object_key)
                .bind(&c.kind)
                .bind(cutoff.format(&Rfc3339)?)
                .execute(&mut *tx)
                .await?
                .rows_affected() == 1
            } else {
                sqlx::query_scalar(
                    "select not exists(select from media_assets where object_key=$1)",
                )
                .bind(&c.object_key)
                .fetch_one(&mut *tx)
                .await?
            };
            if allowed && (delete(&dirs[c.kind.as_str()], c)? || database) {
                deleted += 1
            } else {
                skipped += 1
            }
            tx.commit().await?;
        }
    }
    Ok(
        json!({"dryRun":!apply,"gracePeriodDays":days,"candidates":candidates,"deleted":deleted,"skipped":skipped}),
    )
}
