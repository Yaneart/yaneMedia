pub mod avatar_cleanup;
pub mod cleanup;
mod variants;
use crate::not_found;
use axum::{
    body::Body,
    extract::{Path, State, rejection::PathRejection},
    http::{HeaderMap, Method, StatusCode, header::*},
    response::{IntoResponse, Response},
};
use rustix::fs::{Mode, OFlags, openat};
use std::{fs::File, io, sync::Arc};
use tokio_util::io::ReaderStream;
pub(crate) use variants::vips::{avatar, external, normalize, pixels};

#[derive(serde::Deserialize)]
pub struct AssetPath {
    kind: String,
    key: String,
    profile: Option<String>,
    width: Option<String>,
}

const READ: OFlags = OFlags::RDONLY
    .union(OFlags::CLOEXEC)
    .union(OFlags::NOFOLLOW);

pub(crate) fn regular(dir: &File, name: &str) -> io::Result<File> {
    let file = File::from(openat(dir, name, READ | OFlags::NONBLOCK, Mode::empty())?);
    if !file.metadata()?.is_file() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    Ok(file)
}

pub async fn serve(
    State(root): State<Arc<File>>,
    method: Method,
    headers: HeaderMap,
    path: Result<Path<AssetPath>, PathRejection>,
) -> Response {
    let Ok(Path(AssetPath {
        kind,
        key,
        profile,
        width,
    })) = path
    else {
        return not_found().await;
    };
    let Some((dir, mut mime, mut etag)) = asset(&kind, &key) else {
        return not_found().await;
    };
    let variant = if let Some(profile) = profile {
        let Some(v) = variants::resolve(&kind, &profile, width.as_deref()) else {
            return not_found().await;
        };
        mime = if v.jpeg() { "image/jpeg" } else { "image/webp" };
        etag = format!("\"{key}-{}\"", v.suffix);
        Some(v)
    } else {
        None
    };

    let opened = tokio::task::spawn_blocking(move || {
        let dir =
            File::from(openat(root.as_ref(), dir, READ | OFlags::DIRECTORY, Mode::empty()).ok()?);
        let file = regular(&dir, &key).ok()?;
        Some((dir, file, key))
    })
    .await;
    let Ok(Some((dir, source, key))) = opened else {
        return not_found().await;
    };
    let file = if let Some(v) = variant {
        match v.open(dir, source, key).await {
            Ok(file) => file,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return not_found().await,
            Err(e) => {
                eprintln!("Asset variant failed: {e}");
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    [(CONTENT_TYPE, crate::JSON)],
                    r#"{"error":{"code":"INTERNAL_ERROR","message":"Internal server error"}}"#,
                )
                    .into_response();
            }
        }
    } else {
        source
    };
    let Ok(meta) = file.metadata() else {
        return not_found().await;
    };
    let length = meta.len();

    let cached = headers
        .get_all(IF_NONE_MATCH)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(','))
        .any(|tag| tag.trim() == etag);
    let status = if cached {
        StatusCode::NOT_MODIFIED
    } else {
        StatusCode::OK
    };
    let body = if cached {
        // An empty stream preserves the representation length on 304 in Hyper.
        Body::from_stream(ReaderStream::new(tokio::io::empty()))
    } else if method == Method::HEAD {
        Body::empty()
    } else {
        Body::from_stream(ReaderStream::new(tokio::fs::File::from_std(file)))
    };
    Response::builder()
        .status(status)
        .header(CONTENT_TYPE, mime)
        .header(CONTENT_LENGTH, length)
        .header(CACHE_CONTROL, "public, max-age=31536000, immutable")
        .header(ETAG, etag)
        .header(X_CONTENT_TYPE_OPTIONS, "nosniff")
        .body(body)
        .unwrap()
}

fn asset(kind: &str, key: &str) -> Option<(&'static str, &'static str, String)> {
    let dir = match kind {
        "poster" => "posters",
        "backdrop" => "backdrops",
        _ => return None,
    };
    let (hash, ext) = key.split_once('.')?;
    if hash.len() != 64 || !hash.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
        return None;
    }
    let mime = match ext {
        "jpg" => "image/jpeg",
        "png" => "image/png",
        "webp" => "image/webp",
        _ => return None,
    };
    Some((dir, mime, format!("\"{hash}\"")))
}

pub(crate) fn avatar_id(key: &str) -> Option<&str> {
    let id = key.strip_prefix("avatar_")?.strip_suffix(".webp")?;
    (id.len() == 36
        && id.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_digit() || matches!(b, b'a'..=b'f')
            }
        }))
    .then_some(id)
}
