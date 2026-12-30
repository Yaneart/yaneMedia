//! Guest routes always use public projections, including for the owner.
use super::*;
use crate::auth::{handle_format, limits::Limits, normalize_handle};
use axum::{
    Extension, Router,
    extract::{ConnectInfo, Path, Request, State},
    http::StatusCode as S,
    response::{IntoResponse, Response},
    routing::get,
};
use catalog::http::{error, response};
use std::net::SocketAddr;

pub(super) fn router() -> Router<Arc<App>> {
    Router::new()
        .route("/api/v1/profiles", get(handle).layer(Extension("search")))
        .route(
            "/api/v1/profiles/{handle}",
            get(handle).layer(Extension("profile")),
        )
        .route(
            "/api/v1/profiles/{handle}/favorites",
            get(handle).layer(Extension("favorites")),
        )
        .route(
            "/api/v1/profiles/{handle}/ratings",
            get(handle).layer(Extension("ratings")),
        )
        .layer(Extension(Arc::new(Limits::new())))
}

pub(super) fn missing() -> Response {
    error(
        S::NOT_FOUND,
        "PROFILE_NOT_FOUND",
        "Публичный профиль не найден",
    )
}

async fn handle(
    State(app): State<Arc<App>>,
    Extension(limits): Extension<Arc<Limits>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Extension(action): Extension<&'static str>,
    Path(params): Path<Vec<String>>,
    req: Request,
) -> Response {
    let headers = match limits.check(peer.ip(), req.headers(), action, 60) {
        Ok(headers) => headers,
        Err(seconds) => {
            return (
                [(RETRY_AFTER, seconds.to_string())],
                error(
                    S::TOO_MANY_REQUESTS,
                    "RATE_LIMITED",
                    "ThrottlerException: Too Many Requests",
                ),
            )
                .into_response();
        }
    };
    let query = req.uri().query().unwrap_or_default();
    let result = match (action, params.first().and_then(|p| normalize_handle(p))) {
        ("search", _) => search(&app.pool, query, false).await,
        ("profile", Some(name)) => read(&app.pool, &name).await,
        (_, Some(name)) => ratings::page::public(&app, action, &name, query).await,
        _ => Ok(missing()),
    };
    (headers, result.unwrap_or_else(IntoResponse::into_response)).into_response()
}

async fn read(pool: &PgPool, name: &str) -> Result<Response, Problem> {
    let Some(row) = sqlx::query_scalar::<_, String>(include_str!("profiles/read.sql"))
        .bind(name)
        .fetch_optional(pool)
        .await?
    else {
        return Ok(missing());
    };
    let profile: Value = serde_json::from_str(&row).map_err(|_| Problem::Internal)?;
    Ok((
        [(CONTENT_LOCATION, format!("/api/v1/profiles/{name}"))],
        response(S::OK, json!({"data":profile})),
    )
        .into_response())
}

pub(super) async fn search(pool: &PgPool, query: &str, admin: bool) -> Result<Response, Problem> {
    let mut terms = vec![];
    for (key, v) in url::form_urlencoded::parse(query.as_bytes()) {
        if key != "q" {
            return Err(Problem::Bad("Укажите только разрешённые параметры запроса"));
        }
        terms.push(v);
    }
    let empty = || response(S::OK, json!({"data":[]}));
    let [raw] = terms.as_slice() else {
        return Ok(empty());
    };
    let term = raw
        .split(|c: char| c == '\u{feff}' || c.is_whitespace() && c != '\u{85}')
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let handle_only = term.starts_with('@');
    let prefix = term.strip_prefix('@').unwrap_or(&term).to_lowercase();
    let valid = handle_format(&prefix);
    if (handle_only && !valid)
        || (!handle_only && !(2..=50).contains(&term.chars().count()))
        || term.contains('\0')
    {
        return Ok(empty());
    }
    let sql = if admin {
        concat!(
            "select ",
            include_str!("moderation/summary.sql"),
            "::text ",
            include_str!("profiles/search.sql")
        )
    } else {
        concat!("select jsonb_build_object('handle',handle,'displayName',display_name,'isAdmin',role='admin',
        'avatarUrl','/api/v1/profile-assets/avatar_' || avatar_asset_id || '.webp')::text ",include_str!("profiles/search.sql"))
    };
    let rows = sqlx::query_scalar::<_, String>(sql)
        .bind(valid.then_some(prefix))
        .bind((!handle_only).then_some(term))
        .fetch_all(pool)
        .await?;
    let items = rows
        .iter()
        .map(|s| serde_json::from_str::<Value>(s))
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| Problem::Internal)?;
    Ok(response(S::OK, json!({"data":items})))
}
