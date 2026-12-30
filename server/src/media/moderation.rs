use super::*;
use crate::auth::{self, Session, limits::Limits};
use axum::{
    Extension, Router,
    extract::{ConnectInfo, Path, Request, State},
    http::{Method, StatusCode as S},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use catalog::http::{error, response};
use sqlx::PgConnection;
use std::net::SocketAddr;

mod read;
mod write;

pub(super) fn router(origin: HeaderValue) -> Router<Arc<App>> {
    let mut router = Router::new();
    for (path, action) in [
        ("reports", "create"),
        ("admin/reviews/{id}/hide", "review_hide"),
        ("admin/reviews/{id}/restore", "review_restore"),
        ("admin/comments/{id}/hide", "comment_hide"),
        ("admin/comments/{id}/restore", "comment_restore"),
        ("admin/reports/{id}/resolve", "report_resolve"),
        ("admin/reports/{id}/reject", "report_reject"),
        ("admin/reports/{id}/hide-and-resolve", "combined"),
    ] {
        router = router.route(
            &format!("/api/v1/{path}"),
            post(handle).layer(Extension(action)),
        );
    }
    for path in [
        "admin/reports",
        "admin/hidden-publications",
        "admin/moderation-events",
        "moderation/inbox",
    ] {
        router = router.route(
            &format!("/api/v1/{path}"),
            get(handle).layer(Extension(path)),
        );
    }
    router
        .layer(Extension(Arc::new(Limits::new())))
        .layer(Extension(origin))
}

async fn handle(
    State(app): State<Arc<App>>,
    Extension(origin): Extension<HeaderValue>,
    Extension(limits): Extension<Arc<Limits>>,
    Extension(action): Extension<&'static str>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(keys): Path<Vec<String>>,
    req: Request,
) -> Result<Response, auth::Denied> {
    let user = Session::required(&app.pool, req.headers()).await?;
    let writing = req.method() == Method::POST;
    if writing {
        auth::csrf(req.method(), req.headers(), &origin)?;
    }
    if !user.admin && !matches!(action, "create" | "moderation/inbox") {
        return Ok(error(
            S::FORBIDDEN,
            "ACTION_FORBIDDEN",
            "Действие доступно только администратору",
        ));
    }
    if !writing {
        return Ok(read::list(
            &app.pool,
            &user.id,
            action,
            req.uri().query().unwrap_or_default(),
        )
        .await
        .unwrap_or_else(IntoResponse::into_response));
    }
    let headers = match limits.check(
        peer.ip(),
        req.headers(),
        action,
        if action == "create" { 5 } else { 30 },
    ) {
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
    let result = write::apply(
        &app.pool,
        &user.id,
        action,
        keys.first().map_or("", String::as_str),
        req,
    )
    .await;
    Ok((headers, result.unwrap_or_else(IntoResponse::into_response)).into_response())
}
