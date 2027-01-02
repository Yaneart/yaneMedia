use super::*;
use api::Sent;
use commands::{PROFILE, menu, watch};
use futures_util::future::join_all;
use indexmap::IndexMap;

pub(super) fn cut(text: &str, max: usize) -> String {
    let mut left = max;
    text.chars()
        .take_while(|c| {
            if let Some(n) = left.checked_sub(c.len_utf16()) {
                left = n;
                true
            } else {
                false
            }
        })
        .collect()
}
fn shorten(text: &str, max: usize) -> String {
    if text.encode_utf16().count() > max {
        cut(text, max - 1) + "…"
    } else {
        text.into()
    }
}
fn field<'a>(item: &'a Value, k: &str) -> &'a str {
    item[k].as_str().unwrap_or_default()
}
fn title(item: &Value, max: usize) -> String {
    let mut title = shorten(field(item, "title"), max);
    if let Some(year) = item["year"].as_i64() {
        title.push_str(&format!(" ({year})"))
    }
    title
}
fn genres(item: &Value) -> impl Iterator<Item = &str> {
    item["genres"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
}
fn details(item: &Value) -> String {
    let kind = match field(item, "type") {
        "movie" => "Фильм",
        "series" => "Сериал",
        _ => "Аниме",
    };
    let mut info = cut(
        &std::iter::once(kind)
            .chain(genres(item).take(3))
            .collect::<Vec<_>>()
            .join(" · "),
        180,
    );
    let rating = &item["rating"];
    if let (Some(v), Some(s)) = (rating["value"].as_f64(), rating["scale"].as_f64()) {
        info.push_str(&format!(" · ★ {v}/{s}"))
    }
    info
}
fn caption(item: &Value, saved: bool) -> String {
    let mut text = format!("{}\n{}", title(item, 320), details(item));
    if saved {
        text.push_str("\n✓ В избранном")
    }
    let desc = field(item, "shortDescription")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if !desc.is_empty() {
        text.push_str("\n\n");
        text.push_str(&shorten(&desc, 400))
    }
    text
}
pub(super) fn title_rows(bot: &Bot, items: &[Value]) -> Vec<Value> {
    items
        .iter()
        .map(|item| {
            let key = field(item, "mediaRef");
            let text = title(item, 46);
            if http::valid_ref(key) {
                json!([{"text":text,"callback_data":format!("card:{key}")}])
            } else {
                json!([{"text":text,"url":bot.media_url(field(item,"slug"),None,None)}])
            }
        })
        .collect()
}
pub(super) async fn fresh(app: &App, key: &Value) -> Option<Value> {
    tokio::time::timeout(
        Duration::from_secs(1),
        app.details(key.as_str()?, DetailView::Summary),
    )
    .await
    .ok()?
    .ok()?
    .map(|r| r.0)
}
async fn search(
    app: &App,
    name: &str,
    year: Option<u16>,
    limit: usize,
) -> Result<Vec<Value>, Problem> {
    let q = SearchQuery {
        title: Some(name.into()),
        year,
        limit: Some(limit),
        language: Some("ru".into()),
        ..Default::default()
    };
    http::search_cards(app, q, None).await
}
impl Bot {
    fn poster_url(&self, item: &Value) -> Option<String> {
        let src = field(&item["poster"], "url");
        static LOCAL: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(r"^/api/v1/media/assets/poster/[a-f0-9]{64}\.(webp|jpg|png)$").unwrap()
        });
        if LOCAL.is_match(src) {
            return Some(format!("{}{src}/telegram-v1.jpg", self.origin));
        }
        let mut url = Url::parse(src).ok().filter(dto::allowed)?;
        let path = url.path().to_ascii_lowercase();
        if url.query().is_some() || !(path.ends_with(".jpg") || path.ends_with(".jpeg")) {
            return None;
        }
        if url.host_str() == Some("image.tmdb.org") {
            url.set_path(&url.path().replace("/t/p/original/", "/t/p/w500/"))
        }
        Some(url.into())
    }
    fn buttons(&self, item: &Value) -> Vec<Value> {
        vec![
            json!([{"text":"Открыть в yaneMedia","url":self.media_url(field(item,"slug"),None,None),"style":"primary"}]),
            json!([{"text":"Поделиться","switch_inline_query_chosen_chat":{"query":title(item,90),"allow_user_chats":true,"allow_group_chats":true,"allow_channel_chats":true}}]),
        ]
    }
    fn result(&self, item: &Value, single: bool) -> Value {
        let title = title(item, 320);
        let len = title.encode_utf16().count();
        let buttons = self.buttons(item);
        let entities = json!([{"type":"text_link","offset":0,"length":len,"url":buttons[0][0]["url"]},{"type":"bold","offset":0,"length":len}]);
        let mut out = json!({"id":hash(field(item,"mediaRef")),"title":title,"description":details(item),"reply_markup":{"inline_keyboard":buttons}});
        let mut preview = json!({"is_disabled":true});
        if let Some(photo) = self.poster_url(item) {
            out["thumbnail_url"] = json!(photo);
            if !single {
                out["type"] = json!("photo");
                out["photo_url"] = json!(photo);
                out["caption"] = json!(caption(item, false));
                out["caption_entities"] = entities;
                return out;
            }
            preview = json!({"url":photo,"prefer_large_media":true,"show_above_text":true});
        }
        out["type"] = json!("article");
        out["input_message_content"] = json!({"message_text":caption(item,false),"entities":entities,"link_preview_options":preview});
        out
    }
    async fn resolve(&self, app: &App, refs: &[String]) -> Result<Vec<Option<Value>>, Problem> {
        let cards = match app.cards(refs).await {
            Ok(cards) => cards,
            Err(Problem::Unavailable(_) | Problem::Bad(_)) => return Ok(vec![None; refs.len()]),
            Err(e) => return Err(e),
        };
        Ok(join_all(cards.into_iter().map(|card| async move {
            let mut item = card?;
            let src = field(&item["poster"], "url");
            if (src.is_empty() || src.starts_with("/api/") || item["rating"].is_null())
                && let Some(summary) = fresh(app, &item["mediaRef"]).await
            {
                if self.poster_url(&summary).is_some() {
                    item["poster"] = summary["poster"].clone()
                }
                if item["rating"].is_null() {
                    item["rating"] = summary["rating"].clone()
                }
            }
            Some(item)
        }))
        .await)
    }
    async fn improve(&self, app: &App, items: &mut [Value]) -> Result<(), Problem> {
        let mut keys = vec![];
        let mut indices = vec![];
        for (i, item) in items.iter().enumerate() {
            let source = if item["type"] == "anime" {
                "https://shikimori.io/"
            } else {
                "https://image.tmdb.org/"
            };
            let key = field(item, "mediaRef");
            if http::valid_ref(key)
                && (items.len() == 1 || !field(&item["poster"], "url").starts_with(source))
            {
                keys.push(key.into());
                indices.push(i)
            }
        }
        for (i, item) in indices.into_iter().zip(self.resolve(app, &keys).await?) {
            if let Some(card) = item {
                items[i] = card
            }
        }
        Ok(())
    }
    pub async fn query(&self, app: &App, q: &Value) -> Sent {
        let id = field(q, "id");
        let Some(text) = q["query"].as_str().map(http::trim) else {
            return Ok(());
        };
        if id.is_empty() {
            return Ok(());
        }
        if !field(q, "offset").is_empty() || !(2..=100).contains(&text.encode_utf16().count()) {
            return self.inline(id, vec![]).await;
        }
        let items = if let Some(key) = text.strip_prefix("card:") {
            if !http::valid_ref(key) {
                return self.inline(id, vec![]).await;
            }
            self.resolve(app, &[key.into()])
                .await?
                .into_iter()
                .flatten()
                .collect::<Vec<_>>()
        } else {
            static DATE: LazyLock<Regex> =
                LazyLock::new(|| Regex::new(r"^(.+?)\s+\(([0-9]{4})\)$").unwrap());
            let (name, year) = DATE.captures(text).map_or((text, None), |c| {
                (
                    c.get(1).unwrap().as_str().trim_end_matches('…'),
                    c[2].parse().ok(),
                )
            });
            let mut found = match search(app, name, year, 10).await {
                Ok(items) => items,
                Err(Problem::Unavailable(_) | Problem::Bad(_)) => {
                    return self.inline(id, vec![]).await;
                }
                Err(e) => return Err(e.into()),
            };
            if year.is_some() {
                let exact = |v: &Value| title(v, 90).to_lowercase() == text.to_lowercase();
                if found.iter().any(exact) {
                    found.retain(exact)
                }
            }
            let mut items = unique(found);
            items.truncate(10);
            self.improve(app, &mut items).await?;
            items
        };
        self.inline(
            id,
            items
                .iter()
                .map(|v| self.result(v, items.len() == 1))
                .collect(),
        )
        .await
    }
    pub async fn search(&self, app: &App, chat: &str, name: &str) -> Sent {
        let name = http::trim(name);
        if !(2..=100).contains(&name.encode_utf16().count()) {
            return self
                .send(
                    chat,
                    "Отправь название длиной от 2 до 100 символов.",
                    vec![menu()],
                    None,
                )
                .await;
        }
        let mut found = search(app, name, None, 5).await?;
        found.truncate(5);
        if found.is_empty() {
            return self
                .send(
                    chat,
                    "Ничего не нашлось. Попробуй другое название или отправь его без года.",
                    vec![menu()],
                    None,
                )
                .await;
        }
        if found.len() == 1 {
            self.improve(app, &mut found).await?;
            return self.show(app, chat, &found[0]).await;
        }
        let mut rows = title_rows(self, &found);
        rows.push(menu());
        self.send(chat, "Результаты поиска", rows, None).await
    }
    pub async fn card(&self, app: &App, chat: &str, key: &str) -> Sent {
        if let Some(item) = &self.resolve(app, &[key.into()]).await?[0] {
            return self.show(app, chat, item).await;
        }
        let url = self.media_url(key, None, None);
        let open = json!([{"text":"Открыть в yaneMedia","style":"primary","url":url}]);
        self.send(
            chat,
            "Не удалось загрузить карточку. Её можно открыть на сайте.",
            vec![open, menu()],
            None,
        )
        .await
    }
    async fn show(&self, app: &App, chat: &str, item: &Value) -> Sent {
        let mut rows = self.buttons(item);
        let media = field(item, "mediaRef");
        let mut saved = false;
        if let Some((user, _)) = connected(&app.pool, chat).await? {
            saved = sqlx::query_scalar(
                "select exists(select 1 from favorites where user_id=$1::text::uuid and media_ref=$2)",
            ).bind(&user).bind(media).fetch_one(&app.pool).await?;
            if !saved && key(media) && media.len() <= 44 {
                rows[1].as_array_mut().unwrap().insert(0,json!({"text":"В избранное","callback_data":self.action(&user,&format!("save:{media}"))}));
            }
        } else {
            rows.push(json!([{"text":"Подключить аккаунт для избранного","url":format!("{}{PROFILE}",self.origin)}]))
        }
        rows.push(menu());
        let text = caption(item, saved);
        if let Some(photo) = self.poster_url(item) {
            self.poster(chat, &photo, &text, rows).await
        } else {
            self.send(chat, &text, rows, None).await
        }
    }
    pub async fn suggest(
        &self,
        pool: &PgPool,
        chat: &str,
        args: regex::Captures<'_>,
        edit: Option<i64>,
    ) -> Sent {
        let kind = &args[1];
        let page = &args[2];
        let seed = match args.get(3) {
            Some(m) => m.as_str().to_owned(),
            None => format!("{:016x}", getrandom::u64().map_err(|_| Problem::Internal)?),
        };
        let filter = args.get(4).map(|m| m.as_str());
        let mut items = match catalog::http::seo_items(pool, kind).await {
            Ok(Value::Array(items)) => unique(items),
            Err(CatalogError::Unpublished) => vec![],
            Err(e) => return Err(Problem::from(e).into()),
            _ => return Err(Problem::Internal.into()),
        };
        let mut choices = IndexMap::new();
        for name in items
            .iter()
            .flat_map(genres)
            .map(http::trim)
            .filter(|s| !s.is_empty())
        {
            choices.insert(hash(&name.to_lowercase())[..12].to_owned(), name.to_owned());
        }
        let all = json!([{"text":"Все жанры","callback_data":format!("watch:{kind}:0")}]);
        if page == "genres" {
            choices.sort_by_cached_key(|_, name| name.to_lowercase().replace('ё', "е"));
            let buttons:Vec<_>=choices.iter().map(|(id,name)|json!({"text":name,"callback_data":format!("watch:{kind}:0:{seed}:{id}")})).collect();
            let mut rows: Vec<_> = buttons.chunks(2).map(|pair| json!(pair)).collect();
            rows.extend([all, menu()]);
            return self
                .send(
                    chat,
                    if choices.is_empty() {
                        "Для этой категории пока нет жанров."
                    } else {
                        "Выбери жанр"
                    },
                    rows,
                    edit,
                )
                .await;
        }
        if let Some(id) = filter {
            items.retain(|v| {
                genres(v).any(|name| &hash(&http::trim(name).to_lowercase())[..12] == id)
            })
        }
        items.sort_by_cached_key(|v| Sha256::digest(format!("{seed}{}", field(v, "mediaRef"))));
        let offset = page.parse::<usize>().unwrap();
        if offset >= items.len() {
            return self
                .send(
                    chat,
                    "Сейчас нет вариантов для этой подборки.",
                    vec![all, watch(), menu()],
                    edit,
                )
                .await;
        }
        let mut rows = title_rows(self, &items[offset..items.len().min(offset + 3)]);
        if offset + 3 < items.len() {
            let next = format!(
                "watch:{kind}:{}:{seed}{}",
                offset + 3,
                filter.map_or(String::new(), |s| format!(":{s}"))
            );
            rows.push(json!([{"text":"Ещё варианты","callback_data":next}]));
        }
        if !choices.is_empty() {
            rows.push(json!([{"text":"По жанру","callback_data":format!("watch:{kind}:genres")}]))
        }
        rows.extend([watch(), menu()]);
        let mut heading = match kind {
            "movie" => "Фильмы",
            "series" => "Сериалы",
            _ => "Аниме",
        }
        .to_owned();
        if let Some(name) = filter.and_then(|id| choices.get(id)) {
            heading.push_str(&format!(" · {name}"))
        }
        self.send(chat, &heading, rows, edit).await
    }
}
fn unique(items: Vec<Value>) -> Vec<Value> {
    items
        .into_iter()
        .map(|v| (field(&v, "mediaRef").to_owned(), v))
        .collect::<IndexMap<_, _>>()
        .into_values()
        .collect()
}
