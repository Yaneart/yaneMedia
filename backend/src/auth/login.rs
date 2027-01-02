use super::*;
use argon2::{Argon2, PasswordHash, PasswordVerifier};
use std::time::{Duration, UNIX_EPOCH};

// Same cost as registration even for unknown addresses and Telegram-only users.
const DUMMY: &str = "$argon2id$v=19$m=19456,p=1,t=2$k0o46y0gnRIU0DCJhFlFmQ$wdEl8KMBvG+Tc1uSM4R4IcommcO+pRlqkLhesmuS5XQ";

fn unauthorized() -> Response {
    error(
        StatusCode::UNAUTHORIZED,
        "AUTH_REQUIRED",
        "Неверный email или пароль",
    )
}

pub(super) async fn verify_password(
    hash: &str,
    password: String,
) -> Result<bool, tokio::task::JoinError> {
    let slot = PASSWORD_SLOTS.acquire().await.unwrap();
    let hash = hash.to_owned();
    tokio::task::spawn_blocking(move || {
        let _slot = slot;
        PasswordHash::new(&hash).is_ok_and(|parsed| {
            Argon2::default()
                .verify_password(password.as_bytes(), &parsed)
                .is_ok()
        })
    })
    .await
}

pub(super) async fn login(
    pool: &PgPool,
    config: &SessionConfig,
    email: &str,
    password: String,
) -> Result<Response, sqlx::Error> {
    let account = sqlx::query_as::<_, (String, Option<String>)>(
        "SELECT id::text,password_hash FROM users WHERE lower(email)=$1",
    )
    .bind(email)
    .fetch_optional(pool)
    .await?;
    let credentials = account.and_then(|(id, hash)| hash.map(|h| (id, h)));
    let Ok(verified) =
        verify_password(credentials.as_ref().map_or(DUMMY, |(_, h)| h), password).await
    else {
        return Ok(internal_error());
    };
    if !verified {
        return Ok(unauthorized());
    }
    let Some((id, hash)) = credentials else {
        return Ok(unauthorized());
    };

    // A reset may commit while Argon2 runs. Recheck the credentials under the
    // same row lock that serializes session creation with bans and resets.
    let mut tx = pool.begin().await?;
    let user = sqlx::query(r#"
        SELECT id::text, display_name, email, registered_with_telegram,
            to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
            role='admin' AS admin, sponsor_since IS NOT NULL AND
                (sponsor_until IS NULL OR sponsor_until > statement_timestamp()) AS sponsor,
            email_verified_at IS NOT NULL AS verified,
            banned_at IS NOT NULL AND (banned_until IS NULL OR banned_until > statement_timestamp()) AS banned
        FROM users WHERE id=$1::uuid AND lower(email)=$2 AND password_hash=$3 FOR SHARE
    "#).bind(&id).bind(email).bind(hash).fetch_optional(&mut *tx).await?;
    let Some(user) = user else {
        return Ok(unauthorized());
    };
    if !user.get::<bool, _>("verified") {
        return Ok(error(
            StatusCode::FORBIDDEN,
            "ACTION_FORBIDDEN",
            "Подтвердите email перед входом",
        ));
    }
    if user.get::<bool, _>("banned") {
        return Ok(error(
            StatusCode::FORBIDDEN,
            "ACCOUNT_BANNED",
            "Аккаунт заблокирован.",
        ));
    }

    let Some(cookie) = create_session(tx, config, &id).await? else {
        return Ok(internal_error());
    };
    let user = Session::from_row(user).public_user();
    Ok((
        [(SET_COOKIE, cookie)],
        response(StatusCode::OK, json!({"data":{"user":user}})),
    )
        .into_response())
}

pub(super) async fn create_session(
    mut tx: sqlx::Transaction<'_, sqlx::Postgres>,
    config: &SessionConfig,
    id: &str,
) -> Result<Option<String>, sqlx::Error> {
    let Some(token) = generate_token() else {
        return Ok(None);
    };
    let expires: i64 = sqlx::query_scalar(
        "INSERT INTO sessions (token_hash,user_id,expires_at)
         VALUES ($1,$2::uuid,clock_timestamp()+$3 * interval '24 hours')
         RETURNING floor(extract(epoch FROM expires_at))::bigint",
    )
    .bind(digest(&token))
    .bind(id)
    .bind(i32::from(config.days))
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    let date = httpdate::fmt_http_date(UNIX_EPOCH + Duration::from_secs(expires as u64));
    let secure = if config.secure { "; Secure" } else { "" };
    let cookie = format!(
        "yanemedia_session={token}; Path=/; Expires={date}; HttpOnly{secure}; SameSite=Lax"
    );
    Ok(Some(cookie))
}
