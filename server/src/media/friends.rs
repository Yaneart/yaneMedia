//! The pilot is built only with contract-friends until the socket and rooms move together.
use super::http::uuid;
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
mod rooms;
mod socket;
pub(super) use socket::Hub;

pub(super) fn router(origin: HeaderValue) -> Router<Arc<App>> {
    Router::new()
        .route(
            "/api/v1/rooms",
            get(handle).post(handle).layer(Extension("rooms")),
        )
        .route("/api/v1/rooms/{id}", get(handle).layer(Extension("state")))
        .route(
            "/api/v1/rooms/{id}/reconnect",
            post(handle).layer(Extension("reconnect")),
        )
        .route(
            "/api/v1/rooms/{id}/control",
            post(handle).layer(Extension("control")),
        )
        .route(
            "/api/v1/rooms/{id}/waiting",
            post(handle).layer(Extension("waiting")),
        )
        .route(
            "/api/v1/rooms/{id}/status",
            post(handle).layer(Extension("status")),
        )
        .route(
            "/api/v1/rooms/{id}/chat",
            get(handle).post(handle).layer(Extension("chat")),
        )
        .route(
            "/api/v1/rooms/{id}/reactions",
            post(handle).layer(Extension("reactions")),
        )
        .route(
            "/api/v1/rooms/{id}/playback",
            post(handle).layer(Extension("playback")),
        )
        .route(
            "/api/v1/rooms/{id}/leave",
            post(handle).layer(Extension("leave")),
        )
        .route(
            "/api/v1/rooms/{id}/end",
            post(handle).layer(Extension("end")),
        )
        .route(
            "/api/v1/rooms/requests",
            post(handle).layer(Extension("requests")),
        )
        .route(
            "/api/v1/rooms/requests/{id}/approve",
            post(handle).layer(Extension("approve")),
        )
        .route(
            "/api/v1/rooms/requests/{id}/reject",
            post(handle).layer(Extension("reject")),
        )
        .route(
            "/api/v1/rooms/{id}/invite",
            post(handle).layer(Extension("invite")),
        )
        .route(
            "/api/v1/rooms/{id}/link",
            post(handle).layer(Extension("link")),
        )
        .route(
            "/api/v1/rooms/{id}/revoke",
            post(handle).layer(Extension("revoke")),
        )
        .route(
            "/api/v1/rooms/{id}/decline",
            post(handle).layer(Extension("decline")),
        )
        .route(
            "/api/v1/rooms/{id}/join",
            post(handle).layer(Extension("join")),
        )
        .route("/api/v1/friends/live", get(socket::upgrade))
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

// Contract fixture only. Nest still handles friendship side effects and forwards refresh signals.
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
    Extension(hub): Extension<Hub>,
    Extension(op): Extension<&'static str>,
    Path(params): Path<Vec<String>>,
    req: Request,
) -> Result<Response, auth::Denied> {
    let owner = Session::required(&app.pool, req.headers()).await?;
    auth::csrf(req.method(), req.headers(), &origin)?;
    Ok(dispatch(&hub, &app.pool, &owner.id, op, params, req)
        .await
        .unwrap_or_else(IntoResponse::into_response))
}

async fn check_empty_command(req: Request) -> Result<(), Response> {
    // Web sends an empty POST. Nest still parses any supplied JSON before a mutation.
    let json = req
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(';').next())
        .is_some_and(|v| v.trim().eq_ignore_ascii_case("application/json"));
    if json {
        let Ok(bytes) = axum::body::to_bytes(req.into_body(), 102400).await else {
            return Err(error(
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
            return Err(Problem::Bad("Invalid request body").into_response());
        }
    }
    Ok(())
}

async fn dispatch(
    hub: &Hub,
    pool: &PgPool,
    id: &str,
    op: &str,
    params: Vec<String>,
    req: Request,
) -> Result<Response, Problem> {
    if matches!(
        op,
        "requests"
            | "approve"
            | "reject"
            | "invite"
            | "link"
            | "revoke"
            | "decline"
            | "join"
            | "rooms"
            | "state"
            | "reconnect"
            | "control"
            | "waiting"
            | "status"
            | "playback"
            | "chat"
            | "reactions"
            | "leave"
            | "end"
    ) {
        return rooms::handle(hub, id, op, params.first().map(String::as_str), req).await;
    }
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
        "directory" => return directory(hub, pool, id, param(&req, "handles")?).await,
        "inbox" => return inbox(pool, id).await,
        "change" => {
            let notice = param(&req, "notificationId")?;
            if let Err(response) = check_empty_command(req).await {
                return Ok(response);
            }
            return pair::change(hub, id, &peer, &params[1], notice).await;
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
    if clear {
        hub.clear(id);
    }
    live(json!({"refresh":[id],"clear":clear})).await?;
    if op != "read" {
        hub.changed(id, socket::Change::Visibility);
    }
    Ok(S::NO_CONTENT.into_response())
}

async fn directory(
    hub: &Hub,
    pool: &PgPool,
    id: &str,
    handles: Option<String>,
) -> Result<Response, Problem> {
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
    for (row, online, watching) in rows {
        let mut person: Value = serde_json::from_str(&row).map_err(|_| Problem::Internal)?;
        if person["status"] == "friends" {
            hub.describe(&mut person, online, watching);
        }
        people.push(person);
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
