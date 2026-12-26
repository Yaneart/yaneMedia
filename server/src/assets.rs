use crate::not_found;
use axum::{
    body::Body,
    extract::{Path, State, rejection::PathRejection},
    http::{HeaderMap, Method, StatusCode, header::*},
    response::Response,
};
use rustix::fs::{Mode, OFlags, openat};
use std::{fs::File, sync::Arc};
use tokio_util::io::ReaderStream;

pub async fn original(
    State(root): State<Arc<File>>,
    method: Method,
    headers: HeaderMap,
    path: Result<Path<(String, String)>, PathRejection>,
) -> Response {
    let Ok(Path((kind, key))) = path else {
        return not_found().await;
    };
    let Some((dir, mime, etag)) = asset(&kind, &key) else {
        return not_found().await;
    };

    // Both names are single components. Pin each directory before opening its child.
    let opened = tokio::task::spawn_blocking(move || {
        let flags = OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NOFOLLOW;
        let dir = openat(root.as_ref(), dir, flags | OFlags::DIRECTORY, Mode::empty()).ok()?;
        let file = File::from(openat(dir, key, flags | OFlags::NONBLOCK, Mode::empty()).ok()?);
        let meta = file.metadata().ok()?;
        meta.is_file().then_some((file, meta.len()))
    })
    .await;
    let Ok(Some((file, length))) = opened else {
        return not_found().await;
    };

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
