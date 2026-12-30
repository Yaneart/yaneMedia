use super::*;
use crate::auth::{self, Session};
use axum::{
    Extension, Router,
    extract::{Path, Request, State},
    http::{Method, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, put},
};
use catalog::http::response;
use registry::MediaRefMapping;

pub(super) fn router(origin: HeaderValue) -> Router<Arc<App>> {
    Router::new()
        .route("/api/v1/continue-watching", get(handle))
        .route(
            "/api/v1/continue-watching/{mediaRef}",
            put(handle).delete(handle),
        )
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
    Ok(match watching(&app, &owner.id, path, req).await {
        Ok(r) => r,
        Err(problem) => problem.into_response(),
    })
}

struct Progress<'a> {
    source: &'a str,
    season: Option<i32>,
    episode: Option<i32>,
    absolute: Option<i32>,
    position: f64,
    duration: Option<f64>,
}

fn progress(body: &Value) -> Result<Progress<'_>, Problem> {
    let source = body["sourceRef"]
        .as_str()
        .filter(|s| (1..=512).contains(&s.encode_utf16().count()) && !s.contains('\0'))
        .ok_or(http::INVALID)?;
    let number = |v: &Value| v.as_f64().filter(|x| *x >= 0.).ok_or(http::INVALID);
    let index = |v: &Value| {
        let x = number(v)?;
        if x.fract() != 0. || x > i32::MAX as f64 {
            return Err(http::INVALID);
        }
        Ok(x as i32)
    };
    let ep = body.get("episode").ok_or(http::INVALID)?;
    let optional = |v: &Value| (!v.is_null()).then(|| index(v)).transpose();
    let duration = body.get("durationSeconds").ok_or(http::INVALID)?;
    let duration = (!duration.is_null())
        .then(|| number(duration))
        .transpose()?;
    let position = number(&body["positionSeconds"])?;
    Ok(Progress {
        source,
        season: optional(&ep["seasonNumber"])?,
        episode: (!ep.is_null())
            .then(|| index(&ep["episodeNumber"]))
            .transpose()?,
        absolute: optional(&ep["absoluteEpisodeNumber"])?,
        position: duration.map_or(position, |d| position.min(d)),
        duration,
    })
}

async fn watching(
    app: &App,
    owner: &str,
    path: Option<Path<String>>,
    req: Request,
) -> Result<Response, Problem> {
    let pool = &app.pool;
    let body;
    let save = if req.method() == Method::PUT {
        body = match auth::json_body(req).await {
            Ok((_, body)) => body,
            Err(r) => return Ok(r),
        };
        Some(progress(&body)?)
    } else {
        None
    };
    let mut mappings = vec![];
    let mut target = None;
    if let Some(Path(key)) = path {
        if !http::valid_ref(&key) {
            return Err(http::INVALID);
        }
        let mut refs = registry::resolve_refs(pool, &[&key]).await?;
        if save.is_some() && refs.is_empty() {
            app.require_cards(std::slice::from_ref(&key)).await?;
            refs = registry::resolve_refs(pool, &[&key]).await?;
            if refs.is_empty() {
                return Err(Problem::Missing);
            }
        }
        let current = refs
            .shift_remove(key.as_str())
            .unwrap_or_else(|| key.clone());
        mappings.push(MediaRefMapping {
            source_media_ref: key,
            canonical_media_ref: current.clone(),
        });
        target = Some(current);
    }
    let entries = entries(pool, owner, mappings, target, save).await?;
    Ok(response(
        StatusCode::OK,
        json!({"data":{"entries":entries}}),
    ))
}

#[cfg(feature = "contract-bot")]
pub(super) async fn recent(pool: &PgPool, owner: &str) -> Result<Vec<Value>, Problem> {
    entries(pool, owner, vec![], None, None).await
}

async fn entries(
    pool: &PgPool,
    owner: &str,
    mut mappings: Vec<MediaRefMapping>,
    target: Option<String>,
    save: Option<Progress<'_>>,
) -> Result<Vec<Value>, Problem> {
    let stale = sqlx::query_as::<_, (String, String)>(
        "select c.media_ref,w.redirect_media_ref from continue_watching_items c
         join media_works w using(media_ref) where c.user_id=$1::text::uuid
         and w.redirect_media_ref is not null",
    )
    .bind(owner)
    .fetch_all(pool)
    .await?;
    mappings.extend(
        stale
            .into_iter()
            .map(|(source_media_ref, canonical_media_ref)| MediaRefMapping {
                source_media_ref,
                canonical_media_ref,
            }),
    );
    if let Some(key) = target {
        write(pool, owner, mappings, &key, save).await?;
    } else {
        registry::canonicalize_user_media(pool, mappings, owner).await?;
    }
    type Entry = (
        String,
        String,
        Option<i32>,
        Option<i32>,
        Option<i32>,
        f64,
        Option<f64>,
        String,
    );
    let rows = sqlx::query_as::<_, Entry>(
        r#"select media_ref,source_ref,season_number,episode_number,absolute_episode_number,
            position_seconds,duration_seconds,
            to_char(updated_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        from continue_watching_items where user_id=$1::text::uuid
        order by updated_at desc,media_ref limit 5"#,
    )
    .bind(owner)
    .fetch_all(pool)
    .await?;
    let entries: Vec<_> = rows
        .into_iter()
        .map(
            |(key, source, season, episode, absolute, position, duration, date)| {
                let episode = episode.map(|n| {
                    let mut ep = json!({"episodeNumber":n});
                    if let Some(s) = season {
                        ep["seasonNumber"] = json!(s);
                    }
                    if let Some(a) = absolute {
                        ep["absoluteEpisodeNumber"] = json!(a);
                    }
                    ep
                });
                json!({"mediaRef":key,"sourceRef":source,"episode":episode,
            "positionSeconds":position,"durationSeconds":duration,"updatedAt":date})
            },
        )
        .collect();
    Ok(entries)
}

async fn write(
    pool: &PgPool,
    owner: &str,
    mappings: Vec<MediaRefMapping>,
    key: &str,
    save: Option<Progress<'_>>,
) -> Result<(), RegistryError> {
    let mut tx = registry::begin_user_write(pool, owner, mappings).await?;
    let refs = registry::resolve_write_refs(&mut tx, &[key]).await?;
    let current = refs.first().ok_or(RegistryError::MissingTarget)?;
    // Serialize changes to all five slots, including inserts of different works.
    sqlx::query("select 1 from users where id=$1::text::uuid for update")
        .bind(owner)
        .execute(&mut *tx)
        .await?;
    if let Some(p) = save.filter(|p| !p.duration.is_some_and(|d| d > 0. && p.position >= d)) {
        sqlx::query(
            "insert into continue_watching_items
                (user_id,media_ref,source_ref,season_number,episode_number,absolute_episode_number,
                 position_seconds,duration_seconds,updated_at)
                values($1::text::uuid,$2,$3,$4,$5,$6,$7,$8,clock_timestamp())
                on conflict(user_id,media_ref) do update set
                source_ref=$3,season_number=$4,episode_number=$5,absolute_episode_number=$6,
                position_seconds=$7,duration_seconds=$8,updated_at=clock_timestamp()",
        )
        .bind(owner)
        .bind(current)
        .bind(p.source)
        .bind(p.season)
        .bind(p.episode)
        .bind(p.absolute)
        .bind(p.position)
        .bind(p.duration)
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            "delete from continue_watching_items where user_id=$1::text::uuid
                and media_ref in (select media_ref from continue_watching_items
                where user_id=$1::text::uuid order by updated_at desc,media_ref offset 5)",
        )
        .bind(owner)
        .execute(&mut *tx)
        .await?;
    } else {
        sqlx::query(
            "delete from continue_watching_items where user_id=$1::text::uuid and media_ref=$2",
        )
        .bind(owner)
        .bind(current)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

#[test]
fn rejects_values_that_cannot_round_trip_through_postgres_or_web() {
    let mut body = json!({"sourceRef":"🎬".repeat(256),"episode":{"episodeNumber":0},
        "positionSeconds":1.25,"durationSeconds":null});
    assert!(progress(&body).is_ok());
    body["episode"]["episodeNumber"] = json!(2147483648_i64);
    assert!(progress(&body).is_err());
    body["episode"] = json!([]);
    assert!(progress(&body).is_err());
    body["episode"] = Value::Null;
    for source in ["🎬".repeat(257), "a\0b".to_string()] {
        body["sourceRef"] = json!(source);
        assert!(progress(&body).is_err());
    }
}
