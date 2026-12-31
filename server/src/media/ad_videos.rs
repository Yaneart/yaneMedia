use super::*;
use crate::auth::{self, Session, limits::Limits};
use axum::{
    Extension, Router,
    extract::{ConnectInfo, DefaultBodyLimit, FromRequest, Multipart, Request, State},
    http::StatusCode as S,
    response::{IntoResponse, Response},
    routing::{get, post},
};
use catalog::http::{error, internal_error, response};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, Write},
    net::SocketAddr,
    path::PathBuf,
};

mod read;
mod settings;
mod statistics;

const MAX: usize = 50 * 1024 * 1024;

pub(super) fn router(origin: HeaderValue) -> Router<Arc<App>> {
    Router::new()
        .route("/api/v1/playback/ads/videos/{key}/{name}", get(read::serve))
        .route("/api/v1/admin/playback-ads/videos", post(upload))
        .layer(DefaultBodyLimit::max(MAX + 64 * 1024))
        .route("/api/v1/playback/ads", get(settings::active))
        .route(
            "/api/v1/admin/playback-ads",
            get(settings::read).put(settings::save),
        )
        .route("/api/v1/playback/ads/events", post(statistics::record))
        .route(
            "/api/v1/admin/playback-ads/statistics",
            get(statistics::read),
        )
        .route(
            "/api/v1/admin/playback-ads/statistics/{clip}/{placement}",
            axum::routing::delete(statistics::reset),
        )
        .layer(Extension(Arc::new(Limits::new())))
        .layer(Extension(origin))
}

fn root() -> io::Result<PathBuf> {
    std::env::var_os("PLAYBACK_AD_VIDEOS_ROOT")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .ok_or(io::ErrorKind::NotFound.into())
}

async fn upload(
    State(app): State<Arc<App>>,
    Extension(origin): Extension<HeaderValue>,
    Extension(limits): Extension<Arc<Limits>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    req: Request,
) -> Result<Response, auth::Denied> {
    Session::required(&app.pool, req.headers())
        .await?
        .require_admin()?;
    auth::csrf(req.method(), req.headers(), &origin)?;
    let headers = match limits.check(peer.ip(), req.headers(), "ad_video", 12) {
        Ok(h) => h,
        Err(seconds) => return Ok(rate_limited(seconds)),
    };
    let result = match parse(req).await {
        Ok((name, bytes)) => tokio::task::spawn_blocking(move || save(&name, &bytes))
            .await
            .ok()
            .and_then(Result::ok)
            .unwrap_or_else(internal_error),
        Err(e) => e,
    };
    Ok((headers, result).into_response())
}

fn unsupported() -> Response {
    error(
        S::UNSUPPORTED_MEDIA_TYPE,
        "UNSUPPORTED_MEDIA_TYPE",
        "Выберите видео в формате MP4.",
    )
}
fn invalid(message: &str) -> Response {
    error(S::BAD_REQUEST, "VALIDATION_FAILED", message)
}
fn large() -> Response {
    error(S::PAYLOAD_TOO_LARGE, "PAYLOAD_TOO_LARGE", "File too large")
}
fn malformed(e: axum::extract::multipart::MultipartError) -> Response {
    if e.status() == S::PAYLOAD_TOO_LARGE {
        large()
    } else {
        invalid("Unexpected end of form")
    }
}

async fn parse(req: Request) -> Result<(String, axum::body::Bytes), Response> {
    let mut form = Multipart::from_request(req, &())
        .await
        .map_err(|_| unsupported())?;
    let mut name = None;
    let mut video = None;
    let mut text = false;
    while let Some(field) = form.next_field().await.map_err(malformed)? {
        let key = field.name().unwrap_or_default().to_owned();
        if let Some(filename) = field.file_name() {
            if video.is_some() {
                return Err(invalid("Too many files"));
            }
            if filename.is_empty() {
                continue;
            }
            if key != "video" {
                return Err(invalid(&format!("Unexpected field - {key}")));
            }
            let data = field.bytes().await.map_err(malformed)?;
            if data.len() > MAX {
                return Err(large());
            }
            video = Some(data);
        } else {
            if text {
                return Err(invalid("Too many fields"));
            }
            text = true;
            let data = field.bytes().await.map_err(malformed)?;
            if data.len() >= 2048 {
                return Err(invalid(&format!("Field value too long - {key}")));
            }
            if key == "name" {
                name = Some(String::from_utf8_lossy(&data).into_owned());
            }
        }
    }
    Ok((
        name.ok_or_else(unsupported)?,
        video.ok_or_else(unsupported)?,
    ))
}

fn mp4(bytes: &[u8]) -> bool {
    let mut movie = false;
    let mut media = false;
    let mut rest = bytes;
    while rest.len() >= 8 {
        let size = u32::from_be_bytes(rest[..4].try_into().unwrap()) as usize;
        let kind = &rest[4..8];
        let (header, size) = if rest.len() == bytes.len() {
            if kind != b"ftyp" || size < 16 {
                return false;
            }
            (8, size)
        } else if size == 1 {
            let Some(ext) = rest.get(8..16) else {
                return false;
            };
            (16, u64::from_be_bytes(ext.try_into().unwrap()) as usize)
        } else {
            (8, if size == 0 { rest.len() } else { size })
        };
        if size < header || size > rest.len() {
            return false;
        }
        movie |= size > header && kind == b"moov";
        media |= size > header && kind == b"mdat";
        rest = &rest[size..];
    }
    rest.is_empty() && movie && media
}

fn save(name: &str, bytes: &[u8]) -> io::Result<Response> {
    let Some((stem, ext)) = name.rsplit_once('.') else {
        return Ok(unsupported());
    };
    if !ext.eq_ignore_ascii_case("mp4") || !mp4(bytes) {
        return Ok(unsupported());
    }
    let stem = stem.replace(|c: char| c.is_control() || matches!(c, '/' | '\\'), "_");
    let stem: String = http::trim(&stem).chars().take(120).collect();
    let name = http::component(if stem.is_empty() { "video" } else { &stem });
    let key = digest(bytes);
    let root = root()?;
    fs::create_dir_all(&root)?;
    let path = root.join(format!("{key}.mp4"));
    if !fs::symlink_metadata(&path).is_ok_and(|m| m.is_file()) {
        let tmp = root.join(format!(
            ".{:016x}.tmp",
            getrandom::u64().map_err(|_| io::ErrorKind::Other)?
        ));
        let mut file = fs::File::create_new(&tmp)?;
        if let Err(e) = file.write_all(bytes).and_then(|_| fs::rename(&tmp, &path)) {
            let _ = fs::remove_file(tmp);
            return Err(e);
        }
    }
    Ok(response(
        S::CREATED,
        json!({"data":{"videoUrl":format!("/playback/ads/videos/{key}/{name}.mp4")}}),
    ))
}

fn digest(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn rate_limited(seconds: u64) -> Response {
    (
        [(RETRY_AFTER, seconds.to_string())],
        error(
            S::TOO_MANY_REQUESTS,
            "RATE_LIMITED",
            "ThrottlerException: Too Many Requests",
        ),
    )
        .into_response()
}

fn strict_fields(body: &Value, fields: &[&str]) -> Result<(), Problem> {
    if !body
        .as_object()
        .is_some_and(|o| !o.is_empty() && o.keys().all(|k| fields.contains(&k.as_str())))
    {
        return Err(Problem::Bad(
            "Укажите только разрешённые поля для изменения",
        ));
    }
    Ok(())
}
