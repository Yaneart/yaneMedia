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
        .route("/api/v1/history", get(handle).post(handle).delete(handle))
        .route("/api/v1/history/{mediaRef}", delete(handle))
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
    Ok(match history(&app, &owner.id, path, req).await {
        Ok(r) => r,
        Err(problem) => problem.into_response(),
    })
}

async fn history(
    app: &App,
    owner: &str,
    path: Option<Path<String>>,
    req: Request,
) -> Result<Response, Problem> {
    let pool = &app.pool;
    if req.method() == Method::DELETE && path.is_none() {
        Change::Clear.write(pool, owner, vec![]).await?;
        return Ok(response(StatusCode::OK, json!({"data":{"entries":[]}})));
    }
    let opening = req.method() == Method::POST;
    let key = if opening {
        let body = match auth::json_body(req).await {
            Ok((_, body)) => body,
            Err(r) => return Ok(r),
        };
        Some(body["mediaRef"].as_str().ok_or(http::INVALID)?.to_owned())
    } else {
        path.map(|Path(key)| key)
    };
    let mut target = None;
    if let Some(key) = key.as_deref() {
        if !http::valid_ref(key) {
            return Err(http::INVALID);
        }
        let mut resolved = registry::resolve_refs(pool, &[key]).await?;
        if opening && resolved.is_empty() {
            let result = app.resolve(&[key.to_owned()]).await;
            match result {
                Err(Problem::Unavailable(_)) => return Err(PROVIDERS),
                Err(e) => return Err(e),
                Ok(_) => (),
            }
            resolved = registry::resolve_refs(pool, &[key]).await?;
            if resolved.is_empty() {
                return Err(Problem::Missing);
            }
        }
        target = Some(resolved.shift_remove(key).unwrap_or_else(|| key.to_owned()));
    }

    // Repair old references before deletion and before taking the newest 100.
    let stale = sqlx::query_as::<_, (String, String)>(
        "select h.media_ref,w.redirect_media_ref from history_items h
         join media_works w using(media_ref) where h.user_id=$1::text::uuid
         and w.redirect_media_ref is not null",
    )
    .bind(owner)
    .fetch_all(pool)
    .await?;
    let mut mappings: Vec<_> = stale
        .into_iter()
        .map(|(source_media_ref, canonical_media_ref)| MediaRefMapping {
            source_media_ref,
            canonical_media_ref,
        })
        .collect();
    if let (Some(key), Some(target)) = (&key, &target) {
        mappings.push(MediaRefMapping {
            source_media_ref: key.clone(),
            canonical_media_ref: target.clone(),
        });
    }
    if let Some(key) = target.as_deref() {
        let change = if opening {
            Change::Open(key)
        } else {
            Change::Remove(key)
        };
        change.write(pool, owner, mappings).await?;
    } else {
        registry::canonicalize_user_media(pool, mappings, owner).await?;
    }
    let entries = sqlx::query_as::<_, (String, String)>(
        r#"
        select media_ref,
            to_char(opened_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        from history_items where user_id=$1::text::uuid
        order by opened_at desc, media_ref limit 100"#,
    )
    .bind(owner)
    .fetch_all(pool)
    .await?;
    let entries: Vec<_> = entries
        .into_iter()
        .map(|(key, date)| json!({"mediaRef":key,"openedAt":date}))
        .collect();
    Ok(response(
        StatusCode::OK,
        json!({"data":{"entries":entries}}),
    ))
}

pub(crate) enum Change<'a> {
    Open(&'a str),
    Remove(&'a str),
    Clear,
}

impl Change<'_> {
    pub(crate) async fn write(
        self,
        pool: &PgPool,
        owner: &str,
        mappings: Vec<MediaRefMapping>,
    ) -> Result<(), RegistryError> {
        let mut tx = registry::begin_user_write(pool, owner, mappings).await?;
        let mut query = match self {
            Self::Clear => sqlx::query("delete from history_items where user_id=$1::text::uuid"),
            Self::Remove(_) => sqlx::query("delete from history_items where user_id=$1::text::uuid and media_ref=$2"),
            Self::Open(_) => sqlx::query("insert into history_items(user_id,media_ref,opened_at) values($1::text::uuid,$2,clock_timestamp())
                on conflict(user_id,media_ref) do update set opened_at=greatest(history_items.opened_at,clock_timestamp())"),
        }.bind(owner);
        if let Self::Open(key) | Self::Remove(key) = self {
            let refs = registry::resolve_write_refs(&mut tx, &[key]).await?;
            query = query.bind(
                refs.into_iter()
                    .next()
                    .ok_or(RegistryError::MissingTarget)?,
            );
        }
        query.execute(&mut *tx).await?;
        tx.commit().await?;
        Ok(())
    }
}
