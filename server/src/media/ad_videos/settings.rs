use super::*;
use crate::media::http::{INVALID, trim};
use regex::Regex;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use std::sync::LazyLock;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Settings {
    enabled: bool,
    video_urls: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    click_urls: Option<Vec<Option<String>>>,
    preroll_enabled: bool,
    midroll_enabled: bool,
    skip_after_seconds: i32,
    midroll_interval_minutes: i32,
}

fn clip_id(url: &str) -> String {
    digest(url.as_bytes())
}

async fn load(pool: &PgPool) -> Result<Settings, auth::Denied> {
    let row = sqlx::query("SELECT * FROM playback_ad_settings WHERE id=1")
        .fetch_optional(pool)
        .await
        .map_err(|_| auth::Denied::Database)?;
    Ok(match row {
        Some(r) => Settings {
            enabled: r.get("enabled"),
            video_urls: r.get("video_urls"),
            click_urls: r.get("click_urls"),
            preroll_enabled: r.get("preroll_enabled"),
            midroll_enabled: r.get("midroll_enabled"),
            skip_after_seconds: r.get("skip_after_seconds"),
            midroll_interval_minutes: r.get("midroll_interval_minutes"),
        },
        None => Settings {
            enabled: false,
            video_urls: vec![],
            click_urls: None,
            preroll_enabled: true,
            midroll_enabled: false,
            skip_after_seconds: 8,
            midroll_interval_minutes: 30,
        },
    })
}

pub(super) async fn read(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
) -> Result<Response, auth::Denied> {
    Session::required(&app.pool, &headers)
        .await?
        .require_admin()?;
    Ok(response(S::OK, json!({"data":load(&app.pool).await?})))
}

pub(super) async fn active(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
) -> Result<Response, auth::Denied> {
    let none = || response(S::OK, json!({"data":null}));
    if Session::optional(&app.pool, &headers)
        .await?
        .is_some_and(|s| s.sponsor)
    {
        return Ok(none());
    }
    let settings = load(&app.pool).await?;
    if !settings.enabled || settings.video_urls.is_empty() {
        return Ok(none());
    }
    let mut data = json!(settings);
    data.as_object_mut().unwrap().remove("enabled");
    data["clipIds"] = json!(
        settings
            .video_urls
            .iter()
            .map(|s| clip_id(s))
            .collect::<Vec<_>>()
    );
    Ok(response(S::OK, json!({"data":data})))
}

fn https(value: &str) -> bool {
    value
        .get(..8)
        .is_some_and(|v| v.eq_ignore_ascii_case("https://"))
        && !value[8..].starts_with(['/', '?', '#'])
        && !value.contains(|c: char| {
            matches!(c, '\0' | '\\' | '\u{feff}') || c.is_whitespace() && c != '\u{85}'
        })
        && Url::parse(value).is_ok_and(|u| u.username().is_empty() && u.password().is_none())
}

async fn local(value: &str) -> Result<bool, Problem> {
    static VIDEO: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"^/playback/ads/videos/([0-9a-f]{64})/(?:[a-zA-Z0-9_.!~*'()-]|%[0-9A-F]{2})+\.mp4$",
        )
        .unwrap()
    });
    let Some(parts) = VIDEO.captures(value) else {
        return Ok(false);
    };
    let path = root()
        .map_err(|_| Problem::Internal)?
        .join(format!("{}.mp4", &parts[1]));
    match tokio::fs::metadata(path).await {
        Ok(m) => Ok(m.is_file()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(_) => Err(Problem::Internal),
    }
}

async fn validate(mut body: Value) -> Result<Settings, Problem> {
    let fields = [
        "enabled",
        "videoUrls",
        "clickUrls",
        "prerollEnabled",
        "midrollEnabled",
        "skipAfterSeconds",
        "midrollIntervalMinutes",
    ];
    if !body
        .as_object()
        .is_some_and(|o| !o.is_empty() && o.keys().all(|k| fields.contains(&k.as_str())))
    {
        return Err(Problem::Bad(
            "Укажите только разрешённые поля для изменения",
        ));
    }
    for (key, min, max) in [
        ("skipAfterSeconds", 0, 3600),
        ("midrollIntervalMinutes", 1, 1440),
    ] {
        let n = body[key].as_f64().ok_or(INVALID)?;
        if n.fract() != 0. || !(min as f64..=max as f64).contains(&n) {
            return Err(INVALID);
        }
        body[key] = json!(n as i32);
    }
    let clicks = body.as_object_mut().unwrap().remove("clickUrls");
    let mut s: Settings = serde_json::from_value(body).map_err(|_| INVALID)?;
    if s.video_urls.iter().any(|v| auth::dto_length(v) > 4096)
        || clicks.as_ref().is_some_and(|v| !v.is_array())
    {
        return Err(INVALID);
    }
    for url in &mut s.video_urls {
        *url = trim(url).into();
        if url.starts_with('/') {
            if !local(url).await? {
                return Err(Problem::Bad(
                    "Загруженный ролик не найден. Выберите файл заново.",
                ));
            }
        } else if !https(url) {
            return Err(Problem::Bad(
                "Укажите прямую HTTPS-ссылку на рекламное видео.",
            ));
        }
    }
    if let Some(Value::Array(values)) = clicks {
        if values.len() != s.video_urls.len() {
            return Err(Problem::Bad(
                "Для каждого ролика укажите ссылку для перехода или оставьте поле пустым.",
            ));
        }
        let mut links = Vec::new();
        for value in values {
            if value.is_null() {
                links.push(None);
                continue;
            }
            let bad = Problem::Bad("Укажите HTTPS-ссылку для перехода по рекламе.");
            let Some(v) = value.as_str() else {
                return Err(bad);
            };
            if v.encode_utf16().count() > 4096 || !https(trim(v)) {
                return Err(bad);
            }
            links.push(Some(trim(v).to_owned()));
        }
        if links.iter().any(Option::is_some) {
            s.click_urls = Some(links)
        }
    }
    if s.enabled && s.video_urls.is_empty() {
        return Err(Problem::Bad("Добавьте хотя бы один рекламный ролик."));
    }
    if s.enabled && !s.preroll_enabled && !s.midroll_enabled {
        return Err(Problem::Bad("Выберите хотя бы один режим показа."));
    }
    Ok(s)
}

async fn store(pool: &PgPool, s: &Settings) -> Result<(), sqlx::Error> {
    let mut tx = pool.begin().await?;
    sqlx::query(
        "INSERT INTO playback_ad_clips(id,video_url)
         SELECT encode(sha256(convert_to(url,'UTF8')),'hex'),url
         FROM (SELECT DISTINCT unnest($1::text[]) AS url) clips ORDER BY url COLLATE \"C\"
         ON CONFLICT DO NOTHING",
    )
    .bind(&s.video_urls)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO playback_ad_settings(
            id,enabled,video_urls,click_urls,preroll_enabled,midroll_enabled,
            skip_after_seconds,midroll_interval_minutes)
        VALUES(1,$1,$2,$3,$4,$5,$6,$7) ON CONFLICT(id) DO UPDATE SET
            enabled=$1,video_urls=$2,click_urls=$3,preroll_enabled=$4,midroll_enabled=$5,
            skip_after_seconds=$6,midroll_interval_minutes=$7",
    )
    .bind(s.enabled)
    .bind(&s.video_urls)
    .bind(&s.click_urls)
    .bind(s.preroll_enabled)
    .bind(s.midroll_enabled)
    .bind(s.skip_after_seconds)
    .bind(s.midroll_interval_minutes)
    .execute(&mut *tx)
    .await?;
    tx.commit().await
}

pub(super) async fn save(
    State(app): State<Arc<App>>,
    Extension(origin): Extension<HeaderValue>,
    req: Request,
) -> Result<Response, auth::Denied> {
    Session::required(&app.pool, req.headers())
        .await?
        .require_admin()?;
    auth::csrf(req.method(), req.headers(), &origin)?;
    let (_, body) = match auth::json_body(req).await {
        Ok(v) => v,
        Err(r) => return Ok(r),
    };
    let s = match validate(body).await {
        Ok(v) => v,
        Err(e) => return Ok(e.into_response()),
    };
    store(&app.pool, &s)
        .await
        .map_err(|_| auth::Denied::Database)?;
    Ok(response(S::OK, json!({"data":s})))
}
