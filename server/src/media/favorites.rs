use super::*;
use crate::auth::{self, Session};
use axum::{
    Extension, Router,
    extract::{Path, Request, State},
    http::{Method, StatusCode},
    response::{IntoResponse, Response},
    routing::{delete, get},
};
use catalog::http::response;
use registry::MediaRefMapping;

pub(super) fn router(origin: HeaderValue) -> Router<Arc<App>> {
    Router::new()
        .route("/api/v1/favorites", get(handle).post(handle))
        .route("/api/v1/favorites/{mediaRef}", delete(handle))
        .layer(Extension(origin))
}

async fn handle(
    State(app): State<Arc<App>>,
    Extension(origin): Extension<HeaderValue>,
    path: Option<Path<String>>,
    req: Request,
) -> Result<Response, auth::Denied> {
    let owner = Session::required(&app.pool, req.headers()).await?;
    auth::csrf(req.method(), req.headers(), &origin)?;
    Ok(match favorites(&app, &owner.id, path, req).await {
        Ok(r) => r,
        Err(problem) => problem.into_response(),
    })
}

async fn favorites(
    app: &App,
    owner: &str,
    path: Option<Path<String>>,
    req: Request,
) -> Result<Response, Problem> {
    let add = req.method() == Method::POST;
    let keys = if add {
        let body = match auth::json_body(req).await {
            Ok((_, body)) => body,
            Err(r) => return Ok(r),
        };
        http::batch_refs(&body)?
    } else if let Some(Path(key)) = path {
        if !http::valid_ref(&key) {
            return Err(http::INVALID);
        }
        vec![key]
    } else {
        vec![]
    };
    let list = change(app, owner, keys, add).await?;
    Ok(response(StatusCode::OK, json!({"data":{"mediaRefs":list}})))
}

pub(super) async fn change(
    app: &App,
    owner: &str,
    keys: Vec<String>,
    add: bool,
) -> Result<Vec<String>, Problem> {
    let pool = &app.pool;
    let refs: Vec<_> = keys.iter().map(String::as_str).collect();
    let mut resolved = registry::resolve_refs(pool, &refs).await?;
    if add && resolved.len() != keys.len() {
        let missing: Vec<_> = keys
            .iter()
            .filter(|k| !resolved.contains_key(k.as_str()))
            .cloned()
            .collect();
        app.require_cards(&missing).await?;
        resolved = registry::resolve_refs(pool, &refs).await?;
        if resolved.len() != keys.len() {
            return Err(Problem::Missing);
        }
    }

    // Repair the owner's old keys before deleting by target or adding a batch.
    let stale = sqlx::query_as::<_, (String, String)>(
        "select f.media_ref,w.redirect_media_ref from favorites f
         join media_works w using(media_ref) where f.user_id=$1::text::uuid
         and w.redirect_media_ref is not null",
    )
    .bind(owner)
    .fetch_all(pool)
    .await?;
    let mappings = stale
        .into_iter()
        .chain(
            resolved
                .iter()
                .map(|(&key, target)| (key.to_owned(), target.clone())),
        )
        .map(|(source_media_ref, canonical_media_ref)| MediaRefMapping {
            source_media_ref,
            canonical_media_ref,
        })
        .collect();
    if refs.is_empty() {
        registry::canonicalize_user_media(pool, mappings, owner).await?;
    } else {
        let mut tx = registry::begin_user_write(pool, owner, mappings).await?;
        let targets: Vec<_> = refs
            .into_iter()
            .map(|key| resolved.get(key).map_or(key, String::as_str))
            .collect();
        let current = registry::resolve_write_refs(&mut tx, &targets).await?;
        let sql = if add {
            "insert into favorites(user_id,media_ref)
             select $1::text::uuid, ref from unnest($2::text[]) ref order by ref
             on conflict(user_id,media_ref) do nothing"
        } else {
            "delete from favorites where user_id=$1::text::uuid and media_ref=any($2::text[])"
        };
        sqlx::query(sql)
            .bind(owner)
            .bind(current)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
    }
    let list = sqlx::query_scalar::<_, String>(
        "select media_ref from favorites where user_id=$1::text::uuid order by added_at desc,media_ref",
    ).bind(owner).fetch_all(pool).await?;
    Ok(list)
}
