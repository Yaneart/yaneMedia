use super::*;
use axum::{extract::Request, http::StatusCode as S, response::Response};
use catalog::http::error;
use sqlx::{Row, postgres::PgRow};

pub(super) async fn allowed(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    owner: &str,
) -> Result<Option<Response>, Problem> {
    let (verified, restricted) = sqlx::query_as::<_, (bool,bool)>(
        "select email_verified_at is not null or telegram_subject is not null,
        coalesce(posting_restricted_until>clock_timestamp(),false) from users where id=$1::text::uuid for share",
    )
        .bind(owner).fetch_one(&mut **tx).await?;
    Ok(if !verified {
        Some(error(
            S::FORBIDDEN,
            "EMAIL_VERIFICATION_REQUIRED",
            "Подтвердите email перед публикацией",
        ))
    } else if restricted {
        Some(error(
            S::FORBIDDEN,
            "POSTING_RESTRICTED",
            "Публикация временно ограничена. Причина указана в разделе «Уведомления модерации» в профиле.",
        ))
    } else {
        None
    })
}

pub(super) fn expected(value: &Value) -> Result<String, Problem> {
    let s = value["expectedUpdatedAt"].as_str().ok_or(http::INVALID)?;
    if s.len() != 24
        || s.as_bytes()[10] != b'T'
        || !s.ends_with('Z')
        || time::OffsetDateTime::parse(s, &time::format_description::well_known::Rfc3339).is_err()
    {
        return Err(http::INVALID);
    }
    Ok(s.to_owned())
}
// Nest parses JSON even for actions with no body fields.
pub(super) async fn empty_action(req: Request) -> Result<Option<Response>, Problem> {
    if req
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| {
            v.split(';')
                .next()
                .unwrap()
                .trim()
                .eq_ignore_ascii_case("application/json")
        })
    {
        let Ok(bytes) = axum::body::to_bytes(req.into_body(), 102400).await else {
            return Ok(Some(error(
                S::PAYLOAD_TOO_LARGE,
                "PAYLOAD_TOO_LARGE",
                "Payload too large",
            )));
        };
        if !bytes.is_empty()
            && !matches!(
                serde_json::from_slice::<Value>(&bytes),
                Ok(Value::Object(_) | Value::Array(_))
            )
        {
            return Err(Problem::Bad("Invalid request body"));
        }
    }
    Ok(None)
}
pub(super) fn author(r: &PgRow, deleted: bool) -> Value {
    match r.get::<Option<&str>, _>("handle") {
        Some(handle) if !deleted => json!({
            "state": "active",
            "user": {
                "handle": handle,
                "displayName": r.get::<&str,_>("display_name"),
                "isAdmin": r.get::<bool,_>("admin"),
                "avatarUrl": r.get::<Option<&str>,_>("avatar")
                    .map(|id| format!("/api/v1/profile-assets/avatar_{id}.webp"))
            }
        }),
        _ => json!({"state":"deleted","label":"Удалённый пользователь"}),
    }
}
