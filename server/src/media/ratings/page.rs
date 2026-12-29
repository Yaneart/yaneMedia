use super::*;
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use hmac::{Hmac, KeyInit, Mac};
use sha2::Sha256;
use std::{
    sync::LazyLock,
    time::{SystemTime, UNIX_EPOCH},
};

fn signer() -> Hmac<Sha256> {
    static KEY: LazyLock<Vec<u8>> = LazyLock::new(|| match std::env::var("CURSOR_SECRET") {
        Ok(s) if s.len() >= 32 => s.into_bytes(),
        _ => {
            let mut key = vec![0; 32];
            getrandom::fill(&mut key).expect("cursor secret");
            key
        }
    });
    Hmac::new_from_slice(&KEY).expect("HMAC key")
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64
}

struct Scope<'a> {
    collection: &'a str,
    handle: &'a str,
    binding: Option<String>,
}

impl Scope<'_> {
    fn encode(&self, row: &Row) -> String {
        let mut payload = json!({
            "version":2,"collection":self.collection,"handle":self.handle,
            "addedAt":row.2,"mediaRef":row.0,"expiresAt":now()+3600000
        });
        if let Some(binding) = &self.binding {
            payload["owner"] = json!(binding);
        }
        let encoded = B64.encode(payload.to_string());
        let signature = signer()
            .chain_update(encoded.as_bytes())
            .finalize()
            .into_bytes();
        format!("{encoded}.{}", B64.encode(signature))
    }

    fn decode(&self, cursor: &str) -> Option<(String, String)> {
        let (encoded, sig) = cursor.split_once('.')?;
        signer()
            .chain_update(encoded.as_bytes())
            .verify_slice(&B64.decode(sig).ok()?)
            .ok()?;
        let body: Value = serde_json::from_slice(&B64.decode(encoded).ok()?).ok()?;
        let date = body["addedAt"].as_str()?;
        let key = body["mediaRef"].as_str()?;
        let len = match body["version"].as_u64()? {
            1 => 24,
            2 => 27,
            _ => return None,
        };
        if body["collection"] != self.collection
            || body["handle"] != self.handle
            || body
                .get("owner")
                .is_some_and(|v| v.as_str() != self.binding.as_deref())
            || body["expiresAt"].as_u64()? <= now()
            || !key.starts_with("work_")
            || !http::valid_ref(key)
            || date.len() != len
            || !date.ends_with('Z')
            || time::OffsetDateTime::parse(date, &time::format_description::well_known::Rfc3339)
                .is_err()
        {
            return None;
        }
        Some((date.into(), key.into()))
    }
}

async fn public_owner(app: &App, collection: &str, name: &str) -> Result<Option<String>, Problem> {
    Ok(sqlx::query_scalar(
        "select id::text from users where lower(handle)=$1 and
       case when $2='ratings' then ratings_public else favorites_public end",
    )
    .bind(name)
    .bind(collection)
    .fetch_optional(&app.pool)
    .await?)
}

pub(in crate::media) async fn public(
    app: &App,
    collection: &str,
    name: &str,
    query: &str,
) -> Result<Response, Problem> {
    page(app, collection, name, None, query).await
}

pub(super) async fn list(
    State(app): State<Arc<App>>,
    req: Request,
) -> Result<Response, auth::Denied> {
    let owner = Session::required(&app.pool, req.headers()).await?;
    Ok(page(
        &app,
        "ratings",
        &format!("owner:{}", owner.id),
        Some(owner.id),
        req.uri().query().unwrap_or_default(),
    )
    .await
    .unwrap_or_else(IntoResponse::into_response))
}

async fn page(
    app: &App,
    collection: &str,
    handle: &str,
    private: Option<String>,
    query: &str,
) -> Result<Response, Problem> {
    let (mut limit, mut cursor) = (None, None);
    for (key, v) in url::form_urlencoded::parse(query.as_bytes()) {
        match key.as_ref() {
            "limit" if limit.is_none() => {
                limit = Some(
                    v.parse::<i64>()
                        .ok()
                        .filter(|n| (1..=50).contains(n))
                        .ok_or(http::INVALID)?,
                )
            }
            "cursor" if cursor.is_none() && (1..=2048).contains(&v.len()) => cursor = Some(v),
            "cursor" | "limit" => return Err(http::INVALID),
            _ => return Err(Problem::Bad("Укажите только разрешённые параметры запроса")),
        }
    }
    let limit = limit.unwrap_or(20);
    let (owner_id, binding) = if let Some(id) = private {
        (id, None)
    } else {
        let Some(id) = public_owner(app, collection, handle).await? else {
            return Ok(profiles::missing());
        };
        let digest = signer()
            .chain_update(format!("profile:{handle}:{id}"))
            .finalize()
            .into_bytes();
        (id, Some(B64.encode(digest)))
    };
    let scope = Scope {
        collection,
        handle,
        binding,
    };
    let owner = &owner_id;
    let (date, key) = if let Some(c) = cursor {
        let Some((date, key)) = scope.decode(&c) else {
            return Ok(error(
                S::BAD_REQUEST,
                "CURSOR_INVALID",
                "Курсор недействителен или истёк",
            ));
        };
        (Some(date), Some(key))
    } else {
        (None, None)
    };
    if scope.binding.is_none() {
        registry::canonicalize_user_media(&app.pool, stale(&app.pool, owner).await?, owner).await?;
    }
    let load = || {
        sqlx::query_as::<_, Row>(if collection == "favorites" {
            include_str!("favorites.sql")
        } else {
            concat!(
                include_str!("select.sql"),
                "
            and ($2::text is null or (created_at,media_ref)<(coalesce((
                select created_at from ratings where length($2::text)=24
                and user_id=$1::text::uuid and media_ref=$3
                and date_trunc('milliseconds',created_at)=$2::text::timestamptz
            ),$2::text::timestamptz),$3))
            order by created_at desc,media_ref desc limit $4"
            )
        })
        .bind(owner)
        .bind(&date)
        .bind(&key)
        .bind(limit + 1)
        .fetch_all(&app.pool)
    };
    let limit = limit as usize;
    let mut rows = load().await?;
    // Registration may fold a rating outside this page into its target on the
    // page, changing the value, creation time and cursor even if the key stays.
    for _ in 0..3 {
        let refs: Vec<_> = rows.iter().take(limit).map(|r| r.0.clone()).collect();
        let cards = app.cards(&refs).await?;
        if !refs.is_empty() {
            rows = load().await?;
        }
        let more = rows.len() > limit;
        rows.truncate(limit);
        if rows.iter().map(|r| &r.0).ne(&refs) {
            continue;
        }
        if scope.binding.is_some()
            && public_owner(app, collection, handle).await?.as_ref() != Some(owner)
        {
            return Ok(profiles::missing());
        }
        let items: Vec<_> = rows
            .iter()
            .zip(cards)
            .filter_map(|(row, card)| {
                card.map(|media| {
                    if collection == "favorites" {
                        media
                    } else {
                        dto(row, media)
                    }
                })
            })
            .collect();
        let next = rows.last().filter(|_| more).map(|r| scope.encode(r));
        return Ok(data(json!({"items":items,"nextCursor":next})));
    }
    Err(Problem::Unavailable(
        "Media catalog is temporarily unavailable",
    ))
}
