//! The pilot is built only with contract-friends until the socket and rooms move together.
use super::*;
use crate::auth::{self, Session};
use axum::{
    Extension, Router,
    extract::{Path, Request, State},
    http::{Method, StatusCode as S},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use catalog::http::{error, response};
use regex::Regex;
use std::sync::LazyLock;

mod pair;

pub(super) fn router(origin: HeaderValue) -> Router<Arc<App>> {
    Router::new()
        .route("/api/v1/friends", get(handle).layer(Extension("list")))
        .route(
            "/api/v1/friends/directory",
            get(handle).layer(Extension("directory")),
        )
        .route(
            "/api/v1/friends/inbox",
            get(handle).layer(Extension("inbox")),
        )
        .route(
            "/api/v1/friends/visibility",
            post(handle).layer(Extension("visibility")),
        )
        .route(
            "/api/v1/friends/watching",
            post(handle).layer(Extension("watching")),
        )
        .route(
            "/api/v1/friends/read",
            post(handle).layer(Extension("read")),
        )
        .route(
            "/api/v1/friends/{peer}/{action}",
            post(handle).layer(Extension("change")),
        )
        .route(
            "/api/v1/rooms/watchlist/{peer}",
            get(handle).post(handle).layer(Extension("watchlist")),
        )
        .layer(Extension(origin))
}

// Contract fixture only. One Nest process owns all live state, including room revocation.
async fn live(event: Value) -> Result<Value, Problem> {
    static CLIENT: LazyLock<reqwest::Client> = LazyLock::new(reqwest::Client::new);
    let bytes = CLIENT
        .post("http://127.0.0.1:3301")
        .timeout(std::time::Duration::from_secs(2))
        .body(event.to_string())
        .send()
        .await
        .map_err(|_| Problem::Internal)?
        .error_for_status()
        .map_err(|_| Problem::Internal)?
        .bytes()
        .await
        .map_err(|_| Problem::Internal)?;
    serde_json::from_slice(&bytes).map_err(|_| Problem::Internal)
}

fn data(value: Value) -> Response {
    response(S::OK, json!({"data":value}))
}

fn uuid(s: &str) -> bool {
    static UUID: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"(?i-u)^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$",
        )
        .unwrap()
    });
    UUID.is_match(s)
        || s == "00000000-0000-0000-0000-000000000000"
        || s.eq_ignore_ascii_case("ffffffff-ffff-ffff-ffff-ffffffffffff")
}

fn param(req: &Request, key: &str) -> Result<Option<String>, Problem> {
    let mut found = None;
    for (k, v) in url::form_urlencoded::parse(req.uri().query().unwrap_or_default().as_bytes()) {
        if k == key && found.replace(v.into_owned()).is_some() {
            return Err(http::INVALID);
        }
    }
    Ok(found)
}

async fn handle(
    State(app): State<Arc<App>>,
    Extension(origin): Extension<HeaderValue>,
    Extension(op): Extension<&'static str>,
    Path(params): Path<Vec<String>>,
    req: Request,
) -> Result<Response, auth::Denied> {
    let owner = Session::required(&app.pool, req.headers()).await?;
    auth::csrf(req.method(), req.headers(), &origin)?;
    Ok(dispatch(&app.pool, &owner.id, op, params, req)
        .await
        .unwrap_or_else(IntoResponse::into_response))
}

async fn dispatch(
    pool: &PgPool,
    id: &str,
    op: &str,
    params: Vec<String>,
    req: Request,
) -> Result<Response, Problem> {
    let peer = params
        .first()
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    match op {
        "list" => {
            let sql = concat!(
                "select peer::text,status from (",
                include_str!("friends/links.sql"),
                ") links"
            );
            let rows = sqlx::query_as::<_, (String, String)>(sql)
                .bind(id)
                .fetch_all(pool)
                .await?;
            let links: Vec<_> = rows
                .into_iter()
                .map(|(peer, status)| json!({"userId":peer,"status":status}))
                .collect();
            return Ok(data(json!({"relationships":links})));
        }
        "directory" => return directory(pool, id, param(&req, "handles")?).await,
        "inbox" => return inbox(pool, id).await,
        "change" => {
            let notice = param(&req, "notificationId")?;
            // Web sends an empty POST. Nest still parses any supplied JSON before a mutation.
            let json = req
                .headers()
                .get(CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.split(';').next())
                .is_some_and(|v| v.trim().eq_ignore_ascii_case("application/json"));
            if json {
                let Ok(bytes) = axum::body::to_bytes(req.into_body(), 102400).await else {
                    return Ok(error(
                        S::PAYLOAD_TOO_LARGE,
                        "PAYLOAD_TOO_LARGE",
                        "Payload too large",
                    ));
                };
                if !bytes.is_empty()
                    && !matches!(
                        serde_json::from_slice::<Value>(&bytes),
                        Ok(Value::Array(_) | Value::Object(_))
                    )
                {
                    return Err(Problem::Bad("Invalid request body"));
                }
            }
            return pair::change(pool, id, &peer, &params[1], notice).await;
        }
        "watchlist" => {
            static PEER: LazyLock<Regex> = LazyLock::new(|| {
                Regex::new("^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$").unwrap()
            });
            if !PEER.is_match(&peer) {
                return Err(Problem::Bad("Validation failed (uuid is expected)"));
            }
            if req.method() != Method::POST {
                return pair::watchlist(pool, id, &peer, None).await;
            }
        }
        _ => {}
    }
    let (_, body) = match auth::json_body(req).await {
        Ok(v) => v,
        Err(r) => return Ok(r),
    };
    if op == "watchlist" {
        return pair::watchlist(pool, id, &peer, Some(body)).await;
    }
    let mut clear = false;
    if op == "read" {
        let ids: Vec<String> =
            serde_json::from_value(body["ids"].clone()).map_err(|_| http::INVALID)?;
        if !ids.iter().all(|s| uuid(s) && s.as_bytes()[14] == b'4') {
            return Err(http::INVALID);
        }
        sqlx::query(
            "update friendships set notification_read=true where notification_id=any($2::text[]::uuid[])
            and ((recipient_id=$1::uuid and accepted_at is null)
              or (requester_id=$1::uuid and accepted_at is not null))",
        )
        .bind(id)
        .bind(ids)
        .execute(pool)
        .await?;
    } else {
        let visible = body["visible"].as_bool().ok_or(http::INVALID)?;
        let sql = match (op, visible) {
            ("visibility", true) => "delete from hidden_presence where user_id=$1::uuid",
            ("visibility", false) => {
                "insert into hidden_presence(user_id) values($1::uuid) on conflict do nothing"
            }
            (_, true) => {
                "insert into shared_watching(user_id) values($1::uuid) on conflict do nothing"
            }
            (_, false) => "delete from shared_watching where user_id=$1::uuid",
        };
        let n = sqlx::query(sql)
            .bind(id)
            .execute(pool)
            .await?
            .rows_affected();
        clear = op == "watching" && (!visible || n > 0);
    }
    live(json!({"refresh":[id],"presence":op!="read","clear":clear})).await?;
    Ok(S::NO_CONTENT.into_response())
}

async fn directory(pool: &PgPool, id: &str, handles: Option<String>) -> Result<Response, Problem> {
    static HANDLES: LazyLock<Regex> =
        LazyLock::new(|| Regex::new("^[a-z0-9_]{3,30}(,[a-z0-9_]{3,30}){0,19}$").unwrap());
    if handles.as_ref().is_some_and(|s| !HANDLES.is_match(s)) {
        return Err(http::INVALID);
    }
    let sql = concat!("with links as (",include_str!("friends/links.sql"),")
        select json_build_object('userId',u.id,'handle',u.handle,'displayName',u.display_name,
            'avatarUrl','/api/v1/profile-assets/avatar_'||u.avatar_asset_id||'.webp','isAdmin',u.role='admin',
            'status',coalesce(l.status,case when b.blocker_id is null then 'none' else 'unavailable' end))::text,
            h.user_id is null,s.user_id is not null
        from users u left join links l on l.peer=u.id
        left join user_blocks b on b.blocker_id=u.id and b.blocked_id=$1::uuid
        left join hidden_presence h on h.user_id=u.id left join shared_watching s on s.user_id=u.id
        where case when $2::text is null then l.peer is not null else u.id<>$1::uuid and u.handle=any(string_to_array($2,',')) end
        order by u.display_name,u.handle");
    let rows = sqlx::query_as::<_, (String, bool, bool)>(sql)
        .bind(id)
        .bind(handles)
        .fetch_all(pool)
        .await?;
    let mut people = Vec::new();
    let mut lookup = Vec::new();
    for (row, online, watching) in rows {
        let person: Value = serde_json::from_str(&row).map_err(|_| Problem::Internal)?;
        if person["status"] == "friends" && (online || watching) {
            lookup.push(json!({"id":person["userId"],"online":online,"watching":watching}));
        }
        people.push(person);
    }
    if !lookup.is_empty() {
        let states = live(json!({"op":"presence","lookup":lookup})).await?;
        for person in &mut people {
            let state = &states[person["userId"].as_str().unwrap()];
            for key in ["online", "watching", "watchId"] {
                if !state[key].is_null() {
                    person[key] = state[key].clone();
                }
            }
        }
    }
    Ok(data(Value::Array(people)))
}

async fn inbox(pool: &PgPool, id: &str) -> Result<Response, Problem> {
    let row: String = sqlx::query_scalar(include_str!("friends/inbox.sql"))
        .bind(id)
        .fetch_one(pool)
        .await?;
    Ok(data(
        serde_json::from_str(&row).map_err(|_| Problem::Internal)?,
    ))
}
