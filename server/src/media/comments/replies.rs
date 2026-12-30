use super::*;
#[cfg(not(feature = "contract-notifications"))]
use std::sync::LazyLock;

pub(super) async fn handle(
    State(app): State<Arc<App>>,
    Extension(origin): Extension<HeaderValue>,
    Path(ids): Path<Vec<String>>,
    req: Request,
) -> Result<Response, auth::Denied> {
    let user = Session::required(&app.pool, req.headers()).await?;
    auth::csrf(req.method(), req.headers(), &origin)?;
    Ok(
        run(&app.pool, &user.id, ids.first().map(String::as_str), req)
            .await
            .unwrap_or_else(IntoResponse::into_response),
    )
}
async fn run(
    pool: &PgPool,
    user: &str,
    id: Option<&str>,
    req: Request,
) -> Result<Response, Problem> {
    if req.method() == Method::POST {
        if id.is_some_and(|id| !valid_comment(id, Media)) {
            return Err(http::INVALID);
        }
        if let Some(r) = publication::empty_action(req).await? {
            return Ok(r);
        }
        sqlx::query(
            "delete from comment_reply_notifications
             where recipient_id=$1::text::uuid and ($2::text is null or comment_id=$2)",
        )
        .bind(user)
        .bind(id)
        .execute(pool)
        .await?;
        return Ok(S::NO_CONTENT.into_response());
    }
    let rows = sqlx::query(include_str!("replies.sql"))
        .bind(user)
        .bind(None::<&str>)
        .fetch_all(pool)
        .await?;
    let count = rows.first().map_or(0, |r| r.get::<i64, _>("total"));
    let items: Vec<_> = rows
        .iter()
        .map(|r| {
            json!({
                "commentId": r.get::<&str,_>("comment_id"),
                "createdAt": r.get::<&str,_>("created"),
                "slug": r.get::<&str,_>("slug"),
                "preview": r.get::<&str,_>("preview"),
                "handle": r.get::<&str,_>("handle"),
                "displayName": r.get::<&str,_>("display_name"),
                "avatarUrl": r.get::<Option<&str>,_>("avatar")
                    .map(|id|format!("/api/v1/profile-assets/avatar_{id}.webp"))
            })
        })
        .collect();
    Ok(response(
        S::OK,
        json!({"data":{"items":items,"count":count}}),
    ))
}

// Loopback test recipient installed by the contract suite, after commit only.
#[cfg(not(feature = "contract-notifications"))]
pub(super) async fn emit(user: String, reply: &str) -> Result<(), Problem> {
    static CLIENT: LazyLock<reqwest::Client> = LazyLock::new(reqwest::Client::new);
    CLIENT
        .post("http://127.0.0.1:3302")
        .timeout(std::time::Duration::from_secs(2))
        .body(json!({"user":user,"reply":reply}).to_string())
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|_| Problem::Internal)?;
    Ok(())
}
