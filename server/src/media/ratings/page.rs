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

fn encode(owner: &str, row: &Row) -> String {
    let payload = json!({"version":2,"collection":"ratings","handle":format!("owner:{owner}"),"addedAt":row.2,"mediaRef":row.0,"expiresAt":now()+3600000});
    let encoded = B64.encode(payload.to_string());
    let signature = signer()
        .chain_update(encoded.as_bytes())
        .finalize()
        .into_bytes();
    format!("{encoded}.{}", B64.encode(signature))
}

fn decode(owner: &str, cursor: &str) -> Option<(String, String)> {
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
    if body["collection"] != "ratings"
        || body["handle"] != format!("owner:{owner}")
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

pub(super) async fn list(
    State(app): State<Arc<App>>,
    req: Request,
) -> Result<Response, auth::Denied> {
    let owner = Session::required(&app.pool, req.headers()).await?;
    Ok(page(&app, &owner.id, req.uri().query().unwrap_or_default())
        .await
        .unwrap_or_else(IntoResponse::into_response))
}

async fn page(app: &App, owner: &str, query: &str) -> Result<Response, Problem> {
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
    let (date, key) = if let Some(c) = cursor {
        let Some((date, key)) = decode(owner, &c) else {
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
    registry::canonicalize_user_media(&app.pool, stale(&app.pool, owner).await?, owner).await?;
    let load = || {
        sqlx::query_as::<_, Row>(concat!(
            include_str!("select.sql"),
            "
            and ($2::text is null or (created_at,media_ref)<(coalesce((
                select created_at from ratings where length($2::text)=24
                and user_id=$1::text::uuid and media_ref=$3
                and date_trunc('milliseconds',created_at)=$2::text::timestamptz
            ),$2::text::timestamptz),$3))
            order by created_at desc,media_ref desc limit $4"
        ))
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
        let items: Vec<_> = rows
            .iter()
            .zip(cards)
            .filter_map(|(row, card)| card.map(|media| dto(row, media)))
            .collect();
        let next = rows.last().filter(|_| more).map(|r| encode(owner, r));
        return Ok(data(json!({"items":items,"nextCursor":next})));
    }
    Err(Problem::Unavailable(
        "Media catalog is temporarily unavailable",
    ))
}
