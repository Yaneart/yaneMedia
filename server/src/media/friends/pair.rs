use super::*;

fn conflict(message: &str) -> Response {
    error(S::CONFLICT, "RESOURCE_CONFLICT", message)
}

pub(super) async fn change(
    hub: &Hub,
    id: &str,
    peer: &str,
    action: &str,
    notice: Option<String>,
) -> Result<Response, Problem> {
    let pool = &hub.pool;
    if !uuid(peer)
        || notice.as_ref().is_some_and(|n| !uuid(n))
        || !matches!(
            action,
            "request" | "accept" | "cancel" | "decline" | "remove" | "block" | "unblock"
        )
    {
        return Err(http::INVALID);
    }
    if id == peer {
        return Err(Problem::Bad("Выберите другого пользователя"));
    }
    // Match the Nest key even for an empty pair and opposite directions.
    let mut tx = pool.begin().await?;
    let key = format!("{}:{}", id.min(peer), id.max(peer));
    sqlx::query("select pg_advisory_xact_lock(hashtextextended($1,0))")
        .bind(key)
        .execute(&mut *tx)
        .await?;
    let accounts =
        sqlx::query("select id from users where id in ($1::uuid,$2::uuid) for key share")
            .bind(id)
            .bind(peer)
            .fetch_all(&mut *tx)
            .await?;
    if accounts.len() != 2 {
        return Err(Problem::Missing);
    }
    match action {
        "block" | "remove" => {
            let deleted = sqlx::query(
                "delete from friendships where ((requester_id=$1::uuid and recipient_id=$2::uuid)
                or (requester_id=$2::uuid and recipient_id=$1::uuid)) and ($3 or accepted_at is not null)",
            )
            .bind(id)
            .bind(peer)
            .bind(action == "block")
            .execute(&mut *tx)
            .await?;
            if action == "block" {
                sqlx::query(
                    "insert into user_blocks(blocker_id,blocked_id)
                    values($1::uuid,$2::uuid) on conflict do nothing",
                )
                .bind(id)
                .bind(peer)
                .execute(&mut *tx)
                .await?;
            } else if deleted.rows_affected() == 0 {
                return Err(Problem::Missing);
            }
        }
        "unblock" => {
            sqlx::query(
                "delete from user_blocks where blocker_id=$1::uuid and blocked_id=$2::uuid",
            )
            .bind(id)
            .bind(peer)
            .execute(&mut *tx)
            .await?;
        }
        "request" => {
            let blocked: bool = sqlx::query_scalar(
                "select exists(select from user_blocks where
                (blocker_id=$1::uuid and blocked_id=$2::uuid)
                or (blocker_id=$2::uuid and blocked_id=$1::uuid))",
            )
            .bind(id)
            .bind(peer)
            .fetch_one(&mut *tx)
            .await?;
            if blocked {
                return Ok(conflict("Заявка недоступна"));
            }
            let created = sqlx::query(
                "insert into friendships(requester_id,recipient_id)
                values($1::uuid,$2::uuid) on conflict do nothing",
            )
            .bind(id)
            .bind(peer)
            .execute(&mut *tx)
            .await?;
            if created.rows_affected() == 0 {
                return Ok(conflict("Заявка или дружба уже существует"));
            }
        }
        _ => {
            let (sender, target) = if action == "cancel" {
                (id, peer)
            } else {
                (peer, id)
            };
            let sql = if action == "accept" {
                "update friendships set accepted_at=now(),
                notification_id=gen_random_uuid(),notification_read=false
                where requester_id=$1::uuid and recipient_id=$2::uuid
                and accepted_at is null and ($3::uuid is null or notification_id=$3::uuid)"
            } else {
                "delete from friendships where requester_id=$1::uuid and recipient_id=$2::uuid
                and accepted_at is null and ($3::uuid is null or notification_id=$3::uuid)"
            };
            let result = sqlx::query(sql)
                .bind(sender)
                .bind(target)
                .bind(notice)
                .execute(&mut *tx)
                .await?;
            if result.rows_affected() == 0 {
                return Err(Problem::Missing);
            }
        }
    }
    // Complete side effects even when the client goes away during COMMIT.
    let (hub, id, peer, action) = (
        hub.clone(),
        id.to_owned(),
        peer.to_owned(),
        action.to_owned(),
    );
    hub.tasks
        .clone()
        .spawn(async move {
            tx.commit().await?;
            if matches!(action.as_str(), "remove" | "block") {
                rooms::revoke(&hub, &id, &peer, &action);
            }
            if matches!(action.as_str(), "request" | "accept") {
                hub.social(&peer, &id, &action, None, None);
            }
            #[cfg(feature = "contract-fixtures")]
            if std::env::var("NODE_ENV").as_deref() == Ok("test")
                && std::env::var_os("TEST_FRIENDS").is_some()
                && matches!(action.as_str(), "request" | "accept" | "remove" | "block")
            {
                println!("friend:{}", json!({"actor":id,"user":peer,"kind":action}));
            }
            hub.notify(&id, "refresh");
            hub.notify(&peer, "refresh");
            Ok::<_, sqlx::Error>(())
        })
        .await
        .map_err(|_| Problem::Internal)??;
    Ok(S::NO_CONTENT.into_response())
}

pub(super) async fn watchlist(
    hub: &Hub,
    id: &str,
    peer: &str,
    body: Option<Value>,
) -> Result<Response, Problem> {
    let pool = &hub.pool;
    let Some(body) = body else {
        let items: Vec<String> = sqlx::query_scalar(
            "select watchlist from friendships where accepted_at is not null and
                ((requester_id=$1::uuid and recipient_id=$2::uuid)
                or (requester_id=$2::uuid and recipient_id=$1::uuid))",
        )
        .bind(id)
        .bind(peer)
        .fetch_optional(pool)
        .await?
        .ok_or(Problem::Missing)?;
        return Ok(data(json!(items)));
    };
    let key = body["mediaRef"]
        .as_str()
        .filter(|k| {
            k.starts_with("work_")
                && http::valid_ref(k)
                && !k.bytes().any(|b| b.is_ascii_uppercase())
        })
        .ok_or(http::INVALID)?;
    let remove = match body["action"].as_str() {
        Some("add") => false,
        Some("remove") => true,
        _ => return Err(http::INVALID),
    };
    let mut tx = registry::begin_user_write(pool, id, vec![]).await?;
    let keys = registry::resolve_write_refs(&mut tx, &[key]).await?;
    let items: Vec<String> = sqlx::query_scalar(
        "update friendships set watchlist=case when $4 then array_remove(watchlist,$3::text)
        when $3=any(watchlist) then watchlist else array_prepend($3::text,watchlist) end
        where accepted_at is not null and ((requester_id=$1::uuid and recipient_id=$2::uuid)
        or (requester_id=$2::uuid and recipient_id=$1::uuid)) returning watchlist",
    )
    .bind(id)
    .bind(peer)
    .bind(&keys[0])
    .bind(remove)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(Problem::Missing)?;
    tx.commit().await?;
    hub.notify(id, "refresh");
    hub.notify(peer, "refresh");
    Ok(data(json!(items)))
}
