use super::*;
use axum::http::Uri;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize};
use url::Url;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Flow {
    mode: String,
    return_to: Option<String>,
    intent: Option<String>,
    state: String,
    verifier: String,
    session_hash: Option<String>,
    expires_at: i64,
}

fn now() -> i64 {
    (time::OffsetDateTime::now_utc().unix_timestamp_nanos() / 1_000_000) as i64
}

fn cookie_name(state: &Credentials) -> &'static str {
    if state.session.secure {
        "__Host-yanemedia_telegram"
    } else {
        "yanemedia_telegram"
    }
}
fn flow_cookie(state: &Credentials, value: &str, ttl: u32) -> String {
    let secure = if state.session.secure { "; Secure" } else { "" };
    format!(
        "{}={value}; Max-Age={ttl}; Path=/; HttpOnly{secure}; SameSite=Lax",
        cookie_name(state)
    )
}

pub(super) async fn status(State(state): State<Arc<Credentials>>) -> Response {
    (
        [(CACHE_CONTROL, "no-store")],
        response(
            StatusCode::OK,
            json!({"data":{"enabled":state.telegram.is_some()}}),
        ),
    )
        .into_response()
}

fn valid_input(mode: &str, path: Option<&str>, intent: Option<&str>) -> bool {
    matches!(mode, "login" | "link")
        && path.is_none_or(|v| dto_length(v) <= 1000)
        && matches!(
            intent,
            None | Some("rating" | "review" | "comment" | "report" | "profile" | "torrent")
        )
}

pub(super) async fn start(
    state: &Credentials,
    headers: &HeaderMap,
    body: &Value,
) -> Result<Response, sqlx::Error> {
    let mode = body["mode"].as_str().unwrap_or_default();
    let path = body["returnTo"].as_str();
    let intent = body["intent"].as_str();
    if (!body["returnTo"].is_null() && path.is_none())
        || (!body["intent"].is_null() && intent.is_none())
        || !valid_input(mode, path, intent)
    {
        return Ok(bad_input());
    }
    if mode == "link" {
        match Session::required(&state.pool, headers).await {
            Err(Denied::Anonymous) => {
                return Ok(error(
                    StatusCode::UNAUTHORIZED,
                    "AUTH_REQUIRED",
                    "Войдите в аккаунт yaneMedia.",
                ));
            }
            Err(e) => return Ok(e.into_response()),
            Ok(_) => {}
        }
    }
    let Some(config) = &state.telegram else {
        return Ok(error(
            StatusCode::SERVICE_UNAVAILABLE,
            "UPSTREAM_UNAVAILABLE",
            "Вход через Telegram недоступен.",
        ));
    };
    let (Some(nonce), Some(verifier)) = (generate_token(), generate_token()) else {
        return Ok(internal_error());
    };
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let mut url = Url::parse(provider::ISSUER).unwrap();
    url.set_path("/auth");
    url.query_pairs_mut().extend_pairs([
        ("client_id", config.id.as_str()),
        ("redirect_uri", &config.redirect),
        ("response_type", "code"),
        ("scope", "openid profile"),
        ("state", &nonce),
        ("code_challenge", &challenge),
        ("code_challenge_method", "S256"),
    ]);
    let mut flow = Flow {
        mode: mode.into(),
        return_to: path.map(String::from),
        intent: intent.map(String::from),
        state: nonce,
        verifier,
        session_hash: token_hash(headers),
        expires_at: now() + 600000,
    };
    // Express cookie-parser decodes the j: prefix. Keep in-flight flows portable.
    let encode = |flow: &Flow| {
        let json = format!("j:{}", serde_json::to_string(flow).unwrap());
        percent_encoding::utf8_percent_encode(&json, percent_encoding::NON_ALPHANUMERIC).to_string()
    };
    let mut value = encode(&flow);
    if value.len() > 4000 {
        flow.return_to = None;
        value = encode(&flow)
    }
    Ok((
        [(SET_COOKIE, flow_cookie(state, &value, 600))],
        response(StatusCode::OK, json!({"data":{"url":url.as_str()}})),
    )
        .into_response())
}

fn destination(root: &Url, path: Option<&str>) -> Url {
    path.filter(|p| p.starts_with('/') && !p.starts_with("//"))
        .and_then(|p| root.join(p).ok())
        .filter(|u| {
            u.origin() == root.origin()
                && !u.path().starts_with("/api/")
                && !u.path().starts_with("//")
        })
        .unwrap_or_else(|| root.clone())
}

fn redirect(url: Url) -> Response {
    (
        StatusCode::SEE_OTHER,
        [
            (LOCATION.as_str(), url.as_str()),
            (CACHE_CONTROL.as_str(), "no-store"),
            (REFERRER_POLICY.as_str(), "no-referrer"),
        ]
        .map(|(k, v)| (k, v.to_owned())),
    )
        .into_response()
}

fn read_flow(headers: &HeaderMap, name: &str, nonce: &str) -> Option<Flow> {
    let raw = cookie(headers, name)?;
    let flow: Flow = serde_json::from_str(raw.strip_prefix("j:")?).ok()?;
    let token = |s: &str| {
        s.len() == 43
            && s.bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
    };
    if !token(&flow.state)
        || !token(&flow.verifier)
        || nonce != flow.state
        || flow.expires_at <= now()
        || !valid_input(
            &flow.mode,
            flow.return_to.as_deref(),
            flow.intent.as_deref(),
        )
    {
        return None;
    }
    Some(flow)
}

pub(super) async fn callback(
    State(state): State<Arc<Credentials>>,
    uri: Uri,
    headers: HeaderMap,
) -> Response {
    let root = Url::parse(state.origin.to_str().unwrap()).unwrap();
    let param = |key: &str| {
        let mut values = url::form_urlencoded::parse(uri.query().unwrap_or_default().as_bytes())
            .filter(|(k, _)| k == key);
        let (_, value) = values.next()?;
        values.next().is_none().then(|| value.into_owned())
    };
    let Some(flow) = read_flow(
        &headers,
        cookie_name(&state),
        &param("state").unwrap_or_default(),
    ) else {
        return redirect(root.join("/login?telegram=error").unwrap());
    };
    let link = flow.mode == "link";
    let mut target = destination(&root, flow.return_to.as_deref());
    let error = |reason: &str| {
        let mut url = root.join(if link { "/profile" } else { "/login" }).unwrap();
        url.query_pairs_mut().append_pair("telegram", reason);
        if !link && target.path() != "/" {
            url.query_pairs_mut()
                .append_pair("returnTo", &target[url::Position::BeforePath..]);
            if let Some(intent) = &flow.intent {
                url.query_pairs_mut().append_pair("intent", intent);
            }
        }
        redirect(url)
    };
    let result = async {
        let code = param("code").filter(|v| !v.is_empty() && v.encode_utf16().count() <= 4096)?;
        if token_hash(&headers) != flow.session_hash {
            return None;
        }
        let (sub, name) = state
            .telegram
            .as_ref()?
            .exchange(&code, &flow.verifier)
            .await?;
        if link {
            return attach(&state.pool, flow.session_hash.as_deref()?, &sub)
                .await
                .ok();
        }
        sign_in(&state, &sub, &name).await.ok()
    }
    .await;
    let mut response = match result {
        None => error("error"),
        Some(Outcome::Failure(reason)) => error(reason),
        Some(Outcome::Linked) => redirect(root.join("/profile?telegram=linked").unwrap()),
        Some(Outcome::Login(session)) => {
            if let Some(intent) = flow.intent {
                let pairs: Vec<_> = target
                    .query_pairs()
                    .filter(|(k, _)| k != "telegramIntent")
                    .map(|(k, v)| (k.into_owned(), v.into_owned()))
                    .collect();
                target
                    .query_pairs_mut()
                    .clear()
                    .extend_pairs(pairs)
                    .append_pair("telegramIntent", &intent);
            }
            let mut response = redirect(target);
            response
                .headers_mut()
                .append(SET_COOKIE, session.parse().unwrap());
            response
        }
    };
    response
        .headers_mut()
        .append(SET_COOKIE, flow_cookie(&state, "", 0).parse().unwrap());
    response
}

enum Outcome {
    Linked,
    Login(String),
    Failure(&'static str),
}

async fn attach(pool: &PgPool, hash: &str, subject: &str) -> Result<Outcome, sqlx::Error> {
    let mut tx = pool.begin().await?;
    let Some(id) = lock_owner(&mut tx, hash).await? else {
        return Ok(Outcome::Failure("error"));
    };
    let result = sqlx::query(
        "UPDATE users SET telegram_subject=$2,updated_at=now()
        WHERE id=$1::uuid AND (telegram_subject IS NULL OR telegram_subject=$2)",
    )
    .bind(id)
    .bind(subject)
    .execute(&mut *tx)
    .await;
    match result {
        Ok(r) if r.rows_affected() == 1 => {
            tx.commit().await?;
            Ok(Outcome::Linked)
        }
        Ok(_) => Ok(Outcome::Failure("conflict")),
        Err(sqlx::Error::Database(e))
            if e.constraint() == Some("users_telegram_subject_unique") =>
        {
            Ok(Outcome::Failure("conflict"))
        }
        Err(e) => Err(e),
    }
}

async fn sign_in(state: &Credentials, subject: &str, name: &str) -> Result<Outcome, sqlx::Error> {
    let id: String = sqlx::query_scalar("SELECT gen_random_uuid()::text")
        .fetch_one(&state.pool)
        .await?;
    for attempt in 0..8 {
        let mut tx = state.pool.begin().await?;
        let result = sqlx::query(
            "WITH account AS (
            INSERT INTO users(id,handle,display_name,telegram_subject,registered_with_telegram)
            VALUES($1::uuid,$2,$3,$4,true) ON CONFLICT(telegram_subject) DO NOTHING RETURNING id)
            INSERT INTO shared_watching(user_id) SELECT id FROM account",
        )
        .bind(&id)
        .bind(initial_handle(&id, attempt))
        .bind(name)
        .bind(subject)
        .execute(&mut *tx)
        .await;
        if matches!(&result, Err(sqlx::Error::Database(e)) if e.constraint() == Some("users_handle_unique"))
        {
            continue;
        }
        result?;
        let (owner, banned): (String, bool) = sqlx::query_as(
            "SELECT id::text,banned_at IS NOT NULL AND (banned_until IS NULL OR banned_until>clock_timestamp())
            FROM users WHERE telegram_subject=$1 FOR SHARE",
        )
        .bind(subject)
        .fetch_one(&mut *tx)
        .await?;
        if banned {
            return Ok(Outcome::Failure("blocked"));
        }
        return Ok(login::create_session(tx, &state.session, &owner)
            .await?
            .map_or(Outcome::Failure("error"), Outcome::Login));
    }
    Ok(Outcome::Failure("error"))
}

#[test]
fn redirects_are_local_and_outside_the_api() {
    let root = Url::parse("https://example.org").unwrap();
    for path in [
        "//other.test",
        "https://other.test",
        "/\\other.test",
        "/x/../api/v1/auth/me",
        "/api/v1/auth/telegram/callback",
    ] {
        assert_eq!(destination(&root, Some(path)), root);
    }
    assert_eq!(
        destination(&root, Some("/movie?id=1#episode")).as_str(),
        "https://example.org/movie?id=1#episode"
    );
}
