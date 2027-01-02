use super::*;
use crate::auth::{self, Session, limits::Limits};
use axum::{
    Extension, Router,
    extract::{Path, Request, State},
    http::{Method, StatusCode as S},
    response::{IntoResponse, Response},
    routing::get,
};
use catalog::http::{error, response};
pub(super) mod page;

pub(super) fn router(origin: HeaderValue) -> Router<Arc<App>> {
    Router::new()
        .route(
            "/api/v1/media/{locator}/rating",
            get(own).put(own).delete(own),
        )
        .route("/api/v1/media/{locator}/ratings/summary", get(summary))
        .route("/api/v1/profile/ratings", get(page::list))
        .layer(Extension(Arc::new(Limits::new())))
        .layer(Extension(origin))
}

fn data(value: Value) -> Response {
    response(S::OK, json!({"data":value}))
}

pub(super) async fn card(app: &App, key: String) -> Result<Value, Response> {
    if !http::valid_ref(&key) {
        return Err(http::INVALID.into_response());
    }
    match app
        .cards(&[key])
        .await
        .map(|mut cards| cards.pop().flatten())
    {
        Ok(Some(card)) => Ok(card),
        Ok(_) | Err(Problem::Missing | Problem::Bad(_)) => Err(error(
            S::NOT_FOUND,
            "MEDIA_NOT_FOUND",
            "Произведение не найдено",
        )),
        Err(e) => Err(e.into_response()),
    }
}

async fn own(
    State(app): State<Arc<App>>,
    Extension(origin): Extension<HeaderValue>,
    Extension(limits): Extension<Arc<Limits>>,
    Path(key): Path<String>,
    req: Request,
) -> Result<Response, auth::Denied> {
    let owner = Session::required(&app.pool, req.headers()).await?;
    auth::csrf(req.method(), req.headers(), &origin)?;
    let method = req.method().clone();
    let mut headers = HeaderMap::new();
    if matches!(method, Method::PUT | Method::DELETE) {
        let action = if method == Method::PUT {
            "put"
        } else {
            "delete"
        };
        headers = match limits.window(owner.id.clone(), action, 30, 60) {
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
    }
    let result = personal(&app, &owner.id, key, req)
        .await
        .unwrap_or_else(IntoResponse::into_response);
    Ok((headers, result).into_response())
}

async fn personal(app: &App, owner: &str, key: String, req: Request) -> Result<Response, Problem> {
    let delete = req.method() == Method::DELETE;
    let value = if req.method() == Method::PUT {
        let (_, body) = match auth::json_body(req).await {
            Ok(b) => b,
            Err(r) => return Ok(r),
        };
        if !body
            .as_object()
            .is_some_and(|o| o.len() == 1 && o.contains_key("value"))
        {
            return Err(Problem::Bad(
                "Укажите только разрешённые поля для изменения",
            ));
        }
        let v = body["value"]
            .as_f64()
            .filter(|x| x.fract() == 0. && (1.0..=10.).contains(x))
            .ok_or(http::INVALID)?;
        Some(v as i32)
    } else {
        None
    };
    let mut media = match card(app, key).await {
        Ok(m) => m,
        Err(r) => return Ok(r),
    };
    let mappings = stale(&app.pool, owner).await?;
    let mut tx = registry::begin_user_write(&app.pool, owner, mappings).await?;
    let target = current(&mut tx, &mut media).await?;
    if delete {
        sqlx::query("delete from ratings where user_id=$1::text::uuid and media_ref=$2")
            .bind(owner)
            .bind(target)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        return Ok(S::NO_CONTENT.into_response());
    }
    if let Some(v) = value {
        // Even an unchanged conflict locks the row until the response has been read.
        sqlx::query(
            "insert into ratings(user_id,media_ref,value) values($1::text::uuid,$2,$3)
          on conflict(user_id,media_ref) do update set value=excluded.value,updated_at=clock_timestamp()
          where ratings.value<>excluded.value",
        )
        .bind(owner)
        .bind(&target)
        .bind(v)
        .execute(&mut *tx)
        .await?;
    }
    let row = sqlx::query_as::<_, Row>(concat!(
        include_str!("ratings/select.sql"),
        " and media_ref=$2"
    ))
    .bind(owner)
    .bind(target)
    .fetch_optional(&mut *tx)
    .await?;
    tx.commit().await?;
    let rating = row.map(|r| dto(&r, media));
    Ok(data(if value.is_some() {
        rating.ok_or(Problem::Internal)?
    } else {
        json!({"rating":rating})
    }))
}

async fn stale(pool: &PgPool, owner: &str) -> Result<Vec<registry::MediaRefMapping>, Problem> {
    let rows = sqlx::query_as::<_, (String, String)>(
        "select r.media_ref,w.redirect_media_ref from ratings r
        join media_works w using(media_ref) where user_id=$1::text::uuid and w.redirect_media_ref is not null",
    )
    .bind(owner)
    .fetch_all(pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(
            |(source_media_ref, canonical_media_ref)| registry::MediaRefMapping {
                source_media_ref,
                canonical_media_ref,
            },
        )
        .collect())
}

// A global merge may have committed between card resolution and the shared lock.
pub(super) async fn current(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    media: &mut Value,
) -> Result<String, Problem> {
    let key = media["mediaRef"].as_str().ok_or(Problem::Internal)?;
    let target = registry::resolve_write_refs(tx, &[key]).await?.remove(0);
    if target != key {
        let slug: String = sqlx::query_scalar("select slug from media_works where media_ref=$1")
            .bind(&target)
            .fetch_one(&mut **tx)
            .await?;
        media["mediaRef"] = json!(target);
        media["slug"] = json!(slug);
    }
    Ok(target)
}

type Row = (String, i32, String, String);
fn dto((_, value, created, updated): &Row, media: Value) -> Value {
    json!({"media":media,"value":value,"createdAt":format!("{}Z",&created[..23]),"updatedAt":updated})
}

async fn summary(
    State(app): State<Arc<App>>,
    Path(key): Path<String>,
) -> Result<Response, Problem> {
    let mut media = match card(&app, key).await {
        Ok(m) => m,
        Err(r) => return Ok(r),
    };
    let mut tx = app.pool.begin().await?;
    sqlx::query("select pg_advisory_xact_lock_shared(725134,7)")
        .execute(&mut *tx)
        .await?;
    let target = current(&mut tx, &mut media).await?;
    let rows = sqlx::query_as::<_, (i32, i64)>(
        "select value,count(*) from ratings join users on users.id=user_id
        where media_ref=$1 and ratings_public group by value",
    )
    .bind(target)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    let mut distribution = serde_json::Map::new();
    for n in 1..=10 {
        distribution.insert(n.to_string(), json!(0));
    }
    let (mut total, mut count) = (0, 0);
    for (value, n) in rows {
        distribution.insert(value.to_string(), json!(n));
        count += n;
        total += i64::from(value) * n;
    }
    let average = if count == 0 {
        None
    } else {
        Some(total as f64 / count as f64)
    };
    Ok(data(
        json!({"average":average,"count":count,"distribution":distribution}),
    ))
}
