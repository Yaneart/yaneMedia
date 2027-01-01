use super::*;

fn comment(id: &str) -> bool {
    publication::valid_id(id, "comment_") || publication::valid_id(id, "media_comment_")
}

pub(super) async fn apply(
    pool: &PgPool,
    user: &str,
    action: &str,
    id: &str,
    req: Request,
) -> Result<Response, Problem> {
    let (_parts, body) = match auth::json_body(req).await {
        Ok(v) => v,
        Err(r) => return Ok(r),
    };
    let fields: &[&str] = match action {
        "create" => &["target", "reason", "note"],
        "request" => &["field", "value", "reason"],
        "identity" => &[
            "action",
            "field",
            "value",
            "attempts",
            "requestId",
            "decision",
        ],
        "ban" => &["decision", "banned", "days"],
        "posting" => &["decision", "days"],
        "sponsor" => &["decision", "term"],
        "field" => &["decision", "field"],
        _ => &["decision"],
    };
    if !body
        .as_object()
        .is_some_and(|o| !o.is_empty() && o.keys().all(|k| fields.contains(&k.as_str())))
    {
        return Err(Problem::Bad(
            "Укажите только разрешённые поля для изменения",
        ));
    }
    if action == "create" {
        return create(pool, user, &body).await;
    }
    if action == "request" {
        return identity::create(pool, user, &body).await;
    }
    let decision = publication::plain_text(body["decision"].as_str().ok_or(http::INVALID)?, 1000)?;
    if matches!(action, "identity" | "ban" | "posting" | "sponsor" | "field") {
        if !http::uuid(id) {
            return Err(http::INVALID);
        }
        return accounts::apply(
            pool,
            user,
            id,
            action,
            &body,
            &decision,
            #[cfg(feature = "contract-friends")]
            _parts.extensions.get::<friends::Hub>().unwrap(),
        )
        .await;
    }
    let mut tx = pool.begin().await?;
    if action.starts_with("review_") || action.starts_with("comment_") {
        let review = action.starts_with("review_");
        if !(if review {
            reviews::valid_id(id)
        } else {
            comment(id)
        }) {
            return Err(http::INVALID);
        }
        if !visibility(&mut tx, user, id, action.ends_with("_hide"), &decision).await? {
            return Ok(missing(if review { "review" } else { "comment" }));
        }
    } else {
        if !publication::valid_id(id, "report_") {
            return Err(http::INVALID);
        }
        if let Some(r) = decide(&mut tx, user, id, action, &decision).await? {
            return Ok(r);
        }
    }
    tx.commit().await?;
    Ok(S::NO_CONTENT.into_response())
}

fn missing(kind: &str) -> Response {
    match kind {
        "review" => reviews::missing(),
        "profile" => error(
            S::NOT_FOUND,
            "PROFILE_NOT_FOUND",
            "Публичный профиль не найден",
        ),
        _ => error(S::NOT_FOUND, "COMMENT_NOT_FOUND", "Комментарий не найден"),
    }
}

async fn create(pool: &PgPool, user: &str, v: &Value) -> Result<Response, Problem> {
    let t = &v["target"];
    let kind = t["type"].as_str().unwrap_or_default();
    let key = match kind {
        "profile" => "handle",
        "review" => "reviewId",
        _ => "commentId",
    };
    let field = kind == "profile" && t.get("field").is_some();
    if !t.as_object().is_some_and(|o| {
        o.len() == 2 + usize::from(field) && o.contains_key("type") && o.contains_key(key)
    }) {
        return Err(Problem::Bad("Цель жалобы задана неверно"));
    }
    if field
        && !t["field"].is_null()
        && !matches!(
            t["field"].as_str(),
            Some("avatar" | "bio" | "handle" | "displayName")
        )
    {
        return Err(http::INVALID);
    }
    let reason = v["reason"]
        .as_str()
        .filter(|s| {
            matches!(
                *s,
                "spam" | "abuse" | "hate" | "sexual_content" | "violence" | "spoiler" | "other"
            )
        })
        .ok_or(http::INVALID)?;
    let note = match v.get("note") {
        None if reason != "other" => None,
        Some(Value::String(n)) => Some(publication::plain_text(n, 1000)?),
        _ => return Err(http::INVALID),
    };
    if t[key].is_null() && matches!(kind, "review" | "comment" | "profile") {
        return Err(Problem::Bad("Цель жалобы задана неверно"));
    }
    let raw = t[key].as_str().ok_or(http::INVALID)?;
    let handle;
    let id = if kind == "profile" {
        handle = http::trim(raw).to_lowercase();
        handle.as_str()
    } else {
        raw
    };
    let sql = match kind {
        "review" if reviews::valid_id(id) => {
            "select review_id,user_id::text from reviews where review_id=$1
             and deleted_at is null and publication_state='published' for update"
        }
        "profile" if auth::handle_format(id) => {
            "select id::text,id::text from users where handle=$1 for update"
        }
        "comment" if publication::valid_id(id, "media_comment_") => {
            "select comment_id,user_id::text from media_comments c where comment_id=$1
             and deleted_at is null and publication_state='published'
             and (parent_comment_id is null or exists(
                 select from media_comments p where p.comment_id=c.parent_comment_id
                 and p.publication_state='published' for share)) for update"
        }
        "comment" if publication::valid_id(id, "comment_") => {
            "select comment_id,user_id::text from review_comments where comment_id=$1
             and deleted_at is null and publication_state='published' for update"
        }
        _ => return Err(http::INVALID),
    };
    let mut tx = pool.begin().await?;
    let verified = sqlx::query_scalar::<_, bool>(
        "select email_verified_at is not null or telegram_subject is not null
         from users where id=$1::text::uuid",
    )
    .bind(user)
    .fetch_one(&mut *tx)
    .await?;
    if !verified {
        return Ok(error(
            S::FORBIDDEN,
            "EMAIL_VERIFICATION_REQUIRED",
            "Подтвердите email перед отправкой жалобы",
        ));
    }
    // Lock the review before its comment, as in the author edit path.
    if kind == "comment" && id.starts_with("comment_") {
        let parent = sqlx::query(
            "select from reviews where review_id=(
              select review_id from review_comments where comment_id=$1)
             and deleted_at is null and publication_state='published' for update",
        )
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?;
        if parent.is_none() {
            return Ok(missing(kind));
        }
    }
    let Some((target, author)) = sqlx::query_as::<_, (String, Option<String>)>(sql)
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
    else {
        return Ok(missing(kind));
    };
    if author.as_deref() == Some(user) {
        return Ok(error(
            S::FORBIDDEN,
            "ACTION_FORBIDDEN",
            "Нельзя жаловаться на собственный контент",
        ));
    }
    let row = sqlx::query_as::<_, (String, String)>(concat!(
        include_str!("previews.sql"),
        include_str!("create.sql")
    ))
    .bind(user)
    .bind(kind)
    .bind(target)
    .bind(reason)
    .bind(note)
    .bind(t["field"].as_str())
    .fetch_optional(&mut *tx)
    .await?;
    let Some((id, date)) = row else {
        return Ok(error(
            S::CONFLICT,
            "REPORT_ALREADY_EXISTS",
            "Вы уже отправили активную жалобу на этот контент",
        ));
    };
    tx.commit().await?;
    Ok(response(
        S::CREATED,
        json!({"data":{"reportId":id,"createdAt":date,"status":"received"}}),
    ))
}

async fn visibility(
    conn: &mut PgConnection,
    user: &str,
    id: &str,
    hide: bool,
    decision: &str,
) -> Result<bool, Problem> {
    macro_rules! target {
        ($table:literal,$key:literal,$state:literal) => {
            (
                concat!(
                    "select publication_state::text,user_id::text from ",
                    $table,
                    " where ",
                    $key,
                    "=$1 and deleted_at is null for update"
                ),
                concat!(
                    "update ",
                    $table,
                    " set publication_state=$2::text::",
                    $state,
                    " where ",
                    $key,
                    "=$1"
                ),
            )
        };
    }
    let review = id.starts_with("review_");
    let (lock, update) = if review {
        target!("reviews", "review_id", "review_publication_state")
    } else if id.starts_with("media_") {
        target!("media_comments", "comment_id", "comment_publication_state")
    } else {
        target!("review_comments", "comment_id", "comment_publication_state")
    };
    let Some((old, subject)) = sqlx::query_as::<_, (String, Option<String>)>(lock)
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?
    else {
        return Ok(false);
    };
    let state = if hide {
        "moderation_hidden"
    } else {
        "published"
    };
    if old == state {
        return Ok(true);
    }
    sqlx::query(update)
        .bind(id)
        .bind(state)
        .execute(&mut *conn)
        .await?;
    let action = match (review, hide) {
        (true, true) => "review_hide",
        (true, false) => "review_restore",
        (false, true) => "comment_hide",
        _ => "comment_restore",
    };
    sqlx::query(
        "insert into moderation_events(
           administrator_user_id,subject_user_id,action,entity_id,decision)
         values($1::text::uuid,$2::text::uuid,$3::text::moderation_action,$4,$5)",
    )
    .bind(user)
    .bind(subject)
    .bind(action)
    .bind(id)
    .bind(decision)
    .execute(conn)
    .await?;
    Ok(true)
}

async fn decide(
    conn: &mut PgConnection,
    user: &str,
    id: &str,
    action: &str,
    decision: &str,
) -> Result<Option<Response>, Problem> {
    let combined = action == "combined";
    let target = if combined {
        let Some(target) = sqlx::query_scalar::<_, String>(
            "select target_id from content_reports where report_id=$1 and target_type<>'profile'",
        )
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?
        else {
            return Ok(Some(error(
                S::NOT_FOUND,
                "REPORT_NOT_FOUND",
                "Жалоба на публикацию не найдена",
            )));
        };
        if !visibility(conn, user, &target, true, decision).await? {
            return Ok(Some(error(
                S::CONFLICT,
                "RESOURCE_CONFLICT",
                "Публикация уже удалена. Закройте жалобу без скрытия.",
            )));
        }
        Some(target)
    } else {
        None
    };
    // A stale combined request must roll back the hide and every sibling decision.
    let reject = action == "report_reject";
    let closed = sqlx::query_scalar::<_, String>(include_str!("decide.sql"))
        .bind(if reject { "rejected" } else { "resolved" })
        .bind(decision)
        .bind(user)
        .bind(id)
        .bind(target)
        .bind(if reject {
            "report_reject"
        } else {
            "report_resolve"
        })
        .fetch_all(conn)
        .await?;
    Ok(if closed.iter().any(|key| key == id) {
        None
    } else if combined {
        Some(error(
            S::CONFLICT,
            "RESOURCE_CONFLICT",
            "Эта жалоба уже рассмотрена. Обновите очередь.",
        ))
    } else {
        Some(error(S::NOT_FOUND, "REPORT_NOT_FOUND", "Жалоба не найдена"))
    })
}
