//! Private account endpoints. Public collections have a separate owner.
use super::{
    registration::{bad_input, invalid, json_body, lock_owner, trim, valid_name},
    *,
};
use axum::{extract::Request, routing::post};
use sqlx::PgConnection;
use std::sync::Arc;

mod avatar;
mod pin;
struct Profile {
    pool: PgPool,
    origin: HeaderValue,
    limits: limits::Limits,
}

pub(super) fn router(pool: PgPool, origin: HeaderValue) -> Router {
    Router::new()
        .route("/api/v1/profile-assets/{key}", get(avatar::get))
        .route(
            "/api/v1/profile/avatar",
            axum::routing::put(handle)
                .delete(handle)
                .layer(axum::extract::DefaultBodyLimit::max(
                    avatar::MAX_BYTES + 65536,
                )),
        )
        .route("/api/v1/profile/avatar-frame", axum::routing::patch(handle))
        .route("/api/v1/profile", get(handle).patch(handle))
        .route("/api/v1/profile/settings", get(handle).patch(handle))
        .route("/api/v1/profile/handle-availability", get(handle))
        .route(
            "/api/v1/profile/kids-pin",
            get(handle).put(handle).delete(handle),
        )
        .route("/api/v1/profile/kids-pin/verify", post(handle))
        .with_state(Arc::new(Profile {
            pool,
            origin,
            limits: limits::Limits::new(),
        }))
}

fn data(value: Value) -> Response {
    response(StatusCode::OK, json!({"data":value}))
}

async fn handle(State(state): State<Arc<Profile>>, req: Request) -> Result<Response, Denied> {
    let owner = Session::required(&state.pool, req.headers()).await?;
    csrf(req.method(), req.headers(), &state.origin)?;
    let path = req.uri().path().rsplit('/').next().unwrap();
    let read = matches!(*req.method(), Method::GET | Method::HEAD);
    let no_store = [(CACHE_CONTROL, "no-store")];
    let private = read && path == "kids-pin";
    let mut handle = None;
    let rule = match (path, req.method()) {
        ("handle-availability", _) => {
            let mut values = Vec::new();
            for (key, v) in
                url::form_urlencoded::parse(req.uri().query().unwrap_or_default().as_bytes())
            {
                if key != "handle" {
                    return Ok((
                        no_store,
                        invalid("Укажите только разрешённые параметры запроса"),
                    )
                        .into_response());
                }
                values.push(v);
            }
            if let [raw] = values.as_slice() {
                handle = normalize_handle(raw);
            }
            ("availability", 5, 60)
        }
        ("avatar", &Method::PUT) => ("upload", 5, 600),
        ("avatar", &Method::DELETE) => ("clear", 5, 600),
        ("avatar-frame", _) => ("frame", 20, 60),
        ("profile", &Method::PATCH) => ("profile", 10, 600),
        ("settings", &Method::PATCH) => ("settings", 10, 600),
        ("kids-pin", &Method::PUT) => ("set", 5, 60),
        ("kids-pin", &Method::DELETE) => ("remove", 5, 60),
        ("verify", _) => ("verify", 5, 60),
        _ => ("", 0, 0),
    };
    let headers = if rule.1 == 0 {
        HeaderMap::new()
    } else {
        match state
            .limits
            .window(owner.id.clone(), rule.0, rule.1, rule.2)
        {
            Ok(h) => h,
            Err(seconds) => {
                return Ok((
                    no_store,
                    [(RETRY_AFTER, seconds.to_string())],
                    error(
                        StatusCode::TOO_MANY_REQUESTS,
                        "RATE_LIMITED",
                        "ThrottlerException: Too Many Requests",
                    ),
                )
                    .into_response());
            }
        }
    };
    let result = if read {
        state.read(path, &owner, handle).await
    } else {
        state.write(rule.0, &owner, req).await
    }
    .map_err(|_| Denied::Database)?;
    let cache = if private {
        "private, no-store"
    } else {
        "no-store"
    };
    Ok(([(CACHE_CONTROL, cache)], headers, result).into_response())
}

impl Profile {
    async fn read(
        &self,
        path: &str,
        owner: &Session,
        handle: Option<String>,
    ) -> Result<Response, sqlx::Error> {
        let mut conn = self.pool.acquire().await?;
        match path {
            "handle-availability" => {
                let Some(handle) = handle else {
                    return Ok(bad_input());
                };
                let available: bool = sqlx::query_scalar(
                    "SELECT NOT EXISTS(SELECT FROM users WHERE lower(handle)=$1 AND id<>$2::uuid)",
                )
                .bind(&handle)
                .bind(&owner.id)
                .fetch_one(&mut *conn)
                .await?;
                Ok(data(json!({"handle":handle,"available":available})))
            }
            "kids-pin" => {
                let configured: bool = sqlx::query_scalar(
                    "SELECT kids_pin_hash IS NOT NULL FROM users WHERE id=$1::uuid",
                )
                .bind(&owner.id)
                .fetch_one(&mut *conn)
                .await?;
                Ok(pin::status(owner, configured))
            }
            "settings" => settings(&mut conn, &owner.id).await,
            _ => profile(&mut conn, &owner.id).await,
        }
    }

    async fn write(
        &self,
        action: &str,
        owner: &Session,
        req: Request,
    ) -> Result<Response, sqlx::Error> {
        if matches!(action, "upload" | "clear") {
            return Ok(avatar::change(&self.pool, owner, req)
                .await
                .unwrap_or_else(|_| internal_error()));
        }
        let (parts, body) = match json_body(req).await {
            Ok(v) => v,
            Err(e) => return Ok(e),
        };
        let allowed: &[&str] = match action {
            "frame" => &["frame"],
            "profile" => &["displayName", "handle", "bio"],
            "settings" => &["ratingsVisibility", "favoritesVisibility"],
            "verify" => &["pin", "email"],
            "set" => &["password", "pin"],
            _ => &["password"],
        };
        if !body
            .as_object()
            .is_some_and(|o| !o.is_empty() && o.keys().all(|k| allowed.contains(&k.as_str())))
        {
            return Ok(invalid("Укажите только разрешённые поля для изменения"));
        }
        if action != "frame" && body.as_object().unwrap().values().any(|v| !v.is_string()) {
            return Ok(bad_input());
        }
        let session = token_hash(&parts.headers).unwrap();
        if matches!(action, "verify" | "set" | "remove") {
            return pin::process(&self.pool, owner, &session, action, &body).await;
        }
        let mut tx = self.pool.begin().await?;
        if lock_owner(&mut tx, &session).await?.as_ref() != Some(&owner.id) {
            return Ok(Denied::Anonymous.into_response());
        }
        let result = if action == "frame" {
            avatar::frame(&mut tx, &owner.id, &body["frame"]).await?
        } else if action == "profile" {
            update(&mut tx, &owner.id, &body).await?
        } else {
            if body
                .as_object()
                .unwrap()
                .values()
                .any(|v| v != "public" && v != "private")
            {
                return Ok(bad_input());
            }
            let visible = |key: &str| body[key].as_str().map(|v| v == "public");
            sqlx::query(
                "UPDATE users SET ratings_public=coalesce($2,ratings_public),
                favorites_public=coalesce($3,favorites_public),updated_at=now() WHERE id=$1::uuid",
            )
            .bind(&owner.id)
            .bind(visible("ratingsVisibility"))
            .bind(visible("favoritesVisibility"))
            .execute(&mut *tx)
            .await?;
            settings(&mut tx, &owner.id).await?
        };
        if result.status().is_success() {
            tx.commit().await?;
        }
        Ok(result)
    }
}

pub(crate) fn handle_format(handle: &str) -> bool {
    (3..=30).contains(&handle.len())
        && handle
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

pub(crate) fn normalize_handle(raw: &str) -> Option<String> {
    let handle = trim(raw).to_lowercase();
    // Reserved names containing a dash or shorter than three already fail the format.
    if !handle_format(&handle)
        || matches!(
            handle.as_str(),
            "admin"
                | "anime"
                | "api"
                | "auth"
                | "collections"
                | "comments"
                | "favorites"
                | "health"
                | "history"
                | "login"
                | "media"
                | "movies"
                | "profile"
                | "profiles"
                | "register"
                | "reports"
                | "reviews"
                | "search"
                | "series"
                | "settings"
                | "users"
        )
    {
        return None;
    }
    Some(handle)
}

async fn update(conn: &mut PgConnection, id: &str, body: &Value) -> Result<Response, sqlx::Error> {
    let normalize = |s: &str| {
        s.split(|c: char| c.is_whitespace() || c == '\u{feff}')
            .filter(|v| !v.is_empty())
            .collect::<Vec<_>>()
            .join(" ")
    };
    let name = body["displayName"].as_str().map(normalize);
    let bio = body["bio"].as_str().map(normalize);
    let handle = body["handle"].as_str().and_then(normalize_handle);
    if (body.get("handle").is_some() && handle.is_none())
        || name
            .as_ref()
            .is_some_and(|s| !valid_name(s) || s.chars().count() > 50 || s.contains(['<', '>']))
        || bio
            .as_ref()
            .is_some_and(|s| s.chars().count() > 300 || s.contains(['<', '>', '\0']))
    {
        return Ok(bad_input());
    }
    let result=sqlx::query("UPDATE users SET
      display_name=coalesce($2,display_name),handle=coalesce($3,handle),bio=coalesce($4,bio),updated_at=now(),
      display_name_changes=display_name_changes+CASE WHEN $2<>display_name AND role<>'admin' AND NOT profile_changes_unlimited THEN 1 ELSE 0 END,
      handle_changes=handle_changes+CASE WHEN $3<>handle AND role<>'admin' AND NOT profile_changes_unlimited THEN 1 ELSE 0 END
      WHERE id=$1::uuid AND (role='admin' OR profile_changes_unlimited OR
        (($2 IS NULL OR $2=display_name OR display_name_changes<display_name_change_limit)
        AND ($3 IS NULL OR $3=handle OR handle_changes<handle_change_limit)))")
      .bind(id).bind(name).bind(handle).bind(bio).execute(&mut *conn).await;
    match result {
        Err(sqlx::Error::Database(e)) if e.constraint() == Some("users_handle_unique") => {
            Ok(handle_taken())
        }
        Err(e) => Err(e),
        Ok(r) if r.rows_affected() == 0 => Ok(error(
            StatusCode::CONFLICT,
            "PROFILE_IDENTITY_CHANGE_LIMIT",
            "Лимит изменений имени или адреса профиля исчерпан.",
        )),
        Ok(_) => profile(conn, id).await,
    }
}

async fn settings(conn: &mut PgConnection, id: &str) -> Result<Response, sqlx::Error> {
    let (ratings, favorites): (bool, bool) =
        sqlx::query_as("SELECT ratings_public,favorites_public FROM users WHERE id=$1::uuid")
            .bind(id)
            .fetch_one(conn)
            .await?;
    let visibility = |v: bool| if v { "public" } else { "private" };
    Ok(data(
        json!({"ratingsVisibility":visibility(ratings),"favoritesVisibility":visibility(favorites)}),
    ))
}

async fn profile(conn: &mut PgConnection, id: &str) -> Result<Response, sqlx::Error> {
    let value: String = sqlx::query_scalar(include_str!("profile/read.sql"))
        .bind(id)
        .fetch_one(conn)
        .await?;
    Ok(([(CONTENT_TYPE, crate::JSON)], value).into_response())
}

pub(crate) fn handle_taken() -> Response {
    let message = "Этот handle уже занят";
    response(
        StatusCode::CONFLICT,
        json!({"error":{"code":"HANDLE_TAKEN","message":message,
                "details":{"fields":[{"path":"handle","code":"HANDLE_TAKEN","message":message}]}}}),
    )
}
