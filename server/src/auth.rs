//! Cookie sessions shared with NestJS. Never serialize the internal principal.
use crate::catalog::http::{error, internal_error, response};
use crate::config::SessionConfig;
use axum::{
    Router,
    extract::State,
    http::{HeaderMap, HeaderValue, Method, StatusCode, header::*},
    response::{IntoResponse, Response},
    routing::get,
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{PgPool, Row};

pub(crate) mod limits;
mod login;
pub(crate) mod mail;
mod profile;
pub(crate) use profile::{handle_format, handle_taken, normalize_handle};
pub(crate) mod registration;
pub(crate) use registration::{dto_length, json_body, valid_name};

static PASSWORD_SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);

pub(crate) fn generate_token() -> Option<String> {
    use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
    let mut random = [0; 32];
    getrandom::fill(&mut random).ok()?;
    Some(URL_SAFE_NO_PAD.encode(random))
}

pub(crate) fn router(
    pool: PgPool,
    origin: HeaderValue,
    session: SessionConfig,
    tasks: tokio_util::task::TaskTracker,
) -> Router {
    Router::new()
        .route("/api/v1/auth/me", get(me))
        .with_state(pool.clone())
        .merge(profile::router(pool.clone(), origin.clone()))
        .merge(registration::router(pool, origin, session, tasks))
}

pub struct Session {
    pub id: String,
    pub admin: bool,
    pub sponsor: bool,
    display_name: String,
    email: Option<String>,
    telegram_registration: bool,
    created_at: String,
}

#[derive(Debug, PartialEq)]
pub enum Denied {
    Anonymous,
    AdminOnly,
    Csrf,
    Database,
}

impl IntoResponse for Denied {
    fn into_response(self) -> Response {
        let forbidden = |message| error(StatusCode::FORBIDDEN, "ACTION_FORBIDDEN", message);
        let body = match self {
            Self::Anonymous => error(
                StatusCode::UNAUTHORIZED,
                "AUTH_REQUIRED",
                "Необходим вход в аккаунт",
            ),
            Self::AdminOnly => forbidden("Действие доступно только администратору"),
            Self::Csrf => forbidden("Запрос запрещён"),
            Self::Database => internal_error(),
        };
        ([(CACHE_CONTROL, "no-store")], body).into_response()
    }
}

pub fn csrf(method: &Method, headers: &HeaderMap, origin: &HeaderValue) -> Result<(), Denied> {
    if matches!(*method, Method::GET | Method::HEAD | Method::OPTIONS) {
        return Ok(());
    }
    if headers.get_all("x-yanemedia-csrf").iter().eq([&"1"])
        && headers.get_all(ORIGIN).iter().all(|v| v == origin)
        && headers.get_all(ORIGIN).iter().count() <= 1
        && !headers
            .get_all("sec-fetch-site")
            .iter()
            .any(|v| v == "cross-site")
    {
        Ok(())
    } else {
        Err(Denied::Csrf)
    }
}

pub(crate) fn cookie(headers: &HeaderMap, key: &str) -> Option<String> {
    let raw = headers
        .get_all(COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .find_map(|pair| {
            let (name, value) = pair.split_once('=')?;
            (name.trim() == key).then(|| value.trim())
        })?;
    let raw = raw
        .strip_prefix('"')
        .and_then(|v| v.strip_suffix('"'))
        .unwrap_or(raw);
    Some(
        percent_encoding::percent_decode_str(raw)
            .decode_utf8()
            .ok()?
            .into_owned(),
    )
}

pub(crate) fn token_hash(headers: &HeaderMap) -> Option<String> {
    let token = cookie(headers, "yanemedia_session")?;
    if token.len() != 43
        || !token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        return None;
    }
    Some(digest(&token))
}

pub(crate) fn push_key(headers: &HeaderMap) -> Option<String> {
    cookie(headers, "yanemedia_session").map(|token| digest(format!("push:{token}")))
}

pub(crate) fn digest(token: impl AsRef<[u8]>) -> String {
    Sha256::digest(token)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

impl Session {
    pub async fn optional(pool: &PgPool, headers: &HeaderMap) -> Result<Option<Self>, Denied> {
        let Some(hash) = token_hash(headers) else {
            return Ok(None);
        };
        Self::by_hash(pool, &hash, true).await
    }

    pub(crate) async fn by_hash(
        pool: &PgPool,
        hash: &str,
        cleanup: bool,
    ) -> Result<Option<Self>, Denied> {
        // The cleanup and the read use one snapshot and the same expiration boundary.
        let row = sqlx::query(r#"
            WITH expired AS (
                DELETE FROM sessions WHERE $2 AND token_hash=$1::char(64) AND expires_at <= statement_timestamp()
            )
            SELECT u.id::text, u.display_name, u.email, u.registered_with_telegram,
                to_char(u.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
                u.role='admin' AS admin, u.sponsor_since IS NOT NULL AND
                    (u.sponsor_until IS NULL OR u.sponsor_until > statement_timestamp()) AS sponsor
            FROM sessions s JOIN users u ON u.id=s.user_id
            WHERE s.token_hash=$1::char(64) AND s.expires_at > statement_timestamp()
                AND (u.banned_at IS NULL OR u.banned_until <= statement_timestamp())
                AND (u.email_verified_at IS NOT NULL OR u.telegram_subject IS NOT NULL)
        "#).bind(hash).bind(cleanup).fetch_optional(pool).await.map_err(|_| Denied::Database)?;
        Ok(row.map(Self::from_row))
    }

    fn from_row(r: sqlx::postgres::PgRow) -> Self {
        Self {
            id: r.get("id"),
            admin: r.get("admin"),
            sponsor: r.get("sponsor"),
            display_name: r.get("display_name"),
            email: r.get("email"),
            telegram_registration: r.get("registered_with_telegram"),
            created_at: r.get("created_at"),
        }
    }

    pub async fn required(pool: &PgPool, headers: &HeaderMap) -> Result<Self, Denied> {
        Self::optional(pool, headers)
            .await?
            .ok_or(Denied::Anonymous)
    }

    pub fn require_admin(&self) -> Result<(), Denied> {
        self.admin.then_some(()).ok_or(Denied::AdminOnly)
    }

    pub(crate) fn public_user(self) -> Value {
        let mut user =
            json!({"displayName":self.display_name,"email":self.email,"createdAt":self.created_at});
        if self.telegram_registration {
            user["accountKey"] = self.id.into();
        }
        if self.admin {
            user["canManagePlaybackAds"] = true.into();
        }
        user
    }
}

async fn me(State(pool): State<PgPool>, headers: HeaderMap) -> Result<impl IntoResponse, Denied> {
    let user = Session::optional(&pool, &headers)
        .await?
        .map(Session::public_user);
    Ok((
        [(CACHE_CONTROL, "no-store")],
        response(StatusCode::OK, json!({"data":{"user":user}})),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_cookie_wins_and_only_url_safe_tokens_are_accepted() {
        let mut headers = HeaderMap::new();
        let token = "a".repeat(43);
        headers.insert(
            COOKIE,
            format!("other=1; yanemedia_session={token}")
                .parse()
                .unwrap(),
        );
        let expected = token_hash(&headers);
        assert!(expected.is_some());
        headers.insert(
            COOKIE,
            format!("yanemedia_session=\"%61{}\"", &token[1..])
                .parse()
                .unwrap(),
        );
        assert_eq!(token_hash(&headers), expected);
        for raw in [
            "",
            &token[1..],
            &format!("{token}a"),
            &format!("+{}", &token[1..]),
        ] {
            let mut duplicate = headers.clone();
            duplicate.insert(
                COOKIE,
                format!("yanemedia_session={raw}; yanemedia_session={token}")
                    .parse()
                    .unwrap(),
            );
            assert_eq!(token_hash(&duplicate), None);
        }
    }

    #[test]
    fn csrf_on_mutations() {
        let origin = HeaderValue::from_static("https://example.org");
        let mut h = HeaderMap::new();
        for method in [Method::GET, Method::HEAD, Method::OPTIONS] {
            assert_eq!(csrf(&method, &h, &origin), Ok(()));
        }
        for method in [Method::POST, Method::PUT, Method::PATCH, Method::DELETE] {
            let check = |headers: &HeaderMap| csrf(&method, headers, &origin);
            h.clear();
            assert_eq!(check(&h), Err(Denied::Csrf));
            h.insert("x-yanemedia-csrf", HeaderValue::from_static("1"));
            assert_eq!(check(&h), Ok(()));
            h.insert(ORIGIN, origin.clone());
            assert_eq!(check(&h), Ok(()));
            h.append(ORIGIN, origin.clone());
            assert_eq!(check(&h), Err(Denied::Csrf));
            h.insert(ORIGIN, HeaderValue::from_static("https://other.example"));
            assert_eq!(check(&h), Err(Denied::Csrf));
            h.remove(ORIGIN);
            h.insert("sec-fetch-site", HeaderValue::from_static("cross-site"));
            assert_eq!(check(&h), Err(Denied::Csrf));
        }
    }

    #[tokio::test]
    async fn database_failure_is_not_an_anonymous_session() {
        let pool = PgPool::connect_lazy("postgres://localhost").unwrap();
        pool.close().await;
        let mut headers = HeaderMap::new();
        headers.insert(
            COOKIE,
            format!("yanemedia_session={}", "x".repeat(43))
                .parse()
                .unwrap(),
        );
        let res = me(State(pool), headers).await.into_response();
        assert_eq!(res.status(), StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(res.headers()[CACHE_CONTROL], "no-store");
    }

    #[tokio::test]
    async fn anonymous_and_admin_checks() {
        let pool = PgPool::connect_lazy("postgres://localhost").unwrap();
        assert!(matches!(
            Session::required(&pool, &HeaderMap::new()).await,
            Err(Denied::Anonymous)
        ));
        let mut session = Session {
            id: "private".into(),
            admin: false,
            sponsor: true,
            display_name: "Name".into(),
            email: None,
            telegram_registration: false,
            created_at: "date".into(),
        };
        assert_eq!(session.require_admin(), Err(Denied::AdminOnly));
        session.admin = true;
        assert_eq!(session.require_admin(), Ok(()));
        assert_eq!(
            session.public_user(),
            json!({"displayName":"Name","createdAt":"date","email":null,"canManagePlaybackAds":true})
        );
    }
}
