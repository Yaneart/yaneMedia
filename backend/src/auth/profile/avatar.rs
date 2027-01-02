use super::*;
use axum::extract::{FromRequest, Multipart, Path};
use std::{env, path::PathBuf, time::Duration};
use tokio::{fs, io::AsyncWriteExt, sync::Semaphore, time::timeout};

pub(super) const MAX_BYTES: usize = 5 * 1024 * 1024;
static DECODERS: Semaphore = Semaphore::const_new(2);

pub(super) async fn frame(
    conn: &mut PgConnection,
    id: &str,
    value: &Value,
) -> Result<Response, sqlx::Error> {
    if !value.is_null() && !matches!(value.as_str(), Some("gold" | "aurora" | "ruby" | "neon")) {
        return Ok(bad_input());
    }
    let result = sqlx::query(
        "UPDATE users SET avatar_frame=$2::sponsor_frame,updated_at=now()
        WHERE id=$1::uuid AND sponsor_since IS NOT NULL
        AND (sponsor_until IS NULL OR sponsor_until>statement_timestamp())",
    )
    .bind(id)
    .bind(value.as_str())
    .execute(&mut *conn)
    .await?;
    if result.rows_affected() == 0 {
        return Ok(error(
            StatusCode::FORBIDDEN,
            "SPONSOR_REQUIRED",
            "Рамки аватара доступны при активном статусе «Спонсор».",
        ));
    }
    profile(conn, id).await
}

fn unsupported() -> Response {
    error(
        StatusCode::UNSUPPORTED_MEDIA_TYPE,
        "AVATAR_TYPE_UNSUPPORTED",
        "Файл аватара должен быть корректным JPEG, PNG или WebP",
    )
}
fn oversized() -> Response {
    error(
        StatusCode::PAYLOAD_TOO_LARGE,
        "PAYLOAD_TOO_LARGE",
        "File too large",
    )
}
fn multipart_error(e: axum::extract::multipart::MultipartError) -> Response {
    if e.status() == StatusCode::PAYLOAD_TOO_LARGE {
        oversized()
    } else {
        bad_input()
    }
}
fn matches_type(bytes: &[u8], mime: &str) -> bool {
    match mime {
        "image/jpeg" => bytes.starts_with(&[255, 216, 255]) && bytes.ends_with(&[255, 217]),
        "image/png" => {
            bytes.starts_with(b"\x89PNG\r\n\x1a\n")
                && bytes
                    .get(bytes.len().saturating_sub(12)..)
                    .is_some_and(|end| end.starts_with(b"\0\0\0\0IEND"))
        }
        "image/webp" => {
            bytes.len() >= 30
                && bytes.starts_with(b"RIFF")
                && &bytes[8..12] == b"WEBP"
                && bytes[4..8] == ((bytes.len() - 8) as u32).to_le_bytes()
        }
        _ => false,
    }
}
async fn upload(req: Request) -> Result<Vec<u8>, Response> {
    let missing = || invalid("Добавьте файл avatar");
    let mut form = Multipart::from_request(req, &())
        .await
        .map_err(|_| missing())?;
    let field = form
        .next_field()
        .await
        .map_err(multipart_error)?
        .ok_or_else(missing)?;
    if field.file_name().is_none() {
        return Err(invalid("Too many fields"));
    }
    if field.file_name() == Some("") {
        return Err(missing());
    }
    if field.name() != Some("avatar") {
        return Err(invalid(&format!(
            "Unexpected field - {}",
            field.name().unwrap_or_default()
        )));
    }
    let mime = field
        .content_type()
        .unwrap_or_default()
        .to_ascii_lowercase();
    let bytes = field.bytes().await.map_err(multipart_error)?;
    if bytes.len() > MAX_BYTES {
        return Err(oversized());
    }
    if let Some(extra) = form.next_field().await.map_err(multipart_error)? {
        return Err(invalid(if extra.file_name().is_some() {
            "Too many files"
        } else {
            "Too many fields"
        }));
    }
    if !matches_type(&bytes, &mime) {
        return Err(unsupported());
    }
    let busy = || {
        error(
            StatusCode::SERVICE_UNAVAILABLE,
            "UPSTREAM_UNAVAILABLE",
            "Avatar processing timed out",
        )
    };
    let slot = DECODERS.try_acquire().map_err(|_| busy())?;
    timeout(
        Duration::from_secs(10),
        tokio::task::spawn_blocking(move || {
            let _slot = slot;
            crate::assets::avatar(&bytes)
        }),
    )
    .await
    .map_err(|_| busy())?
    .map_err(|_| internal_error())?
    .map_err(|_| unsupported())
}

fn root() -> Option<PathBuf> {
    env::var_os("PROFILE_ASSETS_ROOT")
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
}

pub(super) async fn change(
    pool: &PgPool,
    owner: &Session,
    req: Request,
) -> Result<Response, sqlx::Error> {
    let hash = token_hash(req.headers()).unwrap();
    let bytes = if req.method() == Method::PUT {
        match upload(req).await {
            Ok(data) => Some(data),
            Err(e) => return Ok(e),
        }
    } else {
        None
    };
    let Some(root) = root() else {
        return Ok(internal_error());
    };
    let mut tx = pool.begin().await?;
    if lock_owner(&mut tx, &hash).await?.as_ref() != Some(&owner.id) {
        return Ok(Denied::Anonymous.into_response());
    }
    let old: Option<String> =
        sqlx::query_scalar("SELECT avatar_asset_id::text FROM users WHERE id=$1::uuid")
            .bind(&owner.id)
            .fetch_one(&mut *tx)
            .await?;
    let mut pending = None;
    let update = async {
        let mut new = None;
        if let Some(bytes) = bytes {
            let id: String = sqlx::query_scalar("SELECT gen_random_uuid()::text")
                .fetch_one(&mut *tx)
                .await?;
            let key = format!("avatar_{id}.webp");
            let path = root.join(&key);
            fs::create_dir_all(&root).await?;
            // A unique file is invisible until the transaction publishes its key.
            let mut file = fs::File::create_new(&path).await?;
            pending = Some(path);
            file.write_all(&bytes).await?;
            // Tokio can defer the final write error. sync_all alone does not surface it.
            file.flush().await?;
            file.sync_all().await?;
            sqlx::query(
                "INSERT INTO profile_assets
                 (id,object_key,mime_type,width,height,byte_size,checksum)
                 VALUES($1::uuid,$2,'image/webp',512,512,$3,$4)",
            )
            .bind(&id)
            .bind(&key)
            .bind(bytes.len() as i64)
            .bind(digest(&bytes))
            .execute(&mut *tx)
            .await?;
            new = Some(id);
        }
        sqlx::query(
            "UPDATE users SET avatar_asset_id=$2::uuid,updated_at=now()
            WHERE id=$1::uuid AND avatar_asset_id IS DISTINCT FROM $2::uuid",
        )
        .bind(&owner.id)
        .bind(&new)
        .execute(&mut *tx)
        .await?;
        let result = profile(&mut tx, &owner.id).await?;
        // A transport error at COMMIT can mean success. Leave that file for the sweep.
        if let Err(e) = tx.commit().await {
            if !matches!(e, sqlx::Error::Database(_)) {
                pending = None;
            }
            return Err(e);
        }
        Ok(result)
    }
    .await;
    if update.is_err() {
        if let Some(path) = pending {
            let _ = fs::remove_file(path).await;
        }
        return update;
    }
    if let Some(id) = old {
        let removed = sqlx::query(
            "DELETE FROM profile_assets WHERE id=$1::uuid AND NOT EXISTS
            (SELECT FROM users WHERE avatar_asset_id=$1::uuid)",
        )
        .bind(&id)
        .execute(pool)
        .await;
        if removed.is_ok_and(|r| r.rows_affected() == 1) {
            let _ = fs::remove_file(root.join(format!("avatar_{id}.webp"))).await;
        }
    }
    update
}

pub(super) async fn get(
    State(state): State<Arc<Profile>>,
    Path(key): Path<String>,
    headers: HeaderMap,
) -> Result<Response, Denied> {
    let Some(id) = crate::assets::avatar_id(&key) else {
        return Ok(crate::not_found().await);
    };
    let Some(root) = root() else {
        return Err(Denied::Database);
    };
    let published: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT FROM profile_assets a
         JOIN users u ON u.avatar_asset_id=a.id WHERE a.object_key=$1)",
    )
    .bind(&key)
    .fetch_one(&state.pool)
    .await
    .map_err(|_| Denied::Database)?;
    if !published {
        return Ok(crate::not_found().await);
    }
    let Ok(dir) = fs::File::open(root).await else {
        return Ok(crate::not_found().await);
    };
    let Ok(file) = crate::assets::regular(&dir.into_std().await, &key) else {
        return Ok(crate::not_found().await);
    };
    let size = file.metadata().map_err(|_| Denied::Database)?.len();
    let etag = format!("\"{id}\"");
    let cached = headers
        .get_all(IF_NONE_MATCH)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|s| s.split(','))
        .any(|s| s.trim() == etag);
    let body = if cached {
        StatusCode::NOT_MODIFIED.into_response()
    } else {
        axum::body::Body::from_stream(tokio_util::io::ReaderStream::new(fs::File::from_std(file)))
            .into_response()
    };
    Ok((
        [
            (CACHE_CONTROL, "public, no-cache"),
            (CONTENT_TYPE, "image/webp"),
            (ETAG, &etag),
            (CONTENT_LENGTH, &size.to_string()),
            (X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (CONTENT_SECURITY_POLICY, "default-src 'none'; sandbox"),
        ],
        body,
    )
        .into_response())
}
