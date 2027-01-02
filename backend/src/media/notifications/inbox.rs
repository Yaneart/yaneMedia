use super::*;
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

fn v4(id: &str) -> bool {
    http::uuid(id) && id.as_bytes()[14] == b'4'
}

async fn list(pool: &PgPool, user: &str, query: &str) -> Result<Response, Problem> {
    let mut cursor = None;
    for (key, value) in url::form_urlencoded::parse(query.as_bytes()) {
        if key != "before" {
            return Err(Problem::Bad("Укажите только разрешённые параметры запроса"));
        }
        if cursor.is_some() || value.chars().count() > 64 {
            return Err(http::INVALID);
        }
        cursor = Some(value);
    }
    let mut boundary = None;
    if let Some(raw) = cursor.as_deref() {
        let bad = Problem::Bad("Invalid notification cursor");
        let Some((date, id)) = raw.split_once('_') else {
            return Err(bad);
        };
        if date.len() != 27
            || !date.ends_with(['Z', 'z'])
            || date.as_bytes()[10] != b'T'
            || date.as_bytes()[19] != b'.'
            || date.starts_with("0000")
            || OffsetDateTime::parse(date, &Rfc3339).is_err()
            || &date.as_bytes()[17..19] == b"60"
            || !v4(id)
        {
            return Err(bad);
        }
        boundary = Some((date, id));
    }
    let (date, id) = boundary.unzip();
    let page: String = sqlx::query_scalar(include_str!("inbox.sql"))
        .bind(user)
        .bind(date)
        .bind(id)
        .fetch_one(pool)
        .await?;
    Ok(data(
        serde_json::from_str(&page).map_err(|_| Problem::Internal)?,
    ))
}

pub(super) async fn handle(pool: &PgPool, user: &str, req: Request) -> Result<Response, Problem> {
    if req.method() != Method::POST {
        return list(pool, user, req.uri().query().unwrap_or_default()).await;
    }
    let uri = req.uri().clone();
    if let Some(response) = publication::empty_action(req).await? {
        return Ok(response);
    }
    let path = uri
        .path()
        .trim_start_matches("/api/v1/release-notifications/");
    let parts = path.split('/').collect::<Vec<_>>();
    let mut tx = crate::registry::begin_media_write(pool).await?;
    let mut result = S::NO_CONTENT.into_response();
    const BAD_ID: Problem = Problem::Bad("Validation failed (uuid v 4 is expected)");
    match parts.as_slice() {
        ["clear"] => {
            let token = ::uuid::Uuid::new_v4().to_string();
            sqlx::query(
                "update release_notifications set cleared_at=now(), clear_batch=$2::uuid
                 where user_id=$1::uuid and cleared_at is null",
            )
            .bind(user)
            .bind(&token)
            .execute(&mut *tx)
            .await?;
            result = data(json!({"token":token}));
        }
        ["clear", token, "undo"] if v4(token) => {
            let restored = sqlx::query(
                "update release_notifications set cleared_at=null,clear_batch=null
                 where user_id=$1::uuid and clear_batch=$2::uuid
                   and cleared_at>=now()-interval '30 seconds'",
            )
            .bind(user)
            .bind(*token)
            .execute(&mut *tx)
            .await?;
            if restored.rows_affected() == 0 {
                return Err(Problem::Missing);
            }
        }
        ["read"] | [_, "read"] => {
            let id = (parts.len() == 2).then_some(parts[0]);
            if id.is_some_and(|v| !v4(v)) {
                return Err(BAD_ID);
            }
            sqlx::query(
                "update release_notifications set read_at=now()
                 where user_id=$1::uuid and cleared_at is null and read_at is null
                   and ($2::uuid is null or id=$2::uuid)",
            )
            .bind(user)
            .bind(id)
            .execute(&mut *tx)
            .await?;
        }
        _ => return Err(BAD_ID),
    }
    tx.commit().await?;
    Ok(result)
}
