use super::*;
use crate::auth::{self, Session, limits::Limits};
use axum::{
    Extension, Router,
    extract::{ConnectInfo, Path, Request, State},
    http::{Method, StatusCode as S},
    response::{IntoResponse, Response},
    routing::get,
};
use catalog::http::{error, response};
use sqlx::{Row, postgres::PgRow};
use std::{net::SocketAddr, sync::LazyLock};

mod page;
mod write;

pub(super) fn router(origin: HeaderValue) -> Router<Arc<App>> {
    Router::new()
        .route(
            "/api/v1/media/{locator}/reviews",
            get(handle).post(handle).layer(Extension("media")),
        )
        .route(
            "/api/v1/reviews/{id}",
            get(handle)
                .patch(handle)
                .delete(handle)
                .layer(Extension("detail")),
        )
        .route(
            "/api/v1/reviews/{id}/content",
            get(handle).layer(Extension("content")),
        )
        .route(
            "/api/v1/profiles/{handle}/reviews",
            get(handle).layer(Extension("profile")),
        )
        .route(
            "/api/v1/profile/reviews",
            get(handle).layer(Extension("own")),
        )
        .route(
            "/api/v1/profile/reviews/media/{locator}",
            get(handle).layer(Extension("own-media")),
        )
        .route(
            "/api/v1/profile/reviews/{id}",
            get(handle).layer(Extension("own-detail")),
        )
        .layer(Extension(Arc::new(Limits::new())))
        .layer(Extension(origin))
}

async fn handle(
    State(app): State<Arc<App>>,
    Extension(origin): Extension<HeaderValue>,
    Extension(limits): Extension<Arc<Limits>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Extension(op): Extension<&'static str>,
    Path(params): Path<Vec<String>>,
    req: Request,
) -> Result<Response, auth::Denied> {
    let write = !matches!(*req.method(), Method::GET | Method::HEAD);
    let viewer = if write || op.starts_with("own") {
        let session = Session::required(&app.pool, req.headers()).await?;
        auth::csrf(req.method(), req.headers(), &origin)?;
        Some(session)
    } else if op == "content" {
        None
    } else {
        Session::optional(&app.pool, req.headers()).await?
    };
    let limit = if write {
        let ip = limits.client(peer.ip(), req.headers()).to_string();
        let (action, ttl) = match *req.method() {
            Method::POST => ("create", 600),
            Method::PATCH => ("update", 60),
            _ => ("delete", 60),
        };
        limits.window(ip, action, 10, ttl)
    } else if op == "profile" {
        limits.check(peer.ip(), req.headers(), "profile", 60)
    } else {
        Ok(HeaderMap::new())
    };
    let headers = match limit {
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
    let key = params.first().map_or("", String::as_str);
    let result = if matches!(op, "detail" | "own-detail" | "content") && !valid_id(key) {
        Err(http::INVALID)
    } else if write {
        write::apply(&app, viewer.as_ref().unwrap(), key, req).await
    } else if matches!(op, "media" | "profile" | "own") {
        page::list(
            &app,
            viewer.as_ref(),
            op,
            key,
            req.uri().query().unwrap_or_default(),
        )
        .await
    } else {
        read(&app, viewer.as_ref(), op, key).await
    };
    let mut res = result.unwrap_or_else(IntoResponse::into_response);
    if op == "content" || op.starts_with("own-") {
        res.headers_mut()
            .insert(CACHE_CONTROL, HeaderValue::from_static("private, no-store"));
    }
    Ok((headers, res).into_response())
}

fn valid_id(id: &str) -> bool {
    static ID: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(
            r"^review_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
        )
        .unwrap()
    });
    ID.is_match(id)
}

fn missing() -> Response {
    error(S::NOT_FOUND, "REVIEW_NOT_FOUND", "Рецензия не найдена")
}
fn data(value: Value) -> Response {
    response(S::OK, json!({"data":value}))
}

async fn read(
    app: &App,
    viewer: Option<&Session>,
    op: &str,
    key: &str,
) -> Result<Response, Problem> {
    if op == "content" {
        let body = sqlx::query_scalar::<_, String>(
            "select body from reviews where review_id=$1 and deleted_at is null and publication_state='published'",
        ).bind(key).fetch_optional(&app.pool).await?;
        return Ok(body.map_or_else(missing, |body| data(json!({"body":body}))));
    }
    let own = op != "detail";
    let by_media = op == "own-media";
    let owner = viewer.map(|u| &u.id);
    let locator = if by_media {
        key.to_owned()
    } else {
        let Some(locator) = sqlx::query_scalar::<_, String>(
            "select media_ref from reviews where review_id=$1 and deleted_at is null
            and case when $2 then user_id=$3::text::uuid else publication_state='published' end",
        )
        .bind(key)
        .bind(own)
        .bind(owner)
        .fetch_optional(&app.pool)
        .await?
        else {
            return Ok(missing());
        };
        locator
    };
    let media = match ratings::card(app, locator).await {
        Ok(m) => m,
        Err(r) => return Ok(r),
    };
    // Registration of aliases while loading the card may have retired this ID.
    let row = if by_media {
        sqlx::query(concat!(
            include_str!("reviews/select.sql"),
            " where r.media_ref=$1 and r.user_id=$2::text::uuid and r.deleted_at is null"
        ))
        .bind(media["mediaRef"].as_str().ok_or(Problem::Internal)?)
        .bind(owner)
        .fetch_optional(&app.pool)
        .await?
    } else {
        sqlx::query(concat!(
            include_str!("reviews/select.sql"),
            " where r.review_id=$1 and r.deleted_at is null and
            case when $2 then r.user_id=$3::text::uuid else r.publication_state='published' end"
        ))
        .bind(key)
        .bind(own)
        .bind(owner)
        .fetch_optional(&app.pool)
        .await?
    };
    let Some(row) = row else {
        return Ok(if by_media {
            data(json!({"review":null}))
        } else {
            missing()
        });
    };
    let detail = dto(&row, media, viewer, own, false);
    Ok(data(if by_media {
        json!({"review":detail})
    } else {
        detail
    }))
}

fn dto(r: &PgRow, media: Value, viewer: Option<&Session>, own: bool, summary: bool) -> Value {
    let owner = viewer.is_some_and(|u| Some(u.id.as_str()) == r.get::<Option<&str>, _>("user_id"));
    let published = r.get::<bool, _>("published");
    let spoiler = r.get::<bool, _>("is_spoiler");
    let hidden = spoiler && (!own || summary);
    let author = match r.get::<Option<&str>, _>("handle") {
        Some(handle) => json!({
            "state": "active",
            "user": {
                "handle": handle,
                "displayName": r.get::<&str,_>("display_name"),
                "isAdmin": r.get::<bool,_>("admin"),
                "avatarUrl": r.get::<Option<&str>,_>("avatar")
                    .map(|id| format!("/api/v1/profile-assets/avatar_{id}.webp"))
            }
        }),
        None => json!({"state":"deleted","label":"Удалённый пользователь"}),
    };
    let mut item = json!({
        "reviewId": r.get::<&str,_>("review_id"),
        "media": media,
        "author": author,
        "title": r.get::<&str,_>("title"),
        "isSpoiler": spoiler,
        "rating": r.get::<Option<i32>,_>("rating"),
        "commentCount": r.get::<i64,_>("comments"),
        "createdAt": r.get::<&str,_>("created"),
        "updatedAt": r.get::<&str,_>("updated"),
        "viewerActions": {
            "canEdit": owner,
            "canDelete": owner,
            "canReport": viewer.is_some() && !owner,
            "canModerate": viewer.is_some_and(|u| u.admin),
            "canComment": viewer.is_some() && published
        },
        "bodyState": if hidden {"spoiler-hidden"} else if summary {"excerpt"} else {"visible"}
    });
    let body = r.get::<&str, _>("body");
    item[if summary { "excerpt" } else { "body" }] = if hidden {
        Value::Null
    } else if summary {
        json!(body.chars().take(280).collect::<String>())
    } else {
        json!(body)
    };
    if own {
        item["publicationState"] = json!(if published {
            "published"
        } else {
            "moderation-hidden"
        });
    }
    item
}
