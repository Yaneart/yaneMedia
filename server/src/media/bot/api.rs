use super::*;
use hmac::{Hmac, KeyInit, Mac};

pub(in crate::media) struct Bot {
    pub username: String,
    pub secret: String,
    pub origin: String,
    pub polling: bool,
    #[cfg(feature = "contract-fixtures")]
    pub fixture: bool,
    base: String,
    client: reqwest::Client,
}
pub(in crate::media) enum Failure {
    Api(u16, u64),
    App(Problem),
}
impl From<Problem> for Failure {
    fn from(e: Problem) -> Self {
        Self::App(e)
    }
}
impl From<sqlx::Error> for Failure {
    fn from(e: sqlx::Error) -> Self {
        Self::App(e.into())
    }
}
pub(super) type Sent = Result<(), Failure>;

impl Bot {
    pub fn load() -> Option<Self> {
        let env = |name| std::env::var(name).unwrap_or_default().trim().to_owned();
        let token = env("TELEGRAM_BOT_TOKEN");
        let username = env("TELEGRAM_BOT_USERNAME");
        let secret = env("TELEGRAM_BOT_WEBHOOK_SECRET");
        let origin = env("TELEGRAM_BOT_SITE_ORIGIN");
        if [&token, &username, &secret, &origin]
            .iter()
            .all(|v| v.is_empty())
        {
            return None;
        }
        let site = Url::parse(&origin).expect("invalid bot origin");
        assert!(
            site.scheme() == "https"
                && site.origin().ascii_serialization() == origin
                && Regex::new(r"^[0-9]+:[A-Za-z0-9_-]{25,}$")
                    .unwrap()
                    .is_match(&token)
                && Regex::new(r"(?i-u)^[a-z][a-z0-9_]{2,29}bot$")
                    .unwrap()
                    .is_match(&username)
                && (32..=256).contains(&secret.len())
                && key(&secret),
            "invalid bot configuration"
        );
        let polling = match env("TELEGRAM_BOT_UPDATES").as_str() {
            "" | "webhook" => false,
            "polling" => true,
            _ => panic!("invalid bot updates mode"),
        };
        let base = format!("https://api.telegram.org/bot{token}");
        #[cfg(feature = "contract-fixtures")]
        let fixture = token == "123:fixture_only_contract_bot_token" && env("NODE_ENV") == "test";
        #[cfg(feature = "contract-fixtures")]
        let base = if fixture {
            "http://127.0.0.1:3303".into()
        } else {
            base
        };
        let _ = tokio_rustls::rustls::crypto::aws_lc_rs::default_provider().install_default();
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            .build()
            .expect("bot HTTP client");
        Some(Self {
            username,
            secret,
            origin,
            base,
            client,
            polling,
            #[cfg(feature = "contract-fixtures")]
            fixture,
        })
    }
    pub fn action(&self, user: &str, data: &str) -> String {
        let mac = Hmac::<Sha256>::new_from_slice(self.secret.as_bytes())
            .unwrap()
            .chain_update(format!("{user}:{data}"))
            .finalize()
            .into_bytes();
        format!("{data}:{}", &B64.encode(mac)[..12])
    }
    pub fn media_url(&self, slug: &str, episode: Option<i64>, season: Option<i64>) -> String {
        let mut url = Url::parse(&self.origin).unwrap();
        url.path_segments_mut().unwrap().extend(["media", slug]);
        for (k, n) in [("episode", episode.filter(|&n| n != 0)), ("season", season)] {
            if let Some(n) = n {
                url.query_pairs_mut().append_pair(k, &n.to_string());
            }
        }
        url.into()
    }

    async fn request(&self, method: &str, body: Value) -> Result<Value, Failure> {
        let timeout = match method {
            "sendPhoto" => 15,
            "getUpdates" => 35,
            _ => 5,
        };
        let res = self
            .client
            .post(format!("{}/{method}", self.base))
            .timeout(Duration::from_secs(timeout))
            .header(CONTENT_TYPE, "application/json")
            .body(body.to_string())
            .send()
            .await
            .map_err(|_| Failure::Api(502, 5))?;
        let status = res.status();
        if !status.is_success() && status != S::TOO_MANY_REQUESTS {
            return Err(Failure::Api(status.as_u16(), 5));
        }
        let mut data = res
            .bytes()
            .await
            .ok()
            .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
            .unwrap_or_default();
        if status == S::TOO_MANY_REQUESTS {
            return Err(Failure::Api(
                429,
                data["parameters"]["retry_after"].as_u64().unwrap_or(5),
            ));
        }
        if data["ok"] != true {
            return Err(Failure::Api(502, 5));
        }
        Ok(data["result"].take())
    }
    pub async fn send(&self, chat: &str, text: &str, rows: Vec<Value>, edit: Option<i64>) -> Sent {
        let mut body = json!({"chat_id":chat,"text":text,"entities":bold(text),"link_preview_options":{"is_disabled":true},
            "reply_markup":{"inline_keyboard":rows}});
        let method = if let Some(id) = edit {
            body["message_id"] = json!(id);
            "editMessageText"
        } else {
            body["protect_content"] = json!(true);
            "sendMessage"
        };
        self.request(method, body).await.map(drop)
    }
    pub async fn poster(&self, chat: &str, url: &str, text: &str, rows: Vec<Value>) -> Sent {
        let body = json!({"chat_id":chat,"photo":url,"caption":text,"protect_content":true,"caption_entities":bold(text),"reply_markup":{"inline_keyboard":rows}});
        match self.request("sendPhoto", body).await {
            Err(Failure::Api(400, _)) => self.send(chat, text, rows, None).await,
            other => other.map(drop),
        }
    }
    pub async fn answer(&self, id: &str, text: &str) -> Sent {
        let mut body = json!({"callback_query_id":id});
        if !text.is_empty() {
            body["text"] = json!(text)
        }
        self.request("answerCallbackQuery", body).await.map(drop)
    }
    pub async fn inline(&self, id: &str, results: Vec<Value>) -> Sent {
        self.request(
            "answerInlineQuery",
            json!({"inline_query_id":id,"results":results,"cache_time":30}),
        )
        .await
        .map(drop)
    }

    pub async fn poll(self: Arc<Self>, app: Arc<App>, stop: CancellationToken) {
        let mut offset = None;
        while self.read_updates(&app, &stop, &mut offset).await.is_err() {
            eprintln!("Telegram polling lost its database session");
            if stop
                .run_until_cancelled(tokio::time::sleep(Duration::from_secs(5)))
                .await
                .is_none()
            {
                break;
            }
        }
    }

    async fn read_updates(
        &self,
        app: &App,
        stop: &CancellationToken,
        offset: &mut Option<i64>,
    ) -> sqlx::Result<()> {
        // A dedicated session owns the lock. Wait for the previous poller to stop.
        let acquire = async {
            let mut lease = app.pool.acquire().await?;
            lease.close_on_drop();
            sqlx::query("select pg_advisory_lock(700710)")
                .execute(&mut *lease)
                .await?;
            Ok::<_, sqlx::Error>(lease)
        };
        let Some(mut lease) = stop.run_until_cancelled(acquire).await.transpose()? else {
            return Ok(());
        };
        loop {
            let mut body =
                json!({"timeout":25,"allowed_updates":["message","callback_query","inline_query"]});
            if let Some(n) = *offset {
                body["offset"] = json!(n)
            }
            let Some(batch) = stop
                .run_until_cancelled(self.request("getUpdates", body))
                .await
            else {
                return Ok(());
            };
            sqlx::query("select 1").execute(&mut *lease).await?;
            let result = async {
                let batch = batch?;
                let items = batch.as_array().ok_or(Failure::Api(502, 5))?;
                if items.is_empty() {
                    *offset = None
                }
                for update in items {
                    if stop.is_cancelled() {
                        break;
                    }
                    let next = update["update_id"]
                        .as_i64()
                        .and_then(|i| i.checked_add(1))
                        .ok_or(Failure::Api(502, 5))?;
                    self.handle(app, update).await?;
                    *offset = Some(next);
                }
                Ok::<_, Failure>(())
            }
            .await;
            if let Err(e) = result {
                let delay = match e {
                    Failure::Api(_, n) => n.max(5),
                    _ => 5,
                };
                eprintln!("Telegram polling failed");
                if stop
                    .run_until_cancelled(tokio::time::sleep(Duration::from_secs(delay)))
                    .await
                    .is_none()
                {
                    return Ok(());
                }
            }
        }
    }
}
fn bold(text: &str) -> Value {
    json!([{"type":"bold","offset":0,"length":text.split('\n').next().unwrap().encode_utf16().count()}])
}
