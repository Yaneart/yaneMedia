use super::*;
use rustix::fs::{AtFlags, Mode, OFlags, mkdirat, openat, renameat, unlinkat};
use std::{
    collections::HashMap,
    fs::File,
    io::{Read, Write},
    path::Path,
};

pub(super) type Key = (&'static str, String);
pub(super) struct Files {
    pub ids: HashMap<Key, String>,
    pub downloaded: usize,
}
fn limits(kind: &str) -> (i32, i32) {
    if kind == "poster" {
        (640, 960)
    } else {
        (3840, 2160)
    }
}
fn quality(kind: &str, w: i32, h: i32) -> bool {
    let (width, height) = limits(kind);
    w > 0
        && h > 0
        && w <= width
        && h <= height
        && (kind == "poster" || (w >= 1280 && w * 3 >= h * 4))
}
fn directory(root: &File, kind: &str) -> Result<File> {
    let dir = format!("{kind}s");
    match mkdirat(root, &dir, Mode::from_raw_mode(0o755)) {
        Ok(()) | Err(rustix::io::Errno::EXIST) => {}
        Err(e) => return Err(e.into()),
    }
    Ok(openat(
        root,
        &dir,
        OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::RDONLY | OFlags::CLOEXEC,
        Mode::empty(),
    )?
    .into())
}
fn intact(dir: &File, checksum: &str, bytes: i64) -> bool {
    if checksum.len() != 64 || !checksum.bytes().all(|b| b.is_ascii_hexdigit()) {
        return false;
    }
    let Ok(fd) = openat(
        dir,
        format!("{checksum}.webp"),
        OFlags::RDONLY | OFlags::NONBLOCK | OFlags::NOFOLLOW | OFlags::CLOEXEC,
        Mode::empty(),
    ) else {
        return false;
    };
    let file = File::from(fd);
    if !file
        .metadata()
        .is_ok_and(|m| m.is_file() && m.len() == bytes as u64)
    {
        return false;
    }
    let mut data = Vec::new();
    bytes <= 64 * 1024 * 1024
        && file.take(bytes as u64).read_to_end(&mut data).is_ok()
        && digest(data) == checksum
}
struct Stored {
    checksum: String,
    width: i32,
    height: i32,
    size: i64,
}
fn store(dir: &File, kind: &str, data: Vec<u8>, mime: String) -> Result<Stored> {
    let actual = match &data[..] {
        [0xff, 0xd8, 0xff, ..] => "image/jpeg",
        _ if data.starts_with(b"\x89PNG\r\n\x1a\n") => "image/png",
        _ if data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WEBP") => "image/webp",
        _ => return Err("unsupported image".into()),
    };
    if !mime.is_empty() && actual != mime {
        return Err("image MIME mismatch".into());
    }
    let (w, h) = limits(kind);
    let (data, width, height) = crate::assets::normalize(&data, w, h)?;
    if !quality(kind, width, height) {
        return Err("image below catalog requirements".into());
    }
    let checksum = digest(&data);
    let size = data.len() as i64;
    if !intact(dir, &checksum, size) {
        let tmp = format!(
            ".{checksum}.{:016x}.tmp",
            getrandom::u64().map_err(|_| "randomness unavailable")?
        );
        let mut file = File::from(openat(
            dir,
            &tmp,
            OFlags::CREATE | OFlags::EXCL | OFlags::WRONLY | OFlags::CLOEXEC,
            Mode::from_raw_mode(0o644),
        )?);
        if let Err(e) = file
            .write_all(&data)
            .and_then(|_| file.sync_all())
            .and_then(|_| Ok(renameat(dir, &tmp, dir, format!("{checksum}.webp"))?))
        {
            let _ = unlinkat(dir, &tmp, AtFlags::empty());
            return Err(e.into());
        }
    }
    Ok(Stored {
        checksum,
        width,
        height,
        size,
    })
}
async fn download(net: &Network, root: &File, key: &Key) -> Result<Stored> {
    let (kind, url) = key;
    for delay in [1, 3, 10, 30, 0] {
        match tokio::time::timeout(Duration::from_secs(60), net.catalog_asset(Url::parse(url)?))
            .await
            .unwrap_or(Err(("timeout", Some(Duration::ZERO))))
        {
            Ok((data, mime)) => {
                let dir = directory(root, kind)?;
                let kind = *kind;
                return tokio::task::spawn_blocking(move || store(&dir, kind, data, mime)).await?;
            }
            Err((error, wait)) => {
                if delay == 0 || wait.is_none() {
                    return Err(error.into());
                }
                let pause = Duration::from_secs(delay).max(wait.unwrap());
                eprintln!("Failed to download {kind}: {error}. Retry in {pause:?}");
                tokio::time::sleep(pause).await
            }
        }
    }
    unreachable!()
}

pub(super) async fn prepare(
    db: &mut PgConnection,
    net: &Network,
    path: &Path,
    keys: IndexSet<Key>,
    since: Option<&str>,
) -> Result<Files> {
    std::fs::create_dir_all(path)?;
    let root = File::open(path)?;
    let total = keys.len();
    progress("artwork", 0, total);
    let mut ids = HashMap::new();
    let rows = sqlx::query(
        "select id::text,kind::text,source_url,checksum,width,height,byte_size from media_assets
        where source_url=any($1) and mime_type='image/webp' and object_key=checksum||'.webp'
        and ($2::text is null or updated_at >= (select created_at from catalog_revisions where id=$2::text::uuid))
        order by updated_at desc",
    ).bind(keys.iter().map(|(_,s)|s.as_str()).collect::<Vec<_>>()).bind(since).fetch_all(&mut *db).await?;
    for row in rows {
        let kind = match row.get::<&str, _>("kind") {
            "poster" => "poster",
            "backdrop" => "backdrop",
            _ => continue,
        };
        let key = (kind, row.get("source_url"));
        if keys.contains(&key)
            && !ids.contains_key(&key)
            && quality(kind, row.get("width"), row.get("height"))
            && intact(
                &directory(&root, kind)?,
                row.get("checksum"),
                row.get("byte_size"),
            )
        {
            ids.insert(key, row.get("id"));
        }
    }
    let reused = ids.len();
    let missing: Vec<_> = keys.into_iter().filter(|k| !ids.contains_key(k)).collect();
    let root = &root;
    let mut pending = stream::iter(&missing)
        .map(|k| async move { (k, download(net, root, k).await) })
        .buffer_unordered(2);
    let mut failures = vec![];
    let mut consecutive = 0;
    while let Some((key, result)) = pending.next().await {
        let asset = match result {
            Ok(a) => a,
            Err(e) => {
                failures.push(format!("Failed to prepare {}: {e}", key.0));
                consecutive += 1;
                if consecutive >= 3 {
                    break;
                }
                continue;
            }
        };
        consecutive = 0;
        let id = sqlx::query_scalar(
            "insert into media_assets(kind,object_key,mime_type,width,height,byte_size,checksum,source_url)
            values ($1::text::media_asset_kind,$2,'image/webp',$3,$4,$5,$6,$7)
            on conflict(checksum) do update set object_key=excluded.object_key,mime_type=excluded.mime_type,
            width=excluded.width,height=excluded.height,byte_size=excluded.byte_size,source_url=excluded.source_url,updated_at=clock_timestamp()
            where media_assets.kind=excluded.kind returning id::text",
        )
            .bind(key.0).bind(format!("{}.webp",asset.checksum)).bind(asset.width).bind(asset.height).bind(asset.size).bind(asset.checksum).bind(&key.1)
            .fetch_one(&mut *db).await?;
        ids.insert(key.clone(), id);
        progress("artwork", ids.len(), total);
    }
    if !failures.is_empty() {
        return Err(failures.join("\n").into());
    }
    if reused == total {
        progress("artwork", total, total);
    }
    Ok(Files {
        downloaded: ids.len() - reused,
        ids,
    })
}
