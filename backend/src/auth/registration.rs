use super::{
    limits::Limits,
    mail::{Failure, Mail},
    *,
};
use axum::{
    extract::{ConnectInfo, Request},
    routing::post,
};
use lettre::Address;
use std::{
    net::SocketAddr,
    sync::{Arc, LazyLock},
};

mod email;
mod provider;
mod telegram;

struct Credentials {
    tasks: tokio_util::task::TaskTracker,
    telegram: Option<provider::Provider>,
    pool: PgPool,
    origin: HeaderValue,
    mail: Option<Mail>,
    limits: Limits,
    session: SessionConfig,
}

pub(super) fn router(
    pool: PgPool,
    origin: HeaderValue,
    session: SessionConfig,
    tasks: tokio_util::task::TaskTracker,
) -> Router {
    Router::new()
        .route("/api/v1/auth/login", post(handle))
        .route("/api/v1/auth/register", post(handle))
        .route("/api/v1/auth/resend-verification", post(handle))
        .route("/api/v1/auth/verify-email", post(handle))
        .route("/api/v1/auth/telegram", get(telegram::status))
        .route("/api/v1/auth/telegram/start", post(handle))
        .route("/api/v1/auth/telegram/callback", get(telegram::callback))
        .route("/api/v1/auth/email/add", post(handle))
        .route("/api/v1/auth/email/confirm", post(handle))
        .with_state(Arc::new(Credentials {
            tasks,
            telegram: provider::Provider::load(),
            pool,
            session,
            origin,
            mail: Mail::load(),
            limits: Limits::new(),
        }))
}

pub(crate) fn invalid(message: &str) -> Response {
    error(StatusCode::BAD_REQUEST, "VALIDATION_FAILED", message)
}
pub(crate) fn bad_input() -> Response {
    invalid("Bad Request Exception")
}
pub(crate) fn success() -> Response {
    response(StatusCode::OK, json!({"data":{"success":true}}))
}

async fn handle(
    State(state): State<Arc<Credentials>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    req: Request,
) -> Response {
    let no_store = [(CACHE_CONTROL, "no-store")];
    if let Err(e) = csrf(req.method(), req.headers(), &state.origin) {
        return e.into_response();
    }
    let (path, limit) = match req.uri().path() {
        "/api/v1/auth/login" => ("login", 5),
        "/api/v1/auth/register" => ("register", 5),
        "/api/v1/auth/verify-email" => ("verify", 5),
        "/api/v1/auth/telegram/start" => ("start", 5),
        "/api/v1/auth/email/add" => ("add", 3),
        "/api/v1/auth/email/confirm" => ("confirm", 5),
        _ => ("resend", 3),
    };
    let owner = if matches!(path, "add" | "confirm") {
        match Session::required(&state.pool, req.headers()).await {
            Ok(user) => Some(user),
            Err(e) => return e.into_response(),
        }
    } else {
        None
    };
    let headers = match state.limits.check(peer.ip(), req.headers(), path, limit) {
        Ok(h) => h,
        Err(seconds) => {
            return (
                no_store,
                [(RETRY_AFTER, seconds.to_string())],
                error(
                    StatusCode::TOO_MANY_REQUESTS,
                    "RATE_LIMITED",
                    "ThrottlerException: Too Many Requests",
                ),
            )
                .into_response();
        }
    };
    let result = state
        .process(path, req, owner)
        .await
        .unwrap_or_else(|_| internal_error());
    (no_store, headers, result).into_response()
}

pub(super) fn trim(value: &str) -> &str {
    value.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
}
pub(crate) fn valid_email(raw: &str) -> Option<Address> {
    let value = trim(raw).to_lowercase();
    let (local, domain) = value.rsplit_once('@')?;
    let (_, tld) = domain.rsplit_once('.')?;
    // LoginDto accepts IDNs with combining marks, e.g. the Tamil virama.
    static TLD: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(r"^(?:[a-z\x{A1}-\x{A8}\x{AA}-\x{D7FF}\x{F900}-\x{FDCF}\x{FDF0}-\x{FFEF}]{2,}|xn[a-z0-9-]{2,})$").unwrap()
    });
    if value.encode_utf16().count() > 254
        || local.chars().any(|c| !matches!(c, '\x00'..='\x7f'|'\u{a1}'..='\u{d7ff}'|'\u{f900}'..='\u{fdcf}'|'\u{fdf0}'..='\u{ffef}'))
        || domain.contains(['。','．','｡'])
        || domain.chars().any(|c|matches!(c,'\u{ff01}'..='\u{ff5e}'))
        || local.len() > 64
        || domain.len() > 254
        || domain.split('.').any(|part| part.encode_utf16().count() > 63)
        || !TLD.is_match(tld)
    {
        return None;
    }
    value.parse().ok()
}

// validator.js counts a presentation selector with its preceding character.
pub(crate) fn dto_length(value: &str) -> usize {
    let mut previous_selector = true;
    value
        .chars()
        .filter(|c| {
            let selector = matches!(c, '\u{fe0e}' | '\u{fe0f}');
            let count = !selector || previous_selector;
            previous_selector = selector;
            count
        })
        .count()
}

pub(crate) fn valid_name(name: &str) -> bool {
    static EMOJI: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(r"[\p{Extended_Pictographic}\p{Emoji_Presentation}\x{20E3}♡❥❦❧\x00]")
            .unwrap()
    });
    (2..=50).contains(&dto_length(name)) && !EMOJI.is_match(name)
}

pub(crate) async fn hash_password(password: String) -> Option<String> {
    use argon2::{
        Argon2, PasswordHasher,
        password_hash::{SaltString, rand_core::OsRng},
    };
    let slot = PASSWORD_SLOTS.acquire().await.ok()?;
    tokio::task::spawn_blocking(move || {
        let _slot = slot;
        Argon2::default()
            .hash_password(password.as_bytes(), &SaltString::generate(&mut OsRng))
            .ok()
            .map(|v| v.to_string())
    })
    .await
    .ok()?
}

pub(crate) const INVALID_LINK: &str = "Ссылка недействительна или срок её действия истёк";

pub(crate) async fn json_body(
    req: Request,
) -> Result<(axum::http::request::Parts, Value), Response> {
    if !req
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|h| h.to_str().ok())
        .is_some_and(|s| {
            s.split(';')
                .next()
                .unwrap()
                .trim()
                .eq_ignore_ascii_case("application/json")
        })
    {
        return Err(bad_input());
    }
    let (parts, body_stream) = req.into_parts();

    let Ok(bytes) = axum::body::to_bytes(body_stream, 102400).await else {
        return Err(error(
            StatusCode::PAYLOAD_TOO_LARGE,
            "PAYLOAD_TOO_LARGE",
            "Payload too large",
        ));
    };
    let Ok(body) = serde_json::from_slice::<Value>(&bytes) else {
        return Err(invalid("Invalid request body"));
    };
    Ok((parts, body))
}

impl Credentials {
    async fn process(
        self: Arc<Self>,
        path: &str,
        req: Request,
        owner: Option<Session>,
    ) -> Result<Response, sqlx::Error> {
        let session = token_hash(req.headers());
        let (parts, body) = match json_body(req).await {
            Ok(v) => v,
            Err(r) => return Ok(r),
        };
        if path == "start" {
            return telegram::start(&self, &parts.headers, &body).await;
        }
        if matches!(path, "verify" | "confirm") {
            let Some(token) = body["token"].as_str().filter(|s| s.chars().count() == 43) else {
                return Ok(bad_input());
            };
            if let Some(user) = owner {
                return self
                    .confirm(&user, &digest(token), session.as_deref().unwrap())
                    .await;
            }
            if !token
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
            {
                return Ok(invalid(INVALID_LINK));
            }
            return self.verify(&digest(token)).await;
        }
        let Some(email) = body["email"].as_str().and_then(valid_email) else {
            return Ok(bad_input());
        };
        let name = trim(body["displayName"].as_str().unwrap_or_default());
        let password = body["password"].as_str().unwrap_or_default();
        let register = path == "register";
        if (register && !valid_name(name))
            || ((register || matches!(path, "login" | "add"))
                && !(8..=128).contains(&dto_length(password)))
        {
            return Ok(bad_input());
        }
        if path == "login" {
            return login::login(
                &self.pool,
                &self.session,
                email.as_ref(),
                password.to_owned(),
            )
            .await;
        }
        // Once accepted, persist and send together even if the HTTP client disconnects.
        let name = name.to_owned();
        if let Some(user) = owner {
            let password = password.to_owned();
            return self
                .tasks
                .clone()
                .spawn(async move {
                    self.add_email(user, email, password, session.unwrap())
                        .await
                })
                .await
                .unwrap_or_else(|_| Ok(internal_error()));
        }
        let password = register.then(|| password.to_owned());
        self.tasks
            .clone()
            .spawn(async move { self.issue(email, &name, password).await })
            .await
            .unwrap_or_else(|_| Ok(internal_error()))
    }

    async fn issue(
        &self,
        email: Address,
        name: &str,
        password: Option<String>,
    ) -> Result<Response, sqlx::Error> {
        let Some(mail) = &self.mail else {
            return Ok(error(
                StatusCode::SERVICE_UNAVAILABLE,
                "MAIL_NOT_CONFIGURED",
                "Отправка писем не настроена. Можно продолжить без аккаунта.",
            ));
        };
        let Some(token) = generate_token() else {
            return Ok(internal_error());
        };
        let hash = digest(&token);
        let address = email.to_string();
        let mut previous = None;
        let result = if let Some(password) = password {
            if let Some(conflict) = self.conflict(&address).await? {
                return Ok(conflict);
            }
            let Some(password) = hash_password(password).await else {
                return Ok(internal_error());
            };
            let Some(created) = self.create(&address, name, &password, &hash).await? else {
                return Ok(self
                    .conflict(&address)
                    .await?
                    .unwrap_or_else(internal_error));
            };
            response(
                StatusCode::CREATED,
                json!({"data":{"user":{"displayName":name,"email":address,"createdAt":created}}}),
            )
        } else {
            let Some(row) = self.resend(&address, &hash).await? else {
                return Ok(success());
            };
            previous = Some(row);
            success()
        };
        let url = format!(
            "{}/verify-email#token={token}",
            self.origin.to_str().unwrap()
        );
        self.send_verification(mail, email, &url, &hash, previous, result)
            .await
    }

    async fn send_verification(
        &self,
        mail: &Mail,
        email: Address,
        url: &str,
        hash: &str,
        prior: Option<sqlx::postgres::PgRow>,
        result: Response,
    ) -> Result<Response, sqlx::Error> {
        if let Err(failure) = mail.send(email, url).await {
            if matches!(failure, Failure::Rejected) {
                // A timeout can follow successful delivery. Only undo an explicit rejection.
                if let Some(prior) =
                    prior.filter(|r| r.get::<Option<String>, _>("token_hash").is_some())
                {
                    sqlx::query(
                        "UPDATE email_verification_tokens SET token_hash=$2,created_at=$3::timestamptz,expires_at=$4::timestamptz,
                        pending_email=$5,pending_password_hash=$6 WHERE token_hash=$1::char(64)",
                    )
                    .bind(hash)
                    .bind(prior.get::<String, _>("token_hash"))
                    .bind(prior.get::<String, _>("created_at"))
                    .bind(prior.get::<String, _>("expires_at"))
                    .bind(prior.get::<Option<String>, _>("pending_email"))
                    .bind(prior.get::<Option<String>, _>("pending_password_hash"))
                    .execute(&self.pool)
                    .await?;
                } else {
                    sqlx::query(
                        "DELETE FROM email_verification_tokens WHERE token_hash=$1::char(64)",
                    )
                    .bind(hash)
                    .execute(&self.pool)
                    .await?;
                }
            }
            return Ok(error(
                StatusCode::SERVICE_UNAVAILABLE,
                "UPSTREAM_UNAVAILABLE",
                "Не удалось отправить письмо. Попробуйте позже.",
            ));
        }
        Ok(result)
    }

    async fn conflict(&self, email: &str) -> Result<Option<Response>, sqlx::Error> {
        let verified = sqlx::query_scalar::<_, bool>(
            "SELECT email_verified_at IS NOT NULL FROM users WHERE lower(email)=$1",
        )
        .bind(email)
        .fetch_optional(&self.pool)
        .await?;
        Ok(verified.map(|v| {
            if v {
                error(
                    StatusCode::CONFLICT,
                    "RESOURCE_CONFLICT",
                    "Этот email уже занят",
                )
            } else {
                error(
                    StatusCode::CONFLICT,
                    "EMAIL_VERIFICATION_REQUIRED",
                    "Этот адрес ещё не подтверждён. Отправьте письмо ещё раз.",
                )
            }
        }))
    }

    async fn create(
        &self,
        email: &str,
        name: &str,
        password: &str,
        hash: &str,
    ) -> Result<Option<String>, sqlx::Error> {
        let id: String = sqlx::query_scalar("SELECT gen_random_uuid()::text")
            .fetch_one(&self.pool)
            .await?;
        for attempt in 0..8 {
            let result = sqlx::query_scalar(
                r#"
                WITH account AS (
                    INSERT INTO users(id,handle,display_name,email,password_hash)
                    VALUES ($1::uuid,$2,$3,$4,$5)
                    ON CONFLICT (lower(email)) DO NOTHING RETURNING id,created_at
                ), sharing AS (
                    INSERT INTO shared_watching(user_id) SELECT id FROM account
                ), verification AS (
                    INSERT INTO email_verification_tokens(user_id,token_hash,expires_at)
                    SELECT id,$6,now()+interval '24 hours' FROM account
                )
                SELECT to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') FROM account
            "#,
            )
            .bind(&id)
            .bind(initial_handle(&id,attempt))
            .bind(name)
            .bind(email)
            .bind(password)
            .bind(hash)
            .fetch_optional(&self.pool)
            .await;
            match result {
                Err(sqlx::Error::Database(e))
                    if attempt < 7 && e.constraint() == Some("users_handle_unique") =>
                {
                    continue;
                }
                _ => return result,
            }
        }
        unreachable!()
    }

    async fn resend(
        &self,
        email: &str,
        hash: &str,
    ) -> Result<Option<sqlx::postgres::PgRow>, sqlx::Error> {
        sqlx::query(
            r#"
            INSERT INTO email_verification_tokens(user_id,token_hash,expires_at)
            SELECT id,$2,now()+interval '24 hours' FROM
              (SELECT id FROM users WHERE lower(email)=$1 AND email_verified_at IS NULL FOR UPDATE) account
            ON CONFLICT (user_id) DO UPDATE SET token_hash=excluded.token_hash,
                created_at=now(), expires_at=excluded.expires_at
            WHERE email_verification_tokens.pending_email IS NULL
              AND email_verification_tokens.created_at<=now()-interval '60 seconds'
            RETURNING old.token_hash::text,old.created_at::text,old.expires_at::text,old.pending_email,old.pending_password_hash
        "#,
        )
        .bind(email)
        .bind(hash)
        .fetch_optional(&self.pool)
        .await
    }

    async fn verify(&self, hash: &str) -> Result<Response, sqlx::Error> {
        // Lock the account before the token, as in resend. Recheck the hash after waiting.
        let result = sqlx::query(
            r#"
            WITH account AS (
                SELECT u.id FROM users u JOIN email_verification_tokens t ON t.user_id=u.id
                WHERE t.token_hash=$1::char(64) AND t.pending_email IS NULL AND u.email_verified_at IS NULL
                FOR UPDATE OF u
            ), consumed AS (
                DELETE FROM email_verification_tokens t USING account a
                WHERE t.user_id=a.id AND t.token_hash=$1::char(64) AND t.pending_email IS NULL
                    AND t.expires_at>clock_timestamp() RETURNING t.user_id
            )
            UPDATE users SET email_verified_at=now(),updated_at=now() FROM consumed WHERE id=consumed.user_id
        "#,
        ).bind(hash).execute(&self.pool).await?;
        Ok(if result.rows_affected() == 1 {
            success()
        } else {
            invalid(INVALID_LINK)
        })
    }
}

// Keep the public handle sequence compatible with users/handle.ts.
fn initial_handle(id: &str, attempt: u32) -> String {
    const ADJECTIVES: &[&str] = &[
        "amber", "blue", "bright", "calm", "clear", "cool", "coral", "cosmic", "crystal", "dreamy",
        "early", "gentle", "golden", "happy", "hidden", "indigo", "jade", "late", "little",
        "lunar", "magic", "misty", "neon", "northern", "pale", "polar", "quiet", "ruby", "silver",
        "silent", "soft", "solar", "starry", "sunny", "velvet", "violet", "warm", "wild",
    ];
    const NOUNS: &[&str] = &[
        "aurora", "bay", "bird", "breeze", "brook", "cloud", "comet", "dawn", "drift", "dune",
        "echo", "falcon", "film", "forest", "fox", "frame", "glow", "harbor", "horizon", "island",
        "lake", "light", "lynx", "meteor", "moon", "nova", "ocean", "orbit", "owl", "panda",
        "peak", "pine", "planet", "rain", "river", "scene", "sky", "snow", "spark", "star", "tide",
        "trail", "wave", "willow", "wolf",
    ];
    let bytes = Sha256::digest(format!("{}:{attempt}", id.replace('-', "")));
    let index = |i| u16::from_be_bytes([bytes[i], bytes[i + 1]]) as usize;
    let mut name = format!(
        "{}_{}",
        ADJECTIVES[index(0) % ADJECTIVES.len()],
        NOUNS[index(2) % NOUNS.len()]
    );
    if attempt > 0 {
        let digits = (attempt + 1).min(6);
        let suffix = u32::from_be_bytes(bytes[4..8].try_into().unwrap()) % 10u32.pow(digits);
        name.push_str(&format!("{suffix:0width$}", width = digits as usize));
    }
    name
}

// Lock the user before the session, matching reset/ban. Revalidate after SMTP
// preparation (Argon2) or after the external code exchange.
pub(super) async fn lock_owner(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    hash: &str,
) -> Result<Option<String>, sqlx::Error> {
    let id: Option<String> = sqlx::query_scalar(
        "SELECT id::text FROM users
        WHERE id=(SELECT user_id FROM sessions WHERE token_hash=$1::char(64))
          AND (email_verified_at IS NOT NULL OR telegram_subject IS NOT NULL)
          AND (banned_at IS NULL OR banned_until<=clock_timestamp()) FOR UPDATE",
    )
    .bind(hash)
    .fetch_optional(&mut **tx)
    .await?;
    let Some(id) = id else { return Ok(None) };
    sqlx::query_scalar(
        "SELECT user_id::text FROM sessions WHERE token_hash=$1::char(64)
        AND user_id=$2::uuid AND expires_at>clock_timestamp() FOR SHARE",
    )
    .bind(hash)
    .bind(id)
    .fetch_optional(&mut **tx)
    .await
}

pub(crate) fn validate_channels() -> Result<(), &'static str> {
    let configured = |keys: &[&str]| {
        keys.iter()
            .any(|key| std::env::var(key).is_ok_and(|v| !v.trim().is_empty()))
    };
    if configured(&[
        "TELEGRAM_CLIENT_ID",
        "TELEGRAM_REDIRECT_URI",
        "TELEGRAM_CLIENT_SECRET",
    ]) && provider::Provider::load().is_none()
    {
        return Err("invalid Telegram OAuth configuration");
    }
    if configured(&["SMTP_HOST", "SMTP_USER", "SMTP_PASSWORD", "MAIL_FROM"])
        && Mail::load().is_none()
    {
        return Err("invalid SMTP configuration");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn registration_fields() {
        assert_eq!(dto_length("123456❤️"), 7);
        assert_eq!(dto_length("1234567❤️"), 8);
        for name in [
            "a",
            "Name❤",
            "Name♡",
            "Name😀",
            "Name1️⃣",
            "a\0b",
            &"я".repeat(51),
        ] {
            assert!(!valid_name(name));
        }
        assert!(valid_name("Ян") && valid_name(&"я".repeat(50)));
        assert_eq!(
            valid_email(" Alice+Test@EXAMPLE.org ").unwrap().to_string(),
            "alice+test@example.org"
        );
        assert!(valid_email("a@example.இந்தியா").is_some());
        for value in [
            "a😀@example.org",
            "a@localhost",
            "a@host.1",
            "a@host.c",
            "a..b@example.org",
            "x <a@example.com>",
            "abc@example.org\r\nbcc:x@b.org",
        ] {
            assert!(valid_email(value).is_none(), "{value}");
        }
    }
}
