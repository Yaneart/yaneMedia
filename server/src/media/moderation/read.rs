use super::*;
const PREFIX: &str = "admin-reports:";

fn parse(rows: Vec<String>) -> Result<Vec<Value>, Problem> {
    rows.iter()
        .map(|r| serde_json::from_str(r).map_err(|_| Problem::Internal))
        .collect()
}
fn data(body: Value) -> Response {
    response(S::OK, json!({"data":body}))
}

async fn events(pool: &PgPool, user: Option<&str>, offset: i64) -> Result<Vec<Value>, Problem> {
    parse(
        sqlx::query_scalar(include_str!("events.sql"))
            .bind(user)
            .bind(if user.is_some() { 20i64 } else { 21 })
            .bind(offset)
            .fetch_all(pool)
            .await?,
    )
}

pub(super) async fn list(
    pool: &PgPool,
    user: &str,
    action: &str,
    query: &str,
) -> Result<Response, Problem> {
    if action == "moderation/inbox" {
        let reports = parse(
            sqlx::query_scalar(
                r#"select jsonb_build_object(
                    'reportId',report_id,'type',target_type,'reason',reason,
                    'title',snapshot->>'title','status',status,
                    'createdAt',to_char(created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))::text
                from content_reports where reporter_user_id=$1::text::uuid
                order by created_at desc,report_id desc limit 20"#,
            )
            .bind(user)
            .fetch_all(pool)
            .await?,
        )?;
        let events = events(pool, Some(user), 0).await?;
        return Ok(data(json!({"events":events,"reports":reports})));
    }
    let queue = action == "admin/reports";
    let (mut status, mut token, mut count) = (None, None, None);
    for (k, v) in url::form_urlencoded::parse(query.as_bytes()) {
        match (queue, k.as_ref()) {
            (true, "limit") | (false, "offset") => {
                let range = if queue { 1.0..=50.0 } else { 0.0..=100000.0 };
                if count.is_some() {
                    return Err(http::INVALID);
                }
                count = Some(
                    catalog::http::number(&v)
                        .filter(|n| range.contains(n) && n.fract() == 0.)
                        .ok_or(http::INVALID)? as i64,
                );
            }
            (true, "status") => {
                if status.is_some()
                    || !matches!(v.as_ref(), "open" | "resolved" | "rejected" | "all")
                {
                    return Err(http::INVALID);
                }
                status = Some(v)
            }
            (true, "cursor") => {
                if token.is_some() || !(1..=2048).contains(&v.chars().count()) {
                    return Err(http::INVALID);
                }
                token = Some(v)
            }
            _ => return Err(Problem::Bad("Укажите только разрешённые параметры запроса")),
        }
    }
    if queue {
        return reports(
            pool,
            status.as_deref().unwrap_or("open"),
            token.as_deref(),
            count.unwrap_or(20),
        )
        .await;
    }
    let offset = count.unwrap_or(0);
    let mut items = if action == "admin/hidden-publications" {
        parse(
            sqlx::query_scalar(concat!(
                include_str!("previews.sql"),
                "select preview::text from previews
             where state='moderation_hidden' and deleted_at is null order by id limit 21 offset $1"
            ))
            .bind(offset)
            .fetch_all(pool)
            .await?,
        )?
    } else {
        events(pool, None, offset).await?
    };
    let next = (items.len() > 20).then_some(offset + 20);
    items.truncate(20);
    Ok(data(json!({"items":items,"nextOffset":next})))
}

async fn reports(
    pool: &PgPool,
    status: &str,
    token: Option<&str>,
    limit: i64,
) -> Result<Response, Problem> {
    let mut boundary = Value::Null;
    if let Some(raw) = token {
        let Some(c) = cursor::decode_scoped(raw, PREFIX).filter(|v| {
            v["version"] == 1
                && v["status"] == status
                && v["reportId"]
                    .as_str()
                    .is_some_and(|id| publication::valid_id(id, "report_"))
                && v["createdAt"].as_str().is_some_and(|date| {
                    time::OffsetDateTime::parse(
                        date,
                        &time::format_description::well_known::Rfc3339,
                    )
                    .is_ok()
                })
        }) else {
            return Ok(error(
                S::BAD_REQUEST,
                "CURSOR_INVALID",
                "Курсор недействителен или истёк",
            ));
        };
        boundary = c;
    }
    let mut items = parse(
        sqlx::query_scalar(concat!(
            include_str!("previews.sql"),
            include_str!("reports.sql")
        ))
        .bind((status != "all").then_some(status))
        .bind(boundary["createdAt"].as_str())
        .bind(boundary["reportId"].as_str())
        .bind(limit + 1)
        .fetch_all(pool)
        .await?,
    )?;
    let next = if items.len() > limit as usize {
        items.pop();
        let last = items.last().ok_or(Problem::Internal)?;
        Some(cursor::encode_scoped(
            json!({
                "version":1,"status":status,"reportId":last["reportId"],
                "createdAt":last["createdAt"],"expiresAt":cursor::now()+3_600_000
            }),
            PREFIX,
        ))
    } else {
        None
    };
    Ok(data(json!({"items":items,"nextCursor":next})))
}
