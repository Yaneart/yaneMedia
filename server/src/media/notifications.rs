//! Contract pilot for notification preferences, inbox and delivery.
use super::friends::Hub;
use super::*;
use crate::auth::{self, Session};
use axum::{
    Extension, Router,
    extract::Request,
    http::{Method, StatusCode as S},
    response::{IntoResponse, Response},
    routing::{get, patch, put},
};
use catalog::http::response;
use sqlx::Row;

mod delivery;
mod inbox;
mod push;
mod scheduler;
use push::Push;

pub(super) struct Channels {
    push: Option<Push>,
    bot: Option<Arc<bot::Bot>>,
}

impl Channels {
    pub(super) fn load(bot: Option<Arc<bot::Bot>>) -> Self {
        Self {
            push: Push::load(),
            bot,
        }
    }
}

pub(super) fn router(
    origin: HeaderValue,
    hub: &Hub,
    app: &Arc<App>,
    workers: &mut bot::Workers,
) -> Router<Arc<App>> {
    scheduler::start(app.clone(), hub.clone(), workers);
    Router::new()
        .route("/api/v1/release-notifications", get(handle))
        .route(
            "/api/v1/release-notifications/read",
            axum::routing::post(handle),
        )
        .route(
            "/api/v1/release-notifications/{id}/read",
            axum::routing::post(handle),
        )
        .route(
            "/api/v1/release-notifications/clear",
            axum::routing::post(handle),
        )
        .route(
            "/api/v1/release-notifications/clear/{token}/undo",
            axum::routing::post(handle),
        )
        .route(
            "/api/v1/push-notifications/settings",
            get(handle).patch(handle),
        )
        .route("/api/v1/push-notifications/subscription", put(handle))
        .route(
            "/api/v1/release-notifications/settings",
            get(handle).patch(handle),
        )
        .route("/api/v1/release-notifications/channels", patch(handle))
        .layer(Extension(origin))
}

async fn handle(
    Extension(hub): Extension<Hub>,
    Extension(origin): Extension<HeaderValue>,
    req: Request,
) -> Result<Response, auth::Denied> {
    let user = Session::required(&hub.pool, req.headers()).await?;
    auth::csrf(req.method(), req.headers(), &origin)?;
    let read = matches!(*req.method(), Method::GET | Method::HEAD);
    let result =
        if req.method() == Method::POST || req.uri().path() == "/api/v1/release-notifications" {
            inbox::handle(&hub.pool, &user.id, req).await
        } else {
            settings(&hub, user, req, read).await
        }
        .unwrap_or_else(IntoResponse::into_response);
    Ok(if read {
        ([(CACHE_CONTROL, "private, no-store")], result).into_response()
    } else {
        result
    })
}

fn data(body: Value) -> Response {
    response(S::OK, json!({"data":body}))
}

async fn settings(hub: &Hub, user: Session, req: Request, read: bool) -> Result<Response, Problem> {
    let pool = &hub.pool;
    let push = req.uri().path().starts_with("/api/v1/push-");
    let subscribe = req.method() == Method::PUT;
    let channels = req.uri().path().ends_with("/channels");
    if push {
        return push_settings(hub, user, req, read, subscribe).await;
    }
    if !read {
        let (_, body) = match auth::json_body(req).await {
            Ok(v) => v,
            Err(r) => return Ok(r),
        };
        let enabled = body["enabled"].as_bool().ok_or(http::INVALID)?;
        if channels {
            let channel = body["channel"].as_str().ok_or(http::INVALID)?;
            if !matches!(
                channel.split_once('.'),
                Some((
                    "request" | "accept" | "reply" | "invite" | "join" | "release",
                    "site" | "push" | "telegram"
                ))
            ) {
                return Err(http::INVALID);
            }
            sqlx::query("update users set muted_notifications=case when $3 then array_remove(muted_notifications,$2::text)
                else array_append(array_remove(muted_notifications,$2::text),$2::text) end where id=$1::uuid")
                .bind(&user.id).bind(channel).bind(enabled).execute(pool).await?;
        } else {
            sqlx::query("update users set release_notifications_enabled=$2 where id=$1::uuid")
                .bind(&user.id)
                .bind(enabled)
                .execute(pool)
                .await?;
        }
    }
    let (enabled, muted): (bool, Vec<String>) = sqlx::query_as(
        "select release_notifications_enabled,muted_notifications from users where id=$1::uuid",
    )
    .bind(user.id)
    .fetch_optional(pool)
    .await?
    .ok_or(Problem::Missing)?;
    Ok(data(json!({"enabled":enabled,"muted":muted})))
}

async fn push_settings(
    hub: &Hub,
    user: Session,
    req: Request,
    read: bool,
    subscribe: bool,
) -> Result<Response, Problem> {
    let pool = &hub.pool;
    let hash = auth::token_hash(req.headers()).ok_or(http::INVALID)?;
    let key = auth::push_key(req.headers()).ok_or(http::INVALID)?;
    let public = hub.channels.push.as_ref().map(|p| p.public.as_str());
    if read {
        let row = sqlx::query(
            "select push_notifications_enabled enabled,
            exists(select from push_subscriptions where session_hash=$2 and vapid_public_key=$3) subscribed
            from users where id=$1::uuid",
        )
        .bind(&user.id).bind(hash).bind(public).fetch_one(pool).await?;
        let account = user.public_user();
        return Ok(data(
            json!({"enabled":row.get::<bool,_>("enabled"),"subscribed":row.get::<bool,_>("subscribed"),
            "accountKey":account.get("accountKey").unwrap_or(&account["email"]),"sessionKey":key,"publicKey":public}),
        ));
    }
    let (_, body) = match auth::json_body(req).await {
        Ok(v) => v,
        Err(r) => return Ok(r),
    };
    let enabled = body["enabled"].as_bool();
    if !subscribe && enabled.is_none() {
        return Err(http::INVALID);
    }

    let expected = body["sessionKey"]
        .as_str()
        .filter(|v| {
            v.len() == 64
                && v.bytes()
                    .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        })
        .ok_or(http::INVALID)?;
    let subscription = if subscribe {
        Some(push::Subscription::parse(&body)?)
    } else {
        None
    };
    if key != expected {
        return Err(Problem::Conflict("Conflict"));
    }
    let mut tx = pool.begin().await?;
    let owner = sqlx::query_scalar::<_, String>(
        "with locked as materialized (
            select user_id,expires_at from sessions where token_hash=$1 for update
        ) select user_id::text from locked where expires_at>clock_timestamp()",
    )
    .bind(&hash)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(Problem::Conflict("Conflict"))?;
    let result = if let Some(sub) = subscription {
        sub.save(
            &mut tx,
            &hash,
            public.ok_or(Problem::Unavailable("Service Unavailable"))?,
        )
        .await?;
        S::NO_CONTENT.into_response()
    } else {
        sqlx::query("update users set push_notifications_enabled=$2 where id=$1::uuid")
            .bind(owner)
            .bind(enabled)
            .execute(&mut *tx)
            .await?;
        data(json!({"enabled":enabled}))
    };
    tx.commit().await?;
    Ok(result)
}
