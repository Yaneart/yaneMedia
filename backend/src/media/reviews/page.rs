use super::*;

fn invalid() -> Response {
    error(
        S::BAD_REQUEST,
        "CURSOR_INVALID",
        "Курсор недействителен или истёк",
    )
}

pub(super) async fn list(
    app: &App,
    viewer: Option<&Session>,
    op: &str,
    key: &str,
    query: &str,
) -> Result<Response, Problem> {
    let (mut limit, mut sort, mut token) = (None, None, None);
    for (k, v) in url::form_urlencoded::parse(query.as_bytes()) {
        match k.as_ref() {
            "limit" if limit.is_none() => {
                limit = Some(
                    catalog::http::number(&v)
                        .filter(|n| n.fract() == 0. && (1.0..=50.).contains(n))
                        .ok_or(http::INVALID)? as i64,
                )
            }
            "cursor" if token.is_none() && (1..=2048).contains(&v.len()) => token = Some(v),
            "sort"
                if op == "media"
                    && sort.is_none()
                    && matches!(v.as_ref(), "new" | "updated" | "rating-high" | "rating-low") =>
            {
                sort = Some(v)
            }
            "cursor" | "limit" => return Err(http::INVALID),
            "sort" if op == "media" => return Err(http::INVALID),
            _ => return Err(Problem::Bad("Укажите только разрешённые параметры запроса")),
        }
    }
    let limit = limit.unwrap_or(20);
    let cursor = token.as_deref().map(|s| {
        cursor::decode(s)
            .filter(|v| v["version"] == 1)
            .unwrap_or(Value::Null)
    });
    if op == "media" {
        let card = match ratings::card(app, key.into()).await {
            Ok(card) => card,
            Err(r) => return Ok(r),
        };
        return media_page(
            app,
            viewer,
            card,
            sort.as_deref().unwrap_or("new"),
            limit,
            cursor,
        )
        .await;
    }
    let own = op == "own";
    let owner = if own {
        viewer.unwrap().id.clone()
    } else {
        let Some(handle) = auth::normalize_handle(key) else {
            return Ok(profiles::missing());
        };
        let Some(id) =
            sqlx::query_scalar::<_, String>("select id::text from users where lower(handle)=$1")
                .bind(handle)
                .fetch_optional(&app.pool)
                .await?
        else {
            return Ok(profiles::missing());
        };
        id
    };
    let scope = if own { "own" } else { "public" };
    let binding = cursor::digest(&format!("review-profile:{scope}:{owner}"));
    let (date, id) = if let Some(ref c) = cursor {
        let (Some(date), Some(id)) = (c["createdAt"].as_str(), c["reviewId"].as_str()) else {
            return Ok(invalid());
        };
        if c["ownerKey"] != binding
            || !valid_id(id)
            || time::OffsetDateTime::parse(date, &time::format_description::well_known::Rfc3339)
                .is_err()
        {
            return Ok(invalid());
        }
        (Some(date), Some(id))
    } else {
        (None, None)
    };
    let load = || {
        sqlx::query(concat!(include_str!("select.sql"),
        "
        where r.user_id=$1::text::uuid and r.deleted_at is null and ($2 or r.publication_state='published')
        and ($3::text is null or (r.created_at,r.review_id)<($3::text::timestamptz,$4))
        order by r.created_at desc,r.review_id desc limit $5",
        ))
        .bind(&owner).bind(own).bind(date).bind(id).bind(limit+1).fetch_all(&app.pool)
    };
    let mut rows = load().await?;
    for _ in 0..3 {
        let refs: Vec<String> = rows
            .iter()
            .take(limit as usize)
            .map(|r| r.get("media_ref"))
            .collect();
        let cards = app.cards(&refs).await?;
        if !refs.is_empty() {
            rows = load().await?;
        }
        let more = rows.len() > limit as usize;
        rows.truncate(limit as usize);
        if rows
            .iter()
            .map(|r| r.get::<&str, _>("media_ref"))
            .ne(refs.iter().map(String::as_str))
        {
            continue;
        }
        let next = rows.last().filter(|_| more).map(|r| {
            cursor::encode(json!({
                "version": 1,
                "ownerKey": binding,
                "createdAt": r.get::<&str,_>("created"),
                "reviewId": r.get::<&str,_>("review_id"),
                "expiresAt": cursor::now() + 3600000
            }))
        });
        let items = rows
            .iter()
            .zip(cards)
            .map(|(r, m)| Ok(dto(r, m.ok_or(Problem::Internal)?, viewer, own, true)))
            .collect::<Result<Vec<_>, Problem>>()?;
        return Ok(data(json!({"items":items,"nextCursor":next})));
    }
    Err(Problem::Unavailable(
        "Media catalog is temporarily unavailable",
    ))
}

async fn media_page(
    app: &App,
    viewer: Option<&Session>,
    mut card: Value,
    sort: &str,
    limit: i64,
    cursor: Option<Value>,
) -> Result<Response, Problem> {
    let mut tx = registry::begin_media_write(&app.pool).await?;
    let key = ratings::current(&mut tx, &mut card).await?;
    let (snapshot, position, expires) = if let Some(c) = cursor {
        let (Some(id), Some(pos)) = (
            c["snapshotId"].as_str(),
            c["position"].as_u64().and_then(|n| i32::try_from(n).ok()),
        ) else {
            return Ok(invalid());
        };
        if c["mediaRef"] != key || c["sort"] != sort || !valid_id(&format!("review_{id}")) {
            return Ok(invalid());
        }
        let Some(expiry) = sqlx::query_scalar::<_, i64>(
            "select (extract(epoch from expires_at)*1000)::bigint from review_list_snapshots
            where id=$1::text::uuid and media_ref=$2 and sort=$3 and expires_at>clock_timestamp()",
        )
        .bind(id)
        .bind(&key)
        .bind(sort)
        .fetch_optional(&mut *tx)
        .await?
        else {
            return Ok(invalid());
        };
        (id.to_owned(), pos, expiry)
    } else {
        sqlx::query("delete from review_list_snapshots where expires_at<now()")
            .execute(&mut *tx)
            .await?;
        let (id, expiry) = sqlx::query_as::<_, (String, i64)>(
            "insert into review_list_snapshots(media_ref,sort,expires_at)
            values($1,$2,date_trunc('milliseconds',clock_timestamp())+interval '1 hour')
            returning id::text,(extract(epoch from expires_at)*1000)::bigint",
        )
        .bind(&key)
        .bind(sort)
        .fetch_one(&mut *tx)
        .await?;
        sqlx::query("insert into review_list_snapshot_items(snapshot_id,position,review_id)
            select $1::text::uuid,row_number() over(order by
            case when $3='rating-high' then v.value end desc nulls last,
            case when $3='rating-low' then v.value end asc nulls last,
            case when $3='updated' then r.updated_at else r.created_at end desc,r.review_id desc)-1,r.review_id
            from reviews r left join ratings v using(user_id,media_ref)
            where r.media_ref=$2 and r.deleted_at is null and r.publication_state='published'")
            .bind(&id).bind(&key).bind(sort).execute(&mut *tx).await?;
        (id, 0, expiry)
    };
    let rows = sqlx::query(concat!(
        "select page.*,i.position from review_list_snapshot_items i join (",
        include_str!("select.sql"),
        "
        where r.deleted_at is null and r.publication_state='published' and r.media_ref=$4) page using(review_id)
        where i.snapshot_id=$1::text::uuid and i.position>=$2 order by i.position limit $3",
    ))
        .bind(&snapshot).bind(position).bind(limit+1).bind(&key).fetch_all(&mut *tx).await?;
    tx.commit().await?;
    let next = rows.get(limit as usize).map(|r| {
        cursor::encode(json!({
            "version": 1, "mediaRef": key, "sort": sort,
            "snapshotId": snapshot, "position": r.get::<i32,_>("position"),
            "expiresAt": expires
        }))
    });
    let items: Vec<_> = rows
        .iter()
        .take(limit as usize)
        .map(|r| dto(r, card.clone(), viewer, false, true))
        .collect();
    Ok(data(json!({"items":items,"nextCursor":next})))
}
