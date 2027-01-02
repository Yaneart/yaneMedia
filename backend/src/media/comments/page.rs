use super::*;

fn boundary(r: &PgRow) -> Value {
    json!({"createdAt":r.get::<&str,_>("created"),"commentId":r.get::<&str,_>("comment_id")})
}

pub(super) async fn list(
    pool: &PgPool,
    viewer: Option<&Session>,
    thread: Thread,
    key: &str,
    query: &str,
) -> Result<Response, Problem> {
    let (mut limit, mut token, mut newer) = (None, None, None);
    let review = matches!(thread, Review);
    for (k, v) in url::form_urlencoded::parse(query.as_bytes()) {
        let valid = (1..=2048).contains(&v.chars().count());
        match k.as_ref() {
            "limit" if limit.is_none() => {
                limit = Some(
                    catalog::http::number(&v)
                        .filter(|n| n.fract() == 0. && (1.0..=50.).contains(n))
                        .ok_or(http::INVALID)? as usize,
                )
            }
            "cursor" if valid && token.is_none() => token = Some(v),
            "after" if review && valid && newer.is_none() => newer = Some(v),
            "limit" | "cursor" => return Err(http::INVALID),
            "after" if review => return Err(http::INVALID),
            _ => return Err(Problem::Bad("Укажите только разрешённые параметры запроса")),
        }
    }
    if !thread.valid(key) {
        return Err(http::INVALID);
    }
    if newer.is_some() && token.is_some() {
        return Err(Problem::Bad(
            "Параметры cursor и after нельзя использовать одновременно",
        ));
    }
    let limit = limit.unwrap_or(20);
    let (scope, exists) = match thread {
        Review => (
            "review",
            "select exists(select from reviews where review_id=$1 and deleted_at is null and publication_state='published')",
        ),
        Media => (
            "media",
            "select exists(select from media_works where media_ref=$1 and redirect_media_ref is null)",
        ),
    };
    if !sqlx::query_scalar::<_, bool>(exists)
        .bind(key)
        .fetch_one(pool)
        .await?
    {
        return Ok(thread.missing());
    }
    let binding = cursor::digest(&format!("{scope}-comments:{key}"));
    let mut after = Value::Null;
    let mut ceiling = Value::Null;
    let page = token.is_some();
    if let Some(raw) = token.or(newer) {
        let valid = |b: &Value| {
            b["createdAt"].is_string()
                && b["commentId"]
                    .as_str()
                    .is_some_and(|s| valid_comment(s, thread))
        };
        let Some(c) = cursor::decode(&raw).filter(|c| {
            c["version"] == 1
                && match thread {
                    Media => c["mediaKey"] == binding && valid(&c["after"]),
                    Review => {
                        c["reviewKey"] == binding
                            && if page {
                                c["kind"] == "page" && valid(&c["after"]) && valid(&c["ceiling"])
                            } else {
                                c["kind"] == "newer" && (c["after"].is_null() || valid(&c["after"]))
                            }
                    }
                }
        }) else {
            return Ok(error(
                S::BAD_REQUEST,
                "CURSOR_INVALID",
                "Курсор недействителен или истёк",
            ));
        };
        after = c["after"].clone();
        ceiling = c["ceiling"].clone();
    }
    if review && !page {
        let last = sqlx::query(concat!(
            r#"select c.comment_id,
                to_char(c.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as created
                from review_comments c where "#,
            include_str!("review.sql"),
            " order by c.created_at desc,c.comment_id desc limit 1"
        ))
        .bind(key)
        .fetch_optional(pool)
        .await?;
        ceiling = last.as_ref().map(boundary).unwrap_or_else(|| after.clone());
    }
    // v1 cursors carry milliseconds. Recover the exact timestamp by primary
    // key even when the boundary comment has since been hidden or deleted.
    macro_rules! page_sql {
        ($table:literal, $parent:literal, $filter:literal) => {
            select_comment!($table, $parent, concat!(
                include_str!($filter),
                " and ($2::text is null or (c.created_at,c.comment_id) > (coalesce((
                    select created_at from ", $table, "
                    where comment_id=$3 and date_trunc('milliseconds',created_at)=$2::text::timestamptz
                  ),$2::text::timestamptz),$3))
                  and ($4::text is null or (c.created_at,c.comment_id) <= (coalesce((
                    select created_at from ", $table, "
                    where comment_id=$5 and date_trunc('milliseconds',created_at)=$4::text::timestamptz
                  ),$4::text::timestamptz),$5))
                  order by c.created_at,c.comment_id limit $6"
            ))
        };
    }
    let mut rows = if review && ceiling.is_null() {
        Vec::new()
    } else {
        sqlx::query(match thread {
            Review => page_sql!("review_comments", "null::text", "review.sql"),
            Media => page_sql!("media_comments", "c.parent_comment_id", "media.sql"),
        })
        .bind(key)
        .bind(after["createdAt"].as_str())
        .bind(after["commentId"].as_str())
        .bind(ceiling["createdAt"].as_str())
        .bind(ceiling["commentId"].as_str())
        .bind((limit + 1) as i64)
        .fetch_all(pool)
        .await?
    };
    let expires = cursor::now() + 3600000;
    let mut next = None;
    if rows.len() > limit {
        rows.pop();
        let end = boundary(&rows[limit - 1]);
        next = Some(cursor::encode(match thread {
            Review => {
                json!({"version":1,"kind":"page","reviewKey":binding,"after":end,"ceiling":ceiling,"expiresAt":expires})
            }
            Media => json!({"version":1,"mediaKey":binding,"after":end,"expiresAt":expires}),
        }));
    }
    let items: Vec<_> = rows.iter().map(|r| dto(r, thread, viewer)).collect();
    let mut data = json!({"items":items,"nextCursor":next});
    if review {
        data["newerCursor"] = cursor::encode(json!({
            "version": 1, "kind": "newer", "reviewKey": binding,
            "after": ceiling, "expiresAt": expires
        }))
        .into();
    }
    Ok(response(S::OK, json!({"data":data})))
}
