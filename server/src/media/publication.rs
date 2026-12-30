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

pub(super) fn plain_text(raw: &str, max: usize) -> Result<String, Problem> {
    let mut body = String::new();
    for line in raw.replace("\r\n", "\n").replace('\r', "\n").split('\n') {
        let line = http::trim(line);
        if !body.is_empty() && !body.ends_with("\n\n") {
            body.push('\n')
        }
        let mut space = false;
        for c in line.chars() {
            if c == '\u{feff}' || c.is_whitespace() && c != '\u{85}' {
                space = true;
                continue;
            }
            if space {
                body.push(' ');
                space = false
            }
            body.push(c)
        }
    }
    body.truncate(body.trim_end_matches('\n').len());
    if body.contains(['<', '>', '\0']) || !(1..=max).contains(&body.chars().count()) {
        return Err(http::INVALID);
    }
    Ok(body)
}

pub(super) fn valid_id(id: &str, prefix: &str) -> bool {
    static ID: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")
            .unwrap()
    });
    id.strip_prefix(prefix).is_some_and(|s| ID.is_match(s))
}
