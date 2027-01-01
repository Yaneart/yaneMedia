use super::*;
use crate::auth::{self, Session, limits::Limits};
use axum::{
    Extension, Router,
    extract::{ConnectInfo, Request, State},
    http::{Method, StatusCode as S},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use catalog::http::{error, response};
use regex::Regex;
use sha2::{Digest, Sha256};
use std::{net::SocketAddr, sync::LazyLock, time::Duration};
use subtle::ConstantTimeEq;
use tokio_util::sync::CancellationToken;

mod api;
mod cards;
mod commands;
mod delivery;
pub(super) use api::{Bot, Failure};

#[derive(Default)]
pub(crate) struct Workers {
    pub(crate) pending: tokio_util::task::TaskTracker,
    pub(crate) cancel: CancellationToken,
    pub(super) tasks: Vec<tokio::task::JoinHandle<()>>,
}
impl Workers {
    pub(crate) async fn stop(self) {
        self.cancel.cancel();
        for task in self.tasks {
            task.await.expect("background worker");
        }
        self.pending.close();
        self.pending.wait().await;
    }
}

pub(super) fn router(
    origin: HeaderValue,
    app: &Arc<App>,
    workers: &mut Workers,
    bot: Option<Arc<Bot>>,
) -> Router<Arc<App>> {
    let routes = Router::new()
        .route(
            "/api/v1/telegram-bot/settings",
            get(settings).patch(settings).delete(settings),
        )
        .route("/api/v1/telegram-bot/settings/link", post(settings))
        .route("/api/v1/telegram-bot/webhook", post(webhook))
        .layer(Extension(bot.clone()))
        .layer(Extension(origin))
        .layer(Extension(Arc::new(Limits::new())));
    if let Some(b) = &bot {
        if b.polling {
            workers.tasks.push(tokio::spawn(
                b.clone().poll(app.clone(), workers.cancel.clone()),
            ));
        }
        #[cfg(feature = "contract-fixtures")]
        if b.fixture {
            let b = b.clone();
            return routes.route(
                "/api/v1/telegram-bot/_tick",
                post(move |State(app): State<Arc<App>>, now: String| async move {
                    b.deliver(&app.pool, &now, &CancellationToken::new())
                        .await
                        .map(|_| S::NO_CONTENT)
                        .map_err(|_| S::INTERNAL_SERVER_ERROR)
                }),
            );
        }

        let (b, app, stop) = (b.clone(), app.clone(), workers.cancel.clone());
        workers.tasks.push(tokio::spawn(async move {
            loop {
                tokio::select! {
                    _=stop.cancelled()=>break,
                    _=tokio::time::sleep(Duration::from_secs(60))=>()
                }
                let now = time::OffsetDateTime::now_utc()
                    .format(&time::format_description::well_known::Rfc3339)
                    .unwrap();
                if b.deliver(&app.pool, &now, &stop).await.is_err() {
                    eprintln!("Telegram delivery failed");
                }
            }
        }));
    }
    routes
}

async fn webhook(
    State(app): State<Arc<App>>,
    Extension(bot): Extension<Option<Arc<Bot>>>,
    req: Request,
) -> Response {
    let mut headers = req
        .headers()
        .get_all("x-telegram-bot-api-secret-token")
        .iter();
    let Some(bot) = bot.filter(|b| {
        !b.polling
            && headers
                .next()
                .is_some_and(|v| bool::from(b.secret.as_bytes().ct_eq(v.as_bytes())))
            && headers.next().is_none()
    }) else {
        return error(S::UNAUTHORIZED, "AUTH_REQUIRED", "Unauthorized");
    };
    let update = match auth::json_body(req).await {
        Ok((_, v)) => v,
        Err(r) => return r,
    };
    match bot.handle(&app, &update).await {
        Ok(()) => S::NO_CONTENT.into_response(),
        Err(Failure::App(e)) => e.into_response(),
        Err(_) => catalog::http::internal_error(),
    }
}

async fn settings(
    State(app): State<Arc<App>>,
    Extension(bot): Extension<Option<Arc<Bot>>>,
    Extension(origin): Extension<HeaderValue>,
    Extension(limits): Extension<Arc<Limits>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    req: Request,
) -> Result<Response, auth::Denied> {
    let user = Session::required(&app.pool, req.headers()).await?;
    auth::csrf(req.method(), req.headers(), &origin)?;
    let method = req.method().clone();
    let ip = limits.client(peer.ip(), req.headers());
    let body = match method {
        Method::POST | Method::DELETE => match publication::empty_action(req).await {
            Ok(None) => Value::Null,
            Ok(Some(r)) => return Ok(r),
            Err(e) => return Ok(e.into_response()),
        },
        Method::PATCH => match auth::json_body(req).await {
            Ok((_, v)) => v,
            Err(r) => return Ok(r),
        },
        _ => Value::Null,
    };
    let mut headers = HeaderMap::new();
    if method == Method::POST {
        headers = match limits.window(ip.to_string(), "bot-link", 5, 60) {
            Ok(h) => h,
            Err(s) => {
                return Ok((
                    [(RETRY_AFTER, s.to_string())],
                    error(
                        S::TOO_MANY_REQUESTS,
                        "RATE_LIMITED",
                        "ThrottlerException: Too Many Requests",
                    ),
                )
                    .into_response());
            }
        };
        headers.insert(CACHE_CONTROL, HeaderValue::from_static("private, no-store"));
    }
    let out = account(&app.pool, bot.as_deref(), &user.id, method, body)
        .await
        .unwrap_or_else(IntoResponse::into_response);
    Ok((headers, out).into_response())
}

fn private(status: S, data: Value) -> Response {
    (
        [(CACHE_CONTROL, "private, no-store")],
        response(status, json!({"data":data})),
    )
        .into_response()
}
fn hash(key: &str) -> String {
    Sha256::digest(key)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

async fn account(
    pool: &PgPool,
    bot: Option<&Bot>,
    id: &str,
    method: Method,
    body: Value,
) -> Result<Response, Problem> {
    if method == Method::DELETE {
        sqlx::query("delete from telegram_bot_accounts where user_id=$1::text::uuid")
            .bind(id)
            .execute(pool)
            .await?;
        return Ok(S::NO_CONTENT.into_response());
    }
    let patch = method == Method::PATCH;
    let link = method == Method::POST;
    let unavailable = Problem::Unavailable("Service Unavailable");
    if patch {
        let mode = body["mode"]
            .as_str()
            .filter(|m| valid_mode(m))
            .ok_or(http::INVALID)?;
        bot.ok_or(unavailable)?;
        set_mode(pool, id, None, mode).await?;
    }
    let Some(bot) = bot else {
        if link {
            return Err(Problem::Unavailable("Service Unavailable"));
        }
        return Ok(private(
            S::OK,
            json!({"available":false,"connected":false,"mode":"off"}),
        ));
    };
    let url = format!("https://t.me/{}", bot.username);
    if link {
        let mut bytes = [0; 24];
        getrandom::fill(&mut bytes).map_err(|_| Problem::Internal)?;
        let token = B64.encode(bytes);
        let changed = sqlx::query(
            "insert into telegram_bot_accounts(user_id,link_hash,link_expires_at)
            values($1::text::uuid,$2,now()+interval '10 minutes') on conflict(user_id) do update
            set link_hash=excluded.link_hash,link_expires_at=excluded.link_expires_at
            where telegram_bot_accounts.chat_id is null",
        )
        .bind(id)
        .bind(hash(&token))
        .execute(pool)
        .await?;
        if changed.rows_affected() == 0 {
            return Err(Problem::Conflict("Этот профиль уже подключён к боту."));
        }
        return Ok(private(
            S::CREATED,
            json!({"url":format!("{url}?start={token}")}),
        ));
    }
    let (connected, mode) = sqlx::query_as::<_, (bool, String)>(
        "select chat_id is not null,mode from telegram_bot_accounts where user_id=$1::text::uuid",
    )
    .bind(id)
    .fetch_optional(pool)
    .await?
    .unwrap_or((false, "off".into()));
    let data = json!({"available":true,"connected":connected,"mode":mode,"botUrl":url});
    Ok(if patch {
        response(S::OK, json!({"data":data}))
    } else {
        private(S::OK, data)
    })
}

fn valid_mode(mode: &str) -> bool {
    matches!(mode, "instant" | "daily" | "off")
}
async fn set_mode(pool: &PgPool, id: &str, chat: Option<&str>, mode: &str) -> Result<(), Problem> {
    let result = sqlx::query(
        "update telegram_bot_accounts set mode=$2,enabled_at=case when $2='off' then null else coalesce(enabled_at,now()) end
        where user_id=$1::text::uuid and chat_id is not null and ($3::text is null or chat_id=$3)",
    ).bind(id).bind(mode).bind(chat).execute(pool).await?;
    if result.rows_affected() == 0 {
        return Err(Problem::Conflict("Сначала подключите чат с ботом."));
    }
    Ok(())
}

async fn connected(pool: &PgPool, chat: &str) -> Result<Option<(String, String)>, Problem> {
    Ok(sqlx::query_as(
        "select a.user_id::text,a.mode from telegram_bot_accounts a join users u on u.id=a.user_id
        where a.chat_id=$1 and (u.banned_at is null or u.banned_until<=now())",
    )
    .bind(chat)
    .fetch_optional(pool)
    .await?)
}
async fn connect(pool: &PgPool, chat: &str, token: &str) -> Result<bool, Problem> {
    if token.len() != 32 || !key(token) {
        return Ok(false);
    }
    let result = sqlx::query(
        "update telegram_bot_accounts a set chat_id=$1,link_hash=null,link_expires_at=null
        where link_hash=$2 and chat_id is null and link_expires_at>now()
        and exists(select 1 from users u where u.id=a.user_id and (u.banned_at is null or u.banned_until<=now()))",
    )
        .bind(chat).bind(hash(token)).execute(pool).await;
    match result {
        Err(sqlx::Error::Database(e)) if e.is_unique_violation() => Ok(false),
        other => Ok(other?.rows_affected() == 1),
    }
}
fn key(s: &str) -> bool {
    !s.is_empty()
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}
