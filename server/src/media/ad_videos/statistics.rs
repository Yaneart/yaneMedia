use super::*;
use crate::media::http::{INVALID, uuid};
use axum::extract::Path;

fn valid_target(clip: &str, placement: &str) -> bool {
    clip.len() == 64
        && clip.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
        && matches!(placement, "preroll" | "midroll")
}

pub(super) async fn record(
    State(app): State<Arc<App>>,
    Extension(origin): Extension<HeaderValue>,
    Extension(limits): Extension<Arc<Limits>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    req: Request,
) -> Result<Response, auth::Denied> {
    auth::csrf(req.method(), req.headers(), &origin)?;
    let headers = match limits.check_with_block(peer.ip(), req.headers(), "ad_event", 180) {
        Ok(h) => h,
        Err(seconds) => return Ok(rate_limited(seconds)),
    };
    let result = match auth::json_body(req).await {
        Ok((_, body)) => match store(&app.pool, body).await {
            Ok(()) => S::NO_CONTENT.into_response(),
            Err(e) => e.into_response(),
        },
        Err(r) => r,
    };
    Ok((headers, result).into_response())
}

async fn store(pool: &PgPool, body: Value) -> Result<(), Problem> {
    strict_fields(&body, &["impressionId", "clipId", "placement", "event"])?;
    let field = |name: &str| body[name].as_str().ok_or(INVALID);
    let id = field("impressionId")?;
    let clip = field("clipId")?;
    let placement = field("placement")?;
    if !uuid(id) || id.as_bytes()[14] != b'4' || !valid_target(clip, placement) {
        return Err(INVALID);
    }
    let outcome = match field("event")? {
        "start" => None,
        name @ ("skip" | "complete" | "error") => Some(name),
        _ => return Err(INVALID),
    };
    // Merge under the unique row lock, even when the outcome arrives before start.
    sqlx::query(
        "INSERT INTO playback_ad_impressions AS i (id,clip_id,placement,started,outcome)
         SELECT $1::uuid,id,$3::playback_ad_placement,$4,$5::playback_ad_outcome
         FROM playback_ad_clips WHERE id=$2
         ON CONFLICT (id) DO UPDATE SET
            started=i.started OR excluded.started,
            outcome=coalesce(i.outcome,excluded.outcome)
         WHERE i.clip_id=excluded.clip_id AND i.placement=excluded.placement
           AND (NOT i.started AND excluded.started OR i.outcome IS NULL AND excluded.outcome IS NOT NULL)",
    )
    .bind(id)
    .bind(clip)
    .bind(placement)
    .bind(outcome.is_none())
    .bind(outcome)
    .execute(pool)
    .await
    .map_err(|_| Problem::Internal)?;
    Ok(())
}

pub(super) async fn read(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
) -> Result<Response, auth::Denied> {
    Session::required(&app.pool, &headers)
        .await?
        .require_admin()?;
    let rows = sqlx::query_as::<_, (String, String, String, i64, i64, i64, i64)>(
        "SELECT c.id,c.video_url,placement::text,
            count(*) FILTER (WHERE started),
            count(*) FILTER (WHERE outcome='skip'),
            count(*) FILTER (WHERE outcome='complete'),
            count(*) FILTER (WHERE outcome='error')
         FROM playback_ad_impressions i JOIN playback_ad_clips c ON c.id=i.clip_id
         GROUP BY c.id,i.placement ORDER BY c.video_url,i.placement",
    )
    .fetch_all(&app.pool)
    .await
    .map_err(|_| auth::Denied::Database)?;
    let data: Vec<_> = rows
        .into_iter()
        .map(
            |(clip, url, placement, starts, skips, completions, errors)| {
                json!({
                    "clipId":clip,"videoUrl":url,"placement":placement,
                    "starts":starts,"skips":skips,"completions":completions,"errors":errors
                })
            },
        )
        .collect();
    Ok(response(S::OK, json!({"data":data})))
}

pub(super) async fn reset(
    State(app): State<Arc<App>>,
    Extension(origin): Extension<HeaderValue>,
    Path((clip, placement)): Path<(String, String)>,
    req: Request,
) -> Result<Response, auth::Denied> {
    Session::required(&app.pool, req.headers())
        .await?
        .require_admin()?;
    auth::csrf(req.method(), req.headers(), &origin)?;
    if !valid_target(&clip, &placement) {
        return Ok(INVALID.into_response());
    }
    sqlx::query(
        "DELETE FROM playback_ad_impressions WHERE clip_id=$1 AND placement=$2::playback_ad_placement",
    )
    .bind(clip)
    .bind(placement)
    .execute(&app.pool)
    .await
    .map_err(|_| auth::Denied::Database)?;
    Ok(S::NO_CONTENT.into_response())
}
