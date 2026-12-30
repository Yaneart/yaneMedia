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

async fn events(
    pool: &PgPool,
    user: Option<&str>,
    subject: Option<&str>,
    offset: i64,
) -> Result<Vec<Value>, Problem> {
    parse(
        sqlx::query_scalar(include_str!("events.sql"))
            .bind(user)
            .bind(if user.is_some() { 20i64 } else { 21 })
            .bind(offset)
            .bind(subject)
            .fetch_all(pool)
            .await?,
    )
}

pub(super) async fn list(
    pool: &PgPool,
    user: &str,
    action: &str,
    subject: Option<&str>,
    query: &str,
) -> Result<Response, Problem> {
    if subject.is_some_and(|s| !http::uuid(s)) {
        return Err(http::INVALID);
    }
    match action {
        "admin/users" => return profiles::search(pool, query, true).await,
        "admin/users/{id}" => return account(pool, subject.ok_or(http::INVALID)?).await,
        "moderation/profile-change-requests" => {
            return Ok(data(json!(requests(pool, user, false).await?)));
        }
        _ => {}
    }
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
        let events = events(pool, Some(user), None, 0).await?;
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
    let mut items = if action == "admin/profile-change-requests" {
        parse(
            sqlx::query_scalar(
                r#"select jsonb_build_object('id',r.id,'userId',user_id,'field',field,
        'value',value,'reason',reason,'handle',handle,'displayName',display_name,
        'createdAt',to_char(r.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))::text
        from profile_change_requests r join users u on u.id=r.user_id where status='open'
        order by r.created_at,r.id limit 21 offset $1"#,
            )
            .bind(offset)
            .fetch_all(pool)
            .await?,
        )?
    } else if action == "admin/hidden-publications" {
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
        events(pool, None, subject, offset).await?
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

async fn account(pool: &PgPool, id: &str) -> Result<Response, Problem> {
    let row: Option<String> = sqlx::query_scalar(concat!("select (",include_str!("summary.sql"),r#" ||
    jsonb_build_object('sponsorship',case when sponsor_since is not null and
    (sponsor_until is null or sponsor_until>statement_timestamp()) then jsonb_build_object('until',
    to_char(sponsor_until at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) end,
    'remainingChanges',jsonb_build_object(
    'displayName',case when role<>'admin' and not profile_changes_unlimited then greatest(0,display_name_change_limit-display_name_changes) end,
    'handle',case when role<>'admin' and not profile_changes_unlimited then greatest(0,handle_change_limit-handle_changes) end)))::text
    from users where id=$1::text::uuid"#)).bind(id).fetch_optional(pool).await?;
    let Some(row) = row else {
        return Err(Problem::Missing);
    };
    let mut item: Value = serde_json::from_str(&row).map_err(|_| Problem::Internal)?;
    item["profileChangeRequests"] = json!(requests(pool, id, true).await?);
    Ok(data(item))
}

async fn requests(pool: &PgPool, user: &str, admin: bool) -> Result<Vec<Value>, Problem> {
    parse(sqlx::query_scalar(r#"select (jsonb_build_object('id',id,'field',field,'value',value,'status',status,
    'decision',decision,'createdAt',to_char(created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
    || case when $2 then jsonb_build_object('userId',user_id,'reason',reason,'decidedAt',null)
        else '{}'::jsonb end)::text
    from (select distinct on(field) * from profile_change_requests
    where user_id=$1::text::uuid and (not $2 or status='open')
    order by field,created_at desc,id desc) r
    order by case when not $2 then field end,created_at desc,id desc"#)
    .bind(user).bind(admin).fetch_all(pool).await?)
}
