use super::*;
use sqlx::PgConnection;

fn normalize(raw: &str) -> Result<String, Problem> {
    let mut body = String::new();
    for line in raw.replace("\r\n", "\n").replace('\r', "\n").split('\n') {
        let line = http::trim(line);
        if !body.is_empty() && !body.ends_with("\n\n") {
            body.push('\n')
        }
        let mut space = false;
        for c in line.chars() {
            if c == '\u{feff}' || c.is_whitespace() && c != '\u{85}' {
                space = true;
                continue;
            }
            if space {
                body.push(' ');
                space = false
            }
            body.push(c)
        }
    }
    body.truncate(body.trim_end_matches('\n').len());
    if body.contains(['<', '>', '\0']) || !(1..=2000).contains(&body.chars().count()) {
        return Err(http::INVALID);
    }
    Ok(body)
}

async fn create(
    conn: &mut PgConnection,
    thread: Thread,
    key: &str,
    user: &str,
    body: &str,
    target: Option<&str>,
) -> Result<Option<(String, Option<String>)>, Problem> {
    let (root, recipient) = if let Some(target) = target {
        let parent = sqlx::query(
            "select coalesce(parent_comment_id,comment_id) as root,user_id::text
             from media_comments where comment_id=$1 and media_ref=$2
             and publication_state='published' and deleted_at is null for update",
        )
        .bind(target)
        .bind(key)
        .fetch_optional(&mut *conn)
        .await?;
        let Some(parent) = parent else {
            return Ok(None);
        };
        let root = parent.get::<String, _>("root");
        if root != target {
            // Deleted roots remain visible as placeholders. Hidden ones close the thread.
            let visible = sqlx::query(
                "select from media_comments where comment_id=$1 and media_ref=$2
                 and publication_state='published' for share",
            )
            .bind(&root)
            .bind(key)
            .fetch_optional(&mut *conn)
            .await?;
            if visible.is_none() {
                return Ok(None);
            }
        }
        (Some(root), parent.get::<Option<String>, _>("user_id"))
    } else {
        (None, None)
    };
    // Take the timestamp after waiting for the thread lock.
    let sql = match thread {
        Review => "insert into review_comments(user_id,body,created_at,updated_at,review_id)
            select $1::text::uuid,$2,t,t,$3
            from (select date_trunc('milliseconds',clock_timestamp()) t) stamp returning comment_id",
        Media => "insert into media_comments(user_id,body,created_at,updated_at,media_ref,parent_comment_id)
            select $1::text::uuid,$2,t,t,$3,$4
            from (select date_trunc('milliseconds',clock_timestamp()) t) stamp returning comment_id",
    };
    let mut insert = sqlx::query_scalar::<_, String>(sql)
        .bind(user)
        .bind(body)
        .bind(key);
    if matches!(thread, Media) {
        insert = insert.bind(root);
    }
    let id = insert.fetch_one(&mut *conn).await?;
    let notice = if let Some(recipient) = recipient.filter(|s| s != user) {
        sqlx::query_scalar::<_, String>(
            "insert into comment_reply_notifications(comment_id,target_id,recipient_id)
             select $1,$2,$3::text::uuid where not exists(select from user_blocks where
                 (blocker_id=$3::text::uuid and blocked_id=$4::text::uuid)
                 or (blocked_id=$3::text::uuid and blocker_id=$4::text::uuid))
             returning recipient_id::text",
        )
        .bind(&id)
        .bind(target)
        .bind(recipient)
        .bind(user)
        .fetch_optional(conn)
        .await?
    } else {
        None
    };
    Ok(Some((id, notice)))
}

pub(super) async fn apply(
    pool: &PgPool,
    user: &Session,
    thread: Thread,
    key: &str,
    req: Request,
) -> Result<Response, Problem> {
    let creating = req.method() == Method::POST;
    let delete = req.method() == Method::DELETE;
    if creating && !thread.valid(key)
        || !creating
            && !(valid_comment(key, thread)
                || matches!(thread, Review) && valid_comment(key, Media))
    {
        return Err(http::INVALID);
    }
    let mut expected = None;
    let mut target = None;
    let mut body = String::new();
    if delete {
        if let Some(r) = publication::empty_action(req).await? {
            return Ok(r);
        }
    } else {
        let (_, v) = match auth::json_body(req).await {
            Ok(v) => v,
            Err(r) => return Ok(r),
        };
        if !v.as_object().is_some_and(|o| {
            !o.is_empty()
                && o.keys().all(|k| {
                    k == "body"
                        || !creating && k == "expectedUpdatedAt"
                        || creating && matches!(thread, Media) && k == "parentCommentId"
                })
        }) {
            return Err(Problem::Bad(
                "Укажите только разрешённые поля для изменения",
            ));
        }
        body = normalize(v["body"].as_str().ok_or(http::INVALID)?)?;
        if !creating {
            expected = Some(publication::expected(&v)?)
        }
        if !v["parentCommentId"].is_null() {
            target = Some(
                v["parentCommentId"]
                    .as_str()
                    .filter(|s| valid_comment(s, Media))
                    .ok_or(http::INVALID)?
                    .to_owned(),
            )
        }
    }
    let mut tx = pool.begin().await?;

    let missing = || error(S::NOT_FOUND, "COMMENT_NOT_FOUND", "Комментарий не найден");
    let (id, notice) = if !creating {
        let current = sqlx::query(comment_sql!(
            thread,
            r#"select user_id::text,body,deleted_at is not null as deleted,
             to_char(updated_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as updated
             from "#,
            " where comment_id=$1"
        ))
        .bind(key)
        .fetch_optional(&mut *tx)
        .await?;
        let Some(r) = current.filter(|r| delete || !r.get::<bool, _>("deleted")) else {
            return Ok(missing());
        };
        if r.get::<Option<&str>, _>("user_id") != Some(&user.id) {
            return Ok(error(
                S::FORBIDDEN,
                "ACTION_FORBIDDEN",
                "Изменять комментарий может только его автор",
            ));
        }
        if delete {
            sqlx::query(comment_sql!(
                thread,
                "update ",
                " set deleted_at=clock_timestamp()
                  where comment_id=$1 and user_id=$2::text::uuid and deleted_at is null"
            ))
            .bind(key)
            .bind(&user.id)
            .execute(&mut *tx)
            .await?;
            tx.commit().await?;
            return Ok(S::NO_CONTENT.into_response());
        }
        let conflict = || {
            error(
                S::CONFLICT,
                "EDIT_CONFLICT",
                "Комментарий был изменён. Обновите данные и повторите попытку",
            )
        };
        if expected.as_deref() != Some(r.get("updated")) {
            return Ok(conflict());
        }
        if body != r.get::<&str, _>("body") {
            if let Some(r) = publication::allowed(&mut tx, &user.id).await? {
                return Ok(r);
            }
            let result = sqlx::query(comment_sql!(
                thread,
                "update ",
                " set body=$3,updated_at=greatest(date_trunc('milliseconds',now()),
                      updated_at+interval '1 millisecond')
                  where comment_id=$1 and user_id=$2::text::uuid and deleted_at is null
                  and date_trunc('milliseconds',updated_at)=$4::text::timestamptz"
            ))
            .bind(key)
            .bind(&user.id)
            .bind(body)
            .bind(expected)
            .execute(&mut *tx)
            .await?;
            if result.rows_affected() == 0 {
                return Ok(conflict());
            }
        }
        (key.to_owned(), None)
    } else {
        if let Some(r) = publication::allowed(&mut tx, &user.id).await? {
            return Ok(r);
        }
        let lock = match thread {
            Review => {
                "select review_id from reviews where review_id=$1 and deleted_at is null and publication_state='published' for update"
            }
            Media => {
                "select media_ref from media_works where media_ref=$1 and redirect_media_ref is null for update"
            }
        };
        if sqlx::query(lock)
            .bind(key)
            .fetch_optional(&mut *tx)
            .await?
            .is_none()
        {
            return Ok(thread.missing());
        }
        let Some(created) =
            create(&mut tx, thread, key, &user.id, &body, target.as_deref()).await?
        else {
            return Ok(error(
                S::NOT_FOUND,
                "COMMENT_NOT_FOUND",
                "Комментарий, на который вы отвечаете, не найден",
            ));
        };
        created
    };
    let row = sqlx::query(match thread {
        Review => select_comment!(
            "review_comments",
            "null::text",
            "c.comment_id=$1 and c.deleted_at is null"
        ),
        Media => select_comment!(
            "media_comments",
            "c.parent_comment_id",
            "c.comment_id=$1 and c.deleted_at is null"
        ),
    })
    .bind(&id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(row) = row else { return Ok(missing()) };
    tx.commit().await?;
    if let Some(recipient) = notice {
        replies::emit(recipient, &id).await?
    }
    Ok(response(
        if creating { S::CREATED } else { S::OK },
        json!({"data":dto(&row,thread,Some(user))}),
    ))
}
