use super::*;
use ::uuid::Uuid;

// Test bridge for the room events still owned by Nest. No public event ingestion.
pub(super) fn rooms(hub: Hub, state: Arc<App>) {
    if std::env::var("NODE_ENV").as_deref() != Ok("test")
        || std::env::var("TEST_NOTIFICATIONS").as_deref() != Ok("1")
    {
        return;
    }
    tokio::spawn(async move {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:3302")
            .await
            .expect("room fixture");
        let (scan_hub, push_hub, push_app) = (hub.clone(), hub.clone(), state.clone());
        let app = Router::new().route(
            "/",
            axum::routing::post(move |body: String| async move {
                let Ok((user, actor, kind, title, expires)) =
                    serde_json::from_str::<(String, String, String, String, i64)>(&body)
                else {
                    return S::BAD_REQUEST;
                };
                if !matches!(kind.as_str(), "invite" | "join") {
                    return S::BAD_REQUEST;
                }
                hub.social(&user, &actor, &kind, Some(title), Some(expires));
                S::NO_CONTENT
            }),
        );
        let app = app
            .route(
                "/scan",
                axum::routing::post(move || async move {
                    scheduler::scan(&state, &scan_hub)
                        .await
                        .map(|_| S::NO_CONTENT)
                }),
            )
            .route(
                "/deliver",
                axum::routing::post(move || async move {
                    scheduler::deliver(&push_app, &push_hub)
                        .await
                        .map(|_| S::NO_CONTENT)
                }),
            );
        axum::serve(listener, app).await.expect("room fixture");
    });
}

impl Hub {
    pub(in crate::media) fn social(
        &self,
        user: &str,
        actor: &str,
        kind: &str,
        detail: Option<String>,
        expires: Option<i64>,
    ) {
        if kind == "reply" {
            self.notify(user, "replies")
        }
        let hub = self.clone();
        let (user, actor, kind) = (user.to_owned(), actor.to_owned(), kind.to_owned());
        tokio::spawn(async move {
            if hub
                .deliver(&user, &actor, &kind, detail, expires)
                .await
                .is_err()
            {
                eprintln!("Social notification failed")
            }
        });
    }

    async fn deliver(
        &self,
        user: &str,
        actor: &str,
        kind: &str,
        mut detail: Option<String>,
        expires: Option<i64>,
    ) -> Result<(), Problem> {
        let title = match kind {
            "request" => "Заявка в друзья",
            "accept" => "Заявка в друзья принята",
            "invite" => "Приглашение смотреть вместе",
            "join" => "Запрос на совместный просмотр",
            "reply" => "Ответ на комментарий",
            _ => return Err(http::INVALID),
        };
        let mut path = "/#notifications".to_string();
        let mut sender = json!({});
        let row = if kind == "reply" {
            let Some(r) = sqlx::query(include_str!("../comments/replies.sql"))
                .bind(user)
                .bind(actor)
                .fetch_optional(&self.pool)
                .await?
            else {
                return Ok(());
            };
            detail = Some(r.get("preview"));
            let slug = component(r.get("slug"));
            path = format!("/media/{slug}#comment-{actor}");
            r
        } else {
            let Some(r) = sqlx::query(
                "select display_name,handle,avatar_asset_id::text avatar from users where id=$1::uuid",
            )
            .bind(actor)
            .fetch_optional(&self.pool)
            .await?
            else {return Ok(())};
            sender["userId"] = json!(actor);
            r
        };
        let name = row.get::<&str, _>("display_name");
        let handle = row.get::<&str, _>("handle");
        sender["displayName"] = json!(name);
        sender["handle"] = json!(handle);
        sender["avatarUrl"] = json!(
            row.get::<Option<&str>, _>("avatar")
                .map(|id| format!("/api/v1/profile-assets/avatar_{id}.webp"))
        );
        let Some((muted, chat)) = sqlx::query_as::<_, (Vec<String>, Option<String>)>(
            "select u.muted_notifications,a.chat_id from users u
            left join telegram_bot_accounts a on a.user_id=u.id and a.mode<>'off'
            where u.id=$1::uuid and (u.banned_at is null or u.banned_until<=now())",
        )
        .bind(user)
        .fetch_optional(&self.pool)
        .await?
        else {
            return Ok(());
        };
        let enabled = |channel: &str| !muted.contains(&format!("{kind}.{channel}"));
        let body = format!(
            "{name} · {}",
            detail
                .as_deref()
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .unwrap_or_else(|| format!("@{handle}"))
        );
        let id = Uuid::new_v4().to_string();
        let telegram = async {
            if enabled("telegram")
                && let (Some(chat), Some(bot)) = (chat, &self.channels.bot)
            {
                let button =
                    json!([{"text":"Открыть в yaneMedia","url":format!("{}{path}",bot.origin)}]);
                match bot
                    .send(&chat, &format!("{title}\n{body}"), vec![button], None)
                    .await
                {
                    Ok(()) => (),
                    Err(bot::Failure::Api(403, _)) => {
                        sqlx::query("update telegram_bot_accounts set mode='off',enabled_at=null where user_id=$1::uuid and chat_id=$2")
                            .bind(user).bind(chat).execute(&self.pool).await?;
                    }
                    Err(_) => return Err(Problem::Internal),
                }
            }
            Ok(())
        };
        let browser = async {
            let notice = enabled("site").then(|| {
                let mut v = json!({"id":id,"title":title,"sender":sender,"path":path});
                if let Some(detail) = detail {
                    v["detail"] = json!(detail)
                }
                v
            });
            if !self.show(user, &id, notice).await
                && enabled("push")
                && let Some(push) = &self.channels.push
            {
                let ttl = expires.map_or(86400, |end| {
                    end.saturating_sub(
                        (time::OffsetDateTime::now_utc().unix_timestamp_nanos() / 1_000_000) as i64,
                    ) / 1000
                });
                if ttl > 0 {
                    push.social(
                        &self.pool,
                        user,
                        json!({"tag":id,"title":title,"body":body,"path":path}),
                        ttl,
                    )
                    .await?
                }
            }
            Ok(())
        };
        let (tg, web) = tokio::join!(telegram, browser);
        tg.and(web)
    }
}

pub(super) fn component(s: &str) -> String {
    const COMPONENT: &percent_encoding::AsciiSet = &percent_encoding::NON_ALPHANUMERIC
        .remove(b'-')
        .remove(b'_')
        .remove(b'.')
        .remove(b'~')
        .remove(b'!')
        .remove(b'(')
        .remove(b')')
        .remove(b'*')
        .remove(b'\'');
    percent_encoding::utf8_percent_encode(s, COMPONENT).to_string()
}
