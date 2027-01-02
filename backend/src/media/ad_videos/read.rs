use super::*;
use axum::{body::Body, extract::Path, http::Method};
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio_util::io::ReaderStream;

// Like sendFile, combine adjacent ranges and send the full file for multipart ranges.
fn range(value: &str, len: u64) -> Result<Option<(u64, u64)>, ()> {
    let Some((unit, list)) = value.split_once('=') else {
        return Ok(None);
    };
    if !unit.trim().eq_ignore_ascii_case("bytes") {
        return Ok(None);
    }
    let mut ranges = Vec::new();
    for item in list.split(',') {
        let Some((a, b)) = item.split_once('-') else {
            return Ok(None);
        };
        let (a, b) = (a.trim(), b.trim());
        let (start, end) = if a.is_empty() {
            let Ok(n) = b.parse() else { return Ok(None) };
            let Some(start) = len.checked_sub(n) else {
                continue;
            };
            (start, len)
        } else {
            let Ok(start) = a.parse() else {
                return Ok(None);
            };
            let end = if b.is_empty() {
                len
            } else {
                let Ok(end) = b.parse::<u64>() else {
                    return Ok(None);
                };
                end.saturating_add(1).min(len)
            };
            (start, end)
        };
        if start < end {
            ranges.push((start, end))
        }
    }
    ranges.sort_unstable();
    let mut ranges = ranges.into_iter();
    let (start, mut end) = ranges.next().ok_or(())?;
    for (next, last) in ranges {
        if next > end {
            return Ok(None);
        }
        end = end.max(last);
    }
    Ok(Some((start, end)))
}

pub(super) async fn serve(
    Path((key, _)): Path<(String, String)>,
    method: Method,
    h: HeaderMap,
) -> Response {
    if key.len() != 64 || !key.bytes().all(|c| matches!(c, b'0'..=b'9' | b'a'..=b'f')) {
        return crate::not_found().await;
    }
    let open = tokio::task::spawn_blocking(move || {
        let dir = fs::File::open(root()?)?;
        crate::assets::regular(&dir, &format!("{key}.mp4"))
    })
    .await;
    let file = match open {
        Ok(Ok(file)) => file,
        Ok(Err(e))
            if matches!(
                e.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::InvalidInput
            ) =>
        {
            return crate::not_found().await;
        }
        _ => return internal_error(),
    };
    stream(tokio::fs::File::from_std(file), method, h)
        .await
        .unwrap_or_else(|_| internal_error())
}

async fn stream(mut file: tokio::fs::File, method: Method, h: HeaderMap) -> io::Result<Response> {
    let meta = file.metadata().await?;
    let len = meta.len();
    let modified = meta.modified()?;
    let date = httpdate::fmt_http_date(modified);
    let header = |name| h.get(name).and_then(|v| v.to_str().ok());
    let current = |v: &str| {
        httpdate::parse_http_date(v)
            .ok()
            .map(|t| modified.duration_since(t).unwrap_or_default().as_secs() == 0)
    };
    // Public disables ETag, so sendFile cannot satisfy If-Match.
    if header(IF_MATCH).is_some_and(|v| !v.is_empty())
        || header(IF_UNMODIFIED_SINCE).and_then(current) == Some(false)
    {
        return Ok(error(
            S::PRECONDITION_FAILED,
            "PRECONDITION_FAILED",
            "Не удалось открыть видеоролик.",
        ));
    }
    let mut res = Response::builder()
        .header(CACHE_CONTROL, "public, max-age=31536000, immutable")
        .header(LAST_MODIFIED, &date)
        .header(ACCEPT_RANGES, "bytes")
        .header(X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(CONTENT_SECURITY_POLICY, "default-src 'none'; sandbox");
    let fresh = header(IF_NONE_MATCH).map_or_else(
        || header(IF_MODIFIED_SINCE).and_then(current) == Some(true),
        |v| v == "*",
    );
    if fresh && !header(CACHE_CONTROL).is_some_and(|s| s.contains("no-cache")) {
        return Ok(res.status(S::NOT_MODIFIED).body(Body::empty()).unwrap());
    }
    let requested =
        header(RANGE).filter(|_| header(IF_RANGE).is_none_or(|v| current(v) == Some(true)));
    let (start, end) = match requested.map(|v| range(v, len)) {
        Some(Err(())) => {
            return Ok((
                [(CONTENT_RANGE, format!("bytes */{len}"))],
                error(
                    S::RANGE_NOT_SATISFIABLE,
                    "RANGE_NOT_SATISFIABLE",
                    "Не удалось открыть видеоролик.",
                ),
            )
                .into_response());
        }
        Some(Ok(Some((start, end)))) => {
            res = res
                .status(S::PARTIAL_CONTENT)
                .header(CONTENT_RANGE, format!("bytes {start}-{}/{len}", end - 1));
            (start, end)
        }
        _ => (0, len),
    };
    let body = if method == Method::HEAD {
        Body::empty()
    } else {
        if start > 0 {
            file.seek(io::SeekFrom::Start(start)).await?;
        }
        Body::from_stream(ReaderStream::new(file.take(end - start)))
    };
    Ok(res
        .header(CONTENT_TYPE, "video/mp4")
        .header(CONTENT_LENGTH, end - start)
        .body(body)
        .unwrap())
}
