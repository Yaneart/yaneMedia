use super::*;
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use std::time::Duration;
use web_push_native::{
    WebPushBuilder,
    jwt_simple::algorithms::{ECDSAP256PublicKeyLike, ES256KeyPair},
    p256::PublicKey,
};

pub(super) struct Push {
    pub public: String,
    key: ES256KeyPair,
    contact: String,
    client: reqwest::Client,
    #[cfg(feature = "contract-fixtures")]
    fixture: bool,
}

fn endpoint(raw: &str) -> Option<Url> {
    let url = Url::parse(raw).ok()?;
    let host = url.host_str()?;
    (url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().unwrap_or_default().is_empty()
        && !raw.contains('\0')
        && (matches!(
            host,
            "fcm.googleapis.com" | "updates.push.services.mozilla.com"
        ) || host.ends_with(".push.apple.com")
            || host.ends_with(".notify.windows.com")))
    .then_some(url)
}

pub(super) struct Subscription<'a> {
    endpoint: &'a str,
    auth: &'a str,
    p256dh: &'a str,
}
impl<'a> Subscription<'a> {
    pub fn parse(v: &'a Value) -> Result<Self, Problem> {
        let valid = |s: &str, n| {
            s.len() == n
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        };
        Ok(Self {
            endpoint: v["endpoint"]
                .as_str()
                .filter(|s| s.chars().count() <= 2048)
                .ok_or(http::INVALID)?,
            auth: v["auth"]
                .as_str()
                .filter(|s| valid(s, 22))
                .ok_or(http::INVALID)?,
            p256dh: v["p256dh"]
                .as_str()
                .filter(|s| s.starts_with('B') && valid(s, 87))
                .ok_or(http::INVALID)?,
        })
    }
    pub async fn save(
        &self,
        tx: &mut sqlx::PgConnection,
        hash: &str,
        public: &str,
    ) -> Result<(), Problem> {
        endpoint(self.endpoint).ok_or(Problem::Bad("Unsupported push subscription"))?;
        sqlx::query(
            "delete from push_subscriptions
            where (session_hash=$1 and (endpoint,auth,p256dh,vapid_public_key)<>($2,$3,$4,$5))
            or (session_hash<>$1 and (endpoint,auth,p256dh)=($2,$3,$4))",
        )
        .bind(hash)
        .bind(self.endpoint)
        .bind(self.auth)
        .bind(self.p256dh)
        .bind(public)
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            "insert into push_subscriptions(session_hash,endpoint,auth,p256dh,vapid_public_key)
            values($1,$2,$3,$4,$5) on conflict do nothing",
        )
        .bind(hash)
        .bind(self.endpoint)
        .bind(self.auth)
        .bind(self.p256dh)
        .bind(public)
        .execute(&mut *tx)
        .await?;
        sqlx::query("select from push_subscriptions where session_hash=$1 and endpoint=$2")
            .bind(hash)
            .bind(self.endpoint)
            .fetch_optional(tx)
            .await?
            .ok_or(Problem::Conflict("Push subscription is unavailable"))?;
        Ok(())
    }
}

impl Push {
    pub fn load() -> Option<Self> {
        let env = |name| std::env::var(name).unwrap_or_default().trim().to_owned();
        let public = env("WEB_PUSH_PUBLIC_KEY");
        let private = env("WEB_PUSH_PRIVATE_KEY");
        let contact = env("WEB_PUSH_CONTACT");
        if public.is_empty() && private.is_empty() && contact.is_empty() {
            return None;
        }
        let key = B64
            .decode(private)
            .ok()
            .and_then(|b| ES256KeyPair::from_bytes(&b).ok())
            .expect("Invalid Web Push private key");
        assert!(
            B64.encode(key.public_key().public_key().to_bytes_uncompressed()) == public
                && Url::parse(&contact).is_ok_and(|u| matches!(u.scheme(), "mailto" | "https")),
            "Invalid Web Push configuration"
        );
        let _ = tokio_rustls::rustls::crypto::aws_lc_rs::default_provider().install_default();
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(5))
            .retry(reqwest::retry::never())
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            .build()
            .expect("Push client");
        Some(Self {
            public,
            key,
            contact,
            client,
            #[cfg(feature = "contract-fixtures")]
            fixture: env("NODE_ENV") == "test" && env("TEST_NOTIFICATIONS") == "1",
        })
    }

    async fn transmit(
        &self,
        sub: &Subscription<'_>,
        tag: &str,
        payload: &str,
        ttl: i64,
    ) -> Option<S> {
        let url = endpoint(sub.endpoint)?;
        let key = PublicKey::from_sec1_bytes(&B64.decode(sub.p256dh).ok()?).ok()?;
        let auth = B64.decode(sub.auth).ok()?.try_into().ok()?;
        let request = WebPushBuilder::new(url.as_str().parse().ok()?, key, auth)
            .with_vapid(&self.key, &self.contact)
            .build(payload)
            .ok()?;
        let (mut parts, body) = request.into_parts();
        parts.headers.insert("ttl", ttl.into());
        parts
            .headers
            .insert("topic", tag.replace('-', "").parse().ok()?);
        #[cfg(not(feature = "contract-fixtures"))]
        let target = url.as_str();
        #[cfg(feature = "contract-fixtures")]
        let target = if self.fixture {
            format!("http://127.0.0.1:3303/push{}", url.path())
        } else {
            url.into()
        };
        self.client
            .post(target)
            .headers(parts.headers)
            .body(body)
            .send()
            .await
            .ok()
            .map(|r| r.status())
    }

    pub async fn social(
        &self,
        pool: &PgPool,
        user: &str,
        payload: Value,
        ttl: i64,
    ) -> Result<(), Problem> {
        let rows = sqlx::query(
            "select p.* from push_subscriptions p join sessions s on s.token_hash=p.session_hash
             join users u on u.id=s.user_id
             where s.user_id=$1::uuid and s.expires_at>now() and u.push_notifications_enabled
             and p.vapid_public_key=$2 and (u.banned_at is null or u.banned_until<=now())",
        )
        .bind(user)
        .bind(&self.public)
        .fetch_all(pool)
        .await?;
        let tag = payload["tag"].as_str().unwrap();
        let body = payload.to_string();
        let sends = rows.iter().map(|r| async {
            let sub = Subscription {
                endpoint: r.get("endpoint"),
                auth: r.get("auth"),
                p256dh: r.get("p256dh"),
            };
            match self.transmit(&sub, tag, &body, ttl).await {
                Some(S::NOT_FOUND | S::GONE) => {
                    self.remove(pool, r.get("session_hash"), &sub).await?;
                }
                Some(s) if s.is_success() => (),
                _ => eprintln!("Social Web Push failed"),
            }
            Ok::<_, Problem>(())
        });
        futures_util::future::join_all(sends)
            .await
            .into_iter()
            .collect()
    }

    async fn remove(
        &self,
        pool: &PgPool,
        hash: &str,
        sub: &Subscription<'_>,
    ) -> Result<(), Problem> {
        // A replacement on the same endpoint can race this response.
        sqlx::query(
            "delete from push_subscriptions where session_hash=$1 and endpoint=$2
                         and auth=$3 and p256dh=$4 and vapid_public_key=$5",
        )
        .bind(hash)
        .bind(sub.endpoint)
        .bind(sub.auth)
        .bind(sub.p256dh)
        .bind(&self.public)
        .execute(pool)
        .await?;
        Ok(())
    }
    pub async fn drain(&self, app: &App) -> Result<(), Problem> {
        let rows = sqlx::query(include_str!("claim.sql"))
            .bind(&self.public)
            .fetch_all(&app.pool)
            .await?;
        for group in rows.chunks(10) {
            for result in
                futures_util::future::join_all(group.iter().map(|r| self.release(app, r))).await
            {
                result?
            }
        }
        Ok(())
    }

    async fn release(&self, app: &App, r: &sqlx::postgres::PgRow) -> Result<(), Problem> {
        let ttl = i64::from(r.get::<i32, _>("ttl"));
        if ttl < 30 || r.get::<Option<bool>, _>("canSend") != Some(true) {
            return Ok(());
        }
        let sub = Subscription {
            endpoint: r.get("endpoint"),
            auth: r.get("auth"),
            p256dh: r.get("p256dh"),
        };
        let id: &str = r.get("id");
        let hash: &str = r.get("sessionHash");
        let mut payload = json!({
            "tag":id, "title":r.get::<&str,_>("title"),
            "body":scheduler::body(r.get("event"),r.get("season"),r.get("episode")),
            "path":format!("/media/{}",delivery::component(r.get("slug")))
        });
        for (field, width) in [("backdropUrl", 780), ("posterUrl", 342)] {
            if let Some(image) = r
                .get::<Option<&str>, _>(field)
                .and_then(|s| image(app, s, width))
            {
                payload["image"] = image;
                break;
            }
        }
        match self.transmit(&sub, id, &payload.to_string(), ttl).await {
            Some(S::GONE | S::NOT_FOUND) => self.remove(&app.pool, hash, &sub).await?,
            Some(S::TOO_MANY_REQUESTS) if ttl > 300 => {
                sqlx::query(
                    "insert into push_deliveries(notification_id,session_hash,release_date,available_at)
                     select n.id,p.session_hash,n.release_date,now()+interval '5 minutes'
                     from release_notifications n join push_subscriptions p on p.session_hash=$1
                     where n.id=$2::uuid and n.release_date=$3::date and p.endpoint=$4
                     on conflict do nothing",
                )
                .bind(hash).bind(id).bind(r.get::<&str,_>("releaseDate")).bind(sub.endpoint).execute(&app.pool).await?;
            }
            Some(s) if s.is_success() => (),
            _ => eprintln!("Release Web Push failed"),
        }
        Ok(())
    }
}

fn image(app: &App, src: &str, width: u16) -> Option<Value> {
    let mut url = if let Some(q) = src.strip_prefix("/api/v1/media/artwork/external?") {
        Url::parse(
            &url::form_urlencoded::parse(q.as_bytes())
                .find(|(k, _)| k == "url")?
                .1,
        )
        .ok()?
    } else {
        Url::parse(src).ok()?
    };
    if !dto::allowed(&url) {
        return None;
    }
    if matches!(
        url.host_str(),
        Some("image.tmdb.org" | "media.themoviedb.org")
    ) && let Some((size, tail)) = url.path().strip_prefix("/t/p/")?.split_once('/')
        && (size == "original"
            || size
                .strip_prefix('w')
                .is_some_and(|s| s.parse::<u32>().is_ok()))
    {
        url.set_path(&format!("/t/p/w{width}/{tail}"));
    }
    let img = app.image(Some(url.as_str()))?;
    (img["url"].as_str()?.encode_utf16().count() <= 1536).then(|| img["url"].clone())
}
