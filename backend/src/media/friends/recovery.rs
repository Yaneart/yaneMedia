use super::*;
use auth::{
    limits::Limits,
    mail::{Failure, Mail},
    registration::{INVALID_LINK, bad_input, hash_password, invalid, success, valid_email},
};
use axum::{
    extract::ConnectInfo,
    http::header::{CACHE_CONTROL, RETRY_AFTER, SET_COOKIE},
};
use sqlx::Row;
use std::{net::SocketAddr, time::Duration};

struct Recovery {
    mail: Option<Mail>,
    limits: Limits,
    delay: Duration,
}

pub(super) fn router() -> Router<Arc<App>> {
    let ms = std::env::var("PASSWORD_RESET_MIN_RESPONSE_MS")
        .unwrap_or_else(|_| "500".into())
        .parse::<u64>()
        .ok()
        .filter(|n| *n <= 5000)
        .expect("invalid PASSWORD_RESET_MIN_RESPONSE_MS");
    Router::new()
        .route("/api/v1/auth/logout", post(logout))
        .route("/api/v1/auth/request-password-reset", post(handle))
        .route("/api/v1/auth/reset-password", post(handle))
        .layer(Extension(Arc::new(Recovery {
            mail: Mail::load(),
            limits: Limits::new(),
            delay: Duration::from_millis(ms),
        })))
}

async fn logout(
    Extension(hub): Extension<Hub>,
    Extension(origin): Extension<HeaderValue>,
    req: Request,
) -> Result<Response, Response> {
    auth::csrf(req.method(), req.headers(), &origin).map_err(IntoResponse::into_response)?;
    let hash = auth::token_hash(req.headers());
    check_empty_command(req).await?;
    if let Some(hash) = hash {
        let result: Result<(), Problem> = async {
            let mut tx = hub.pool.begin().await?;
            sqlx::query("delete from sessions where token_hash=$1")
                .bind(&hash)
                .execute(&mut *tx)
                .await?;
            hub.commit_revocation(tx, vec![hash]).await
        }
        .await;
        result.map_err(IntoResponse::into_response)?;
    }
    let secure = if std::env::var("NODE_ENV").as_deref() == Ok("production") {
        "; Secure"
    } else {
        ""
    };
    let clear = format!(
        "yanemedia_session=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly{secure}; SameSite=Lax"
    );
    Ok(([(SET_COOKIE, clear)], success()).into_response())
}

async fn handle(
    Extension(hub): Extension<Hub>,
    Extension(origin): Extension<HeaderValue>,
    Extension(state): Extension<Arc<Recovery>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    req: Request,
) -> Result<Response, auth::Denied> {
    auth::csrf(req.method(), req.headers(), &origin)?;
    let request = req.uri().path().ends_with("/request-password-reset");
    let (key, limit) = if request {
        ("request", 3)
    } else {
        ("reset", 5)
    };
    let headers = match state
        .limits
        .check_with_block(peer.ip(), req.headers(), key, limit)
    {
        Ok(h) => h,
        Err(seconds) => {
            return Ok((
                [(RETRY_AFTER, seconds.to_string())],
                error(
                    S::TOO_MANY_REQUESTS,
                    "RATE_LIMITED",
                    "ThrottlerException: Too Many Requests",
                ),
            )
                .into_response());
        }
    };
    let result = match auth::json_body(req).await {
        Err(r) => r,
        Ok((_, body)) if request => {
            let Some(email) = body["email"].as_str().and_then(valid_email) else {
                return Ok(bad_input());
            };
            let deadline = tokio::time::Instant::now() + state.delay;
            // A lost HTTP response must not interrupt compensation after a rejection.
            let task = hub.tasks.clone().spawn(async move {
                if let Some(mail) = &state.mail {
                    issue(&hub.pool, mail, email, &origin).await?;
                }
                Ok::<_, sqlx::Error>(())
            });
            if !matches!(task.await, Ok(Ok(()))) {
                eprintln!("Password reset delivery failed");
            }
            tokio::time::sleep_until(deadline).await;
            success()
        }
        Ok((_, body)) => reset(&hub, &body)
            .await
            .unwrap_or_else(IntoResponse::into_response),
    };
    Ok(([(CACHE_CONTROL, "no-store")], headers, result).into_response())
}

async fn issue(
    pool: &PgPool,
    mail: &Mail,
    email: lettre::Address,
    origin: &HeaderValue,
) -> Result<(), sqlx::Error> {
    let Some(token) = auth::generate_token() else {
        return Ok(());
    };
    let hash = auth::digest(&token);
    let prior = sqlx::query(
        "insert into password_reset_tokens(user_id,token_hash,expires_at)
        select id,$2,now()+interval '1 hour' from users where lower(email)=$1
        on conflict(user_id) do update set token_hash=excluded.token_hash,
        created_at=now(),expires_at=excluded.expires_at
        where password_reset_tokens.created_at<=now()-interval '1 minute'
        returning old.token_hash::text,old.created_at::text,old.expires_at::text",
    )
    .bind(email.to_string())
    .bind(&hash)
    .fetch_optional(pool)
    .await?;
    let Some(prior) = prior else { return Ok(()) };
    let url = format!("{}/reset-password#token={token}", origin.to_str().unwrap());
    // An ambiguous timeout can follow delivery. Never undo a concurrent replacement.
    if matches!(mail.reset(email, &url).await, Err(Failure::Rejected)) {
        if let Some(old) = prior.get::<Option<String>, _>(0) {
            sqlx::query(
                "update password_reset_tokens set token_hash=$2,created_at=$3::timestamptz,
                 expires_at=$4::timestamptz where token_hash=$1::char(64)",
            )
            .bind(hash)
            .bind(old)
            .bind(prior.get::<String, _>(1))
            .bind(prior.get::<String, _>(2))
            .execute(pool)
            .await?;
        } else {
            sqlx::query("delete from password_reset_tokens where token_hash=$1")
                .bind(hash)
                .execute(pool)
                .await?;
        }
    }
    Ok(())
}

async fn reset(hub: &Hub, body: &Value) -> Result<Response, Problem> {
    let token = body["token"].as_str().unwrap_or_default();
    let password = body["password"].as_str().unwrap_or_default();
    if token.len() != 43
        || !token
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
        || !(8..=128).contains(&auth::dto_length(password))
    {
        return Ok(bad_input());
    }
    let hash = hash_password(password.to_owned())
        .await
        .ok_or(Problem::Internal)?;
    let mut tx = hub.pool.begin().await?;
    let id = sqlx::query_scalar::<_, String>(
        "delete from password_reset_tokens where token_hash=$1 and expires_at>clock_timestamp()
         returning user_id::text",
    )
    .bind(auth::digest(token))
    .fetch_optional(&mut *tx)
    .await?;
    let Some(id) = id else {
        return Ok(invalid(INVALID_LINK));
    };
    sqlx::query("update users set password_hash=$2,updated_at=now() where id=$1::uuid")
        .bind(&id)
        .bind(hash)
        .execute(&mut *tx)
        .await?;
    hub.commit_user_revocation(tx, &id).await?;
    Ok(success())
}
