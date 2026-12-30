//! HTTP pilot. Reply delivery still belongs to Nest until B07-11.
use super::*;
use crate::auth::{self, Session, limits::Limits};
use axum::{
    Extension, Router,
    extract::{ConnectInfo, Path, Request, State},
    http::{Method, StatusCode as S},
    response::{IntoResponse, Response},
    routing::{get, patch, post},
};
use catalog::http::{error, response};
use sqlx::{Row, postgres::PgRow};
use std::{net::SocketAddr, sync::LazyLock};

// Keep table names and projections static. Only bind values from the request.
macro_rules! comment_sql {
    ($thread:expr, $prefix:literal, $suffix:literal) => {
        match $thread {
            Review => concat!($prefix, "review_comments", $suffix),
            Media => concat!($prefix, "media_comments", $suffix),
        }
    };
}
macro_rules! select_comment {
    ($table:literal,$parent:literal,$condition:expr) => {
        concat!(
            include_str!("select.sql"),
            $parent,
            " as parent from ",
            $table,
            " c left join users u on u.id=c.user_id where ",
            $condition
        )
    };
}
mod page;
mod replies;
mod write;

#[derive(Clone, Copy)]
enum Thread {
    Review,
    Media,
}
use Thread::*;

impl Thread {
    fn missing(self) -> Response {
        match self {
            Review => reviews::missing(),
            Media => error(S::NOT_FOUND, "MEDIA_NOT_FOUND", "Произведение не найдено"),
        }
    }
    fn valid(self, key: &str) -> bool {
        match self {
            Review => reviews::valid_id(key),
            Media => {
                key.starts_with("work_")
                    && !key.bytes().any(|b| b.is_ascii_uppercase())
                    && http::valid_ref(key)
            }
        }
    }
}

pub(super) fn router(origin: HeaderValue) -> Router<Arc<App>> {
    Router::new()
        .route(
            "/api/v1/reviews/{id}/comments",
            get(handle).post(handle).layer(Extension(Review)),
        )
        .route(
            "/api/v1/media/{locator}/comments",
            get(handle).post(handle).layer(Extension(Media)),
        )
        .route(
            "/api/v1/comments/{id}",
            patch(handle).delete(handle).layer(Extension(Review)),
        )
        .route(
            "/api/v1/media-comments/{id}",
            patch(handle).delete(handle).layer(Extension(Media)),
        )
        .route(
            "/api/v1/media-comments/notifications/replies",
            get(replies::handle),
        )
        .route(
            "/api/v1/media-comments/notifications/replies/read",
            post(replies::handle),
        )
        .route(
            "/api/v1/media-comments/notifications/replies/{id}/read",
            post(replies::handle),
        )
        .layer(Extension(Arc::new(Limits::new())))
        .layer(Extension(origin))
}

fn valid_comment(key: &str, thread: Thread) -> bool {
    static ID: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(
            r"^comment_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
        )
        .unwrap()
    });
    match thread {
        Media => key.strip_prefix("media_").is_some_and(|k| ID.is_match(k)),
        Review => ID.is_match(key),
    }
}

async fn handle(
    State(app): State<Arc<App>>,
    Extension(origin): Extension<HeaderValue>,
    Extension(limits): Extension<Arc<Limits>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Extension(thread): Extension<Thread>,
    Path(key): Path<String>,
    req: Request,
) -> Result<Response, auth::Denied> {
    if matches!(*req.method(), Method::GET | Method::HEAD) {
        let viewer = Session::optional(&app.pool, req.headers()).await?;
        return Ok(page::list(
            &app.pool,
            viewer.as_ref(),
            thread,
            &key,
            req.uri().query().unwrap_or_default(),
        )
        .await
        .unwrap_or_else(IntoResponse::into_response));
    }
    let user = Session::required(&app.pool, req.headers()).await?;
    auth::csrf(req.method(), req.headers(), &origin)?;
    let bucket = match (thread, req.method()) {
        (Review, &Method::POST) => "review-create",
        (Review, &Method::PATCH) => "review-update",
        (Review, _) => "review-delete",
        (Media, &Method::POST) => "media-create",
        (Media, &Method::PATCH) => "media-update",
        (Media, _) => "media-delete",
    };
    let headers = match limits.check(peer.ip(), req.headers(), bucket, 10) {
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
    let res = write::apply(&app.pool, &user, thread, &key, req)
        .await
        .unwrap_or_else(IntoResponse::into_response);
    Ok((headers, res).into_response())
}

fn dto(r: &PgRow, thread: Thread, viewer: Option<&Session>) -> Value {
    let deleted = r.get::<bool, _>("deleted");
    let owner = !deleted && viewer.is_some_and(|u| Some(u.id.as_str()) == r.get("user_id"));
    let mut value = json!({
        "commentId": r.get::<&str,_>("comment_id"),
        "author": publication::author(r,deleted),
        "body": if deleted {""} else {r.get::<&str,_>("body")},
        "createdAt": r.get::<&str,_>("created"),
        "updatedAt": r.get::<&str,_>("updated"),
        "viewerActions": {
            "canEdit": owner,
            "canDelete": owner,
            "canReport": !deleted && viewer.is_some() && !owner,
            "canModerate": !deleted && viewer.is_some_and(|u|u.admin)
        }
    });
    if matches!(thread, Media) {
        value["parentCommentId"] = json!(r.get::<Option<&str>, _>("parent"));
        value["deleted"] = json!(deleted);
        value["viewerActions"]["canReply"] = json!(!deleted && viewer.is_some());
    }
    value
}
