use super::*;
use api::Sent;
use cards::{cut, fresh, title_rows};

pub(super) fn menu() -> Value {
    json!([{"text":"Главное меню","callback_data":"menu"}])
}
pub(super) fn watch() -> Value {
    json!([{"text":"Что посмотреть?","callback_data":"watch","style":"primary"}])
}
pub(super) const PROFILE: &str = "/profile#telegram-bot";
const PROMPT: &str = "Напиши название. Например, «Разделение».";
const STALE: &str = "Кнопка устарела. Открой меню заново.";

impl Bot {
    pub async fn handle(&self, app: &App, update: &Value) -> Sent {
        match self.dispatch(app, update).await {
            Err(Failure::Api(400 | 403, _)) => Ok(()),
            result => result,
        }
    }
    async fn dispatch(&self, app: &App, update: &Value) -> Sent {
        if let Some(query) = update.get("inline_query") {
            return self.query(app, query).await;
        }
        let cb = update.get("callback_query");
        let msg = &cb.unwrap_or(update)["message"];
        let sender = &cb.unwrap_or(msg)["from"];
        let Some(id) = sender["id"]
            .as_i64()
            .filter(|n| (1..=9007199254740991).contains(n))
        else {
            return Ok(());
        };
        if sender["is_bot"] != false || msg["chat"]["type"] != "private" || msg["chat"]["id"] != id
        {
            return Ok(());
        }
        let chat = &id.to_string();
        if let Some(cb) = cb {
            let Some(id) = cb["id"].as_str() else {
                return Ok(());
            };
            return self
                .callback(
                    app,
                    chat,
                    id,
                    cb["data"].as_str().unwrap_or_default(),
                    msg["message_id"].as_i64(),
                )
                .await;
        }
        let Some(text) = msg["text"].as_str().map(http::trim) else {
            return Ok(());
        };
        static COMMAND: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(r"(?s)^/([a-zA-Z]+)(?:@[a-zA-Z0-9_]+)?(?:\s+(.+))?$").unwrap()
        });
        let parts = COMMAND.captures(text);
        let command = parts
            .as_ref()
            .map(|p| p[1].to_ascii_lowercase())
            .unwrap_or_default();
        let arg = parts.as_ref().and_then(|p| p.get(2)).map(|m| m.as_str());
        match command.as_str() {
            "continue" | "notifications" => self.personal(app, chat, &command, None).await,
            "start" | "help" | "menu" => {
                if command == "start"
                    && let Some(arg) = arg
                    && connected(&app.pool, chat).await?.is_none()
                {
                    if connect(&app.pool, chat, arg).await? {
                        return self.menu(chat, true).await;
                    }
                    return self
                        .link(
                            chat,
                            "Ссылка недействительна или истекла. Создай новую в профиле.",
                        )
                        .await;
                }
                self.menu(chat, false).await
            }
            "search" => match arg {
                Some(t) => self.search(app, chat, t).await,
                None => self.send(chat, PROMPT, vec![menu()], None).await,
            },
            _ if text.starts_with('/') => {
                self.send(
                    chat,
                    "Выбери действие в меню или отправь название для поиска.",
                    vec![menu()],
                    None,
                )
                .await
            }
            _ => self.search(app, chat, text).await,
        }
    }
    async fn menu(&self, chat: &str, linked: bool) -> Sent {
        let extra = if linked {
            "Аккаунт подключён!\n\n"
        } else {
            ""
        };
        let text = format!(
            "yaneMedia\n\n{extra}Напиши название фильма, сериала или аниме.\nНапример, «Разделение»."
        );
        let rows = vec![
            watch(),
            json!([{"text":"Моё избранное","callback_data":"favorites:0"}]),
            json!([{"text":"Продолжить просмотр","callback_data":"continue"}]),
            json!([{"text":"Уведомления","callback_data":"notifications"}]),
        ];
        self.send(chat, &text, rows, None).await
    }
    async fn link(&self, chat: &str, text: &str) -> Sent {
        self.send(
            chat,
            text,
            vec![
                json!([{"text":"Подключить аккаунт","url":format!("{}{PROFILE}",self.origin)}]),
                menu(),
            ],
            None,
        )
        .await
    }
    async fn callback(
        &self,
        app: &App,
        chat: &str,
        id: &str,
        data: &str,
        edit: Option<i64>,
    ) -> Sent {
        static WATCH: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(r"^watch:(movie|series|anime):(genres|[0-9]{1,6})(?::([a-f0-9]{16})(?::([a-f0-9]{12}))?)?$").unwrap()
        });
        if data == "search" {
            return self.answer(id, PROMPT).await;
        }
        if let Some(key) = data.strip_prefix("card:") {
            if !http::valid_ref(key) {
                return self.answer(id, "Попробуй найти тайтл заново.").await;
            }
            self.answer(id, "").await?;
            return self.card(app, chat, key).await;
        }
        if let Some(args) = WATCH.captures(data) {
            self.answer(id, "").await?;
            return self.suggest(&app.pool, chat, args, edit).await;
        }
        if matches!(data, "continue" | "notifications" | "menu" | "watch")
            || data.strip_prefix("favorites:").is_some_and(|s| {
                (1..=6).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit())
            })
        {
            self.answer(id, "").await?;
            return match data {
                "menu" => self.menu(chat, false).await,
                "watch" => {
                    let types = json!([
                        {"text":"Фильм","callback_data":"watch:movie:0"},
                        {"text":"Сериал","callback_data":"watch:series:0"},
                        {"text":"Аниме","callback_data":"watch:anime:0"}
                    ]);
                    self.send(chat, "Что посмотреть?", vec![types, menu()], None)
                        .await
                }
                _ => self.personal(app, chat, data, edit).await,
            };
        }
        let Some((user, _)) = connected(&app.pool, chat).await? else {
            return self.answer(id, "Подключи бота в профиле.").await;
        };
        let Some((action, _)) = data.rsplit_once(':').filter(|(action, _)| {
            bool::from(self.action(&user, action).as_bytes().ct_eq(data.as_bytes()))
        }) else {
            return self.answer(id, STALE).await;
        };
        let Some((kind, arg)) = action.split_once(':') else {
            return self.answer(id, "").await;
        };
        if kind == "mode" && valid_mode(arg) {
            set_mode(&app.pool, &user, Some(chat), arg).await?;
            self.answer(id, "Настройка сохранена.").await?;
            if edit.is_some() {
                self.options(&app.pool, chat, &user, arg, edit).await?
            }
            return Ok(());
        }
        if !key(arg) || arg.len() > 44 {
            return self.answer(id, "").await;
        }
        let text = match kind {
            "save" => {
                favorites::change(app, &user, vec![arg.into()], true).await?;
                "Добавлено в избранное."
            }
            "mute" | "unmute" => mute(&app.pool, &user, chat, arg, kind == "mute").await?,
            _ => "",
        };
        self.answer(id, text).await
    }
    async fn personal(&self, app: &App, chat: &str, feature: &str, edit: Option<i64>) -> Sent {
        let Some((user, mode)) = connected(&app.pool, chat).await? else {
            let text = match feature {
                "continue" => {
                    "Подключи аккаунт yaneMedia, чтобы вернуться к просмотру с места остановки."
                }
                "notifications" => {
                    "Подключи аккаунт yaneMedia, чтобы получать личные уведомления и напоминания о релизах."
                }
                _ => "Подключи аккаунт yaneMedia, чтобы открыть избранное.",
            };
            return self.link(chat, text).await;
        };
        if feature == "notifications" {
            return self.options(&app.pool, chat, &user, &mode, None).await;
        }
        if feature == "continue" {
            let entries = watching::recent(&app.pool, &user).await?;
            let mut rows = vec![];
            for (entry, item) in entries.iter().zip(
                futures_util::future::join_all(entries.iter().map(|e| fresh(app, &e["mediaRef"])))
                    .await,
            ) {
                let Some(item) = item else { continue };
                let ep = entry["episode"]["episodeNumber"].as_i64();
                let season = entry["episode"]["seasonNumber"].as_i64();
                let mut text = cut(item["title"].as_str().unwrap_or_default(), 42);
                if let Some(n) = ep {
                    text.push_str(&format!(" · серия {n}"))
                }
                rows.push(json!([{"text":text,"url":self.media_url(item["slug"].as_str().unwrap(),ep,season)}]));
            }
            let text = if !rows.is_empty() {
                "Продолжить просмотр"
            } else if entries.is_empty() {
                "В аккаунте пока нет незаконченных просмотров."
            } else {
                "Не удалось загрузить сохранённые тайтлы. Попробуй позже."
            };
            rows.push(menu());
            return self.send(chat, text, rows, None).await;
        }
        let refs = favorites::change(app, &user, vec![], false).await?;
        if refs.is_empty() {
            return self
                .send(
                    chat,
                    "В избранном пока ничего нет. Отправь название для поиска.",
                    vec![menu()],
                    None,
                )
                .await;
        }
        let total = refs.len().div_ceil(5);
        let page = feature["favorites:".len()..]
            .parse::<usize>()
            .unwrap()
            .min(total - 1);
        let items = match app
            .resolve(&refs[page * 5..refs.len().min(page * 5 + 5)])
            .await
        {
            Ok(v) => v,
            Err(Problem::Unavailable(_)) => json!({"items":[]}),
            Err(e) => return Err(e.into()),
        };
        let mut rows = title_rows(self, items["items"].as_array().unwrap());
        let mut text = "Моё избранное".to_owned();
        if total > 1 {
            text.push_str(&format!(" · {}/{total}", page + 1))
        }
        if rows.is_empty() {
            text.push_str("\nНе удалось загрузить тайтлы на этой странице.")
        }
        let mut nav = vec![];
        if page > 0 {
            nav.push(json!({"text":"Назад","callback_data":format!("favorites:{}",page-1)}))
        }
        if page + 1 < total {
            nav.push(json!({"text":"Дальше","callback_data":format!("favorites:{}",page+1)}))
        }
        if !nav.is_empty() {
            rows.push(json!(nav))
        }
        rows.push(json!([{"text":"Избранное на сайте","url":format!("{}/favorites",self.origin)}]));
        rows.push(menu());
        self.send(chat, &text, rows, edit).await
    }
    async fn options(
        &self,
        pool: &PgPool,
        chat: &str,
        user: &str,
        mode: &str,
        edit: Option<i64>,
    ) -> Sent {
        let buttons = [
            ("instant", "Сразу"),
            ("daily", "Сводка"),
            ("off", "Выключить"),
        ]
        .map(|(k, text)| {
            let mut button =
                json!({"text":text,"callback_data":self.action(user,&format!("mode:{k}"))});
            if k == mode {
                button["style"] = json!("primary");
                button["text"] = json!(format!("✓ {text}"))
            }
            button
        });
        let mut rows = vec![json!(buttons)];
        let muted = sqlx::query_as::<_,(String,String)>(
            "select m.media_ref,coalesce(n.title,w.slug) as title
            from telegram_bot_mutes m join media_works w using(media_ref)
            left join lateral (select title from release_notifications where user_id=m.user_id and media_ref=m.media_ref order by created_at desc limit 1) n on true
            where m.user_id=$1::text::uuid order by title limit 10",
        ).bind(user).fetch_all(pool).await?;
        for (media, title) in muted {
            if key(&media) && media.len() <= 44 {
                rows.push(json!([{"text":format!("Включить: {}",cut(&title,42)),"callback_data":self.action(user,&format!("unmute:{media}"))}]))
            }
        }
        rows.push(json!([{"text":"Настройки профиля","url":format!("{}{PROFILE}",self.origin)}]));
        rows.push(menu());
        let text = "Уведомления yaneMedia\n\nЗаявки в друзья, ответы на комментарии и приглашения приходят сразу в обоих режимах.\n\nСразу — отдельное сообщение о каждом релизе. Сводка — после 20:00 МСК. О фильме напомню за три дня и в день премьеры, о серии — накануне.\n\nВыбери события в настройках профиля.";
        self.send(chat, text, rows, edit).await
    }
}
async fn mute(
    pool: &PgPool,
    user: &str,
    chat: &str,
    media: &str,
    disable: bool,
) -> Result<&'static str, Problem> {
    let mut tx = registry::begin_media_write(pool).await?;
    let refs = registry::resolve_write_refs(&mut tx, &[media]).await?;
    let sql = if disable {
        "insert into telegram_bot_mutes(user_id,media_ref) select a.user_id,f.media_ref from telegram_bot_accounts a join favorites f using(user_id)
        where a.user_id=$1::text::uuid and a.chat_id=$2 and f.media_ref=$3 on conflict do nothing"
    } else {
        "delete from telegram_bot_mutes m using telegram_bot_accounts a where m.user_id=a.user_id and a.user_id=$1::text::uuid and a.chat_id=$2 and m.media_ref=$3"
    };
    sqlx::query(sql)
        .bind(user)
        .bind(chat)
        .bind(&refs[0])
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(if disable {
        "Уведомления об этом тайтле в Telegram отключены."
    } else {
        "Уведомления об этом тайтле снова включены."
    })
}
