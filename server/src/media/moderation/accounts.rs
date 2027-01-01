use super::*;
use sqlx::{Row, postgres::PgRow};

pub(super) async fn lock(tx: &mut PgConnection, id: &str) -> Result<PgRow, Problem> {
    // Evaluate deadlines after LockRows, even if the blocking transaction rolls back.
    sqlx::query("select role='admin' as admin,handle,display_name,bio,avatar_asset_id is not null as avatar,
    profile_changes_unlimited as unlimited,handle_changes>=handle_change_limit as handle_full,
    display_name_changes>=display_name_change_limit as name_full,
    coalesce(posting_restricted_until>clock_timestamp(),false) as restricted,
    banned_at is not null and (banned_until is null or banned_until>clock_timestamp()) as banned,
    banned_until is null as indefinite,sponsor_since is not null as sponsored,
    sponsor_since is not null and sponsor_until is null as permanent
    from (select * from users where id=$1::text::uuid for update) locked")
    .bind(id).fetch_optional(tx).await?.ok_or(Problem::Missing)
}

// JSON numbers such as 3.0 and 3e0 also represent whole days or attempts.
pub(super) fn integer(value: &Value) -> Option<i32> {
    value
        .as_f64()
        .filter(|n| n.fract() == 0.0 && (0.0..=f64::from(i32::MAX)).contains(n))
        .map(|n| n as i32)
}

pub(super) async fn apply(
    pool: &PgPool,
    admin: &str,
    id: &str,
    action: &str,
    v: &Value,
    decision: &str,
    #[cfg(feature = "contract-friends")] hub: &friends::Hub,
) -> Result<Response, Problem> {
    let done = S::NO_CONTENT.into_response();
    let field = v["field"].as_str().unwrap_or_default();
    let days = match action {
        "posting" => match &v["days"] {
            Value::String(s) => catalog::http::number(s),
            Value::Bool(b) => Some(f64::from(u8::from(*b))),
            n => n.as_f64(),
        }
        .filter(|n| (0.0..=90.0).contains(n) && n.fract() == 0.)
        .ok_or(http::INVALID)? as i32,
        "ban" => {
            if !v["banned"].is_boolean() {
                return Err(http::INVALID);
            }
            match v.get("days") {
                None => 0,
                Some(n) => match integer(n) {
                    Some(d @ (1 | 3 | 7 | 14 | 30 | 90)) => d,
                    _ => return Err(http::INVALID),
                },
            }
        }
        "sponsor" => match integer(&v["term"]) {
            Some(d @ (30 | 90 | 365)) => d,
            _ if matches!(v["term"].as_str(), Some("permanent" | "remove")) => 0,
            _ => return Err(http::INVALID),
        },
        "field" if !matches!(field, "avatar" | "bio" | "handle" | "displayName") => {
            return Err(http::INVALID);
        }
        "identity" => {
            identity::validate(v)?;
            0
        }
        _ => 0,
    };
    let mut tx = pool.begin().await?;
    let user = lock(&mut tx, id).await?;
    if action != "sponsor" && user.get::<bool, _>("admin") {
        return Err(Problem::Conflict(if action == "identity" {
            "Администратор может редактировать свой профиль самостоятельно."
        } else {
            "Это действие недоступно для администраторов."
        }));
    }
    let (event, detail) = match action {
        "posting" => {
            if days == 0 && !user.get::<bool, _>("restricted") {
                return Ok(done);
            }
            let until = sqlx::query_scalar(r#"update users set posting_restricted_until=
            date_trunc('milliseconds',clock_timestamp())+nullif($2,0)*interval '24 hours' where id=$1::text::uuid
            returning to_char(posting_restricted_until at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')"#)
            .bind(id).bind(days).fetch_one(&mut *tx).await?;
            (
                if days > 0 {
                    "posting_restrict"
                } else {
                    "posting_restore"
                },
                until,
            )
        }
        "ban" => {
            let ban = v["banned"] == true;
            if user.get::<bool, _>("banned") == ban
                && (!ban || days == 0 && user.get::<bool, _>("indefinite"))
            {
                return Ok(done);
            }
            let until = sqlx::query_scalar(r#"with stamp as (select date_trunc('milliseconds',clock_timestamp()) t)
            update users set banned_at=case when $2 then t end,
            banned_until=case when $2 then t+nullif($3,0)*interval '24 hours' end from stamp where id=$1::text::uuid
            returning to_char(banned_until at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')"#)
            .bind(id).bind(ban).bind(days).fetch_one(&mut *tx).await?;
            (if ban { "account_ban" } else { "account_unban" }, until)
        }
        "sponsor" => {
            let remove = v["term"] == "remove";
            if remove && !user.get::<bool, _>("sponsored")
                || !remove && days == 0 && user.get::<bool, _>("permanent")
            {
                return Ok(done);
            }
            if days > 0 && user.get::<bool, _>("permanent") {
                return Err(Problem::Conflict(
                    "У пользователя уже действует бессрочный статус.",
                ));
            }
            let until = sqlx::query_scalar(r#"with stamp as (select date_trunc('milliseconds',clock_timestamp()) t)
            update users set sponsor_since=case when $2 then null when sponsor_until>t then sponsor_since else t end,
            sponsor_until=(case when sponsor_since is not null and sponsor_until>t then date_trunc('milliseconds',sponsor_until)
              else t end)+nullif($3,0)*interval '24 hours',
            avatar_frame=case when $2 then null else avatar_frame end from stamp where id=$1::text::uuid
            returning to_char(sponsor_until at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')"#)
            .bind(id).bind(remove).bind(days).fetch_one(&mut *tx).await?;
            (
                if remove {
                    "sponsor_remove"
                } else {
                    "sponsor_grant"
                },
                until,
            )
        }
        "field" => {
            let changed = match field {
                "avatar" => user.get("avatar"),
                "bio" => !user.get::<&str, _>("bio").is_empty(),
                "displayName" => user.get::<&str, _>("display_name") != "Пользователь",
                _ => true,
            };
            if !changed {
                return Ok(done);
            }
            let handle = if field == "handle" {
                Some(replacement()?)
            } else {
                None
            };
            sqlx::query("update users set updated_at=date_trunc('milliseconds',clock_timestamp()),
            avatar_asset_id=case when $2='avatar' then null else avatar_asset_id end,
            bio=case when $2='bio' then '' else bio end,handle=coalesce($3,handle),
            display_name=case when $2='displayName' then 'Пользователь' else display_name end where id=$1::text::uuid")
            .bind(id).bind(field).bind(handle).execute(&mut *tx).await?;
            ("profile_field_remove", Some(field.to_owned()))
        }
        "identity" => match identity::decide(&mut tx, &user, id, v, decision).await? {
            Some(event) => event,
            None => return Ok(auth::handle_taken()),
        },
        _ => return Err(http::INVALID),
    };
    sqlx::query("insert into moderation_events(administrator_user_id,subject_user_id,entity_id,action,detail,decision)
    values($1::text::uuid,$2::text::uuid,$3,$4::text::moderation_action,$5,$6)")
    .bind(admin).bind(id).bind(v["requestId"].as_str().unwrap_or(id)).bind(event).bind(detail).bind(decision).execute(&mut *tx).await?;
    if event == "account_ban" {
        #[cfg(feature = "contract-friends")]
        {
            hub.commit_user_revocation(tx, id).await?;
            return Ok(done);
        }
        #[cfg(not(feature = "contract-friends"))]
        sqlx::query("delete from sessions where user_id=$1::text::uuid")
            .bind(id)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(done)
}

fn replacement() -> Result<String, Problem> {
    let mut bytes = [0; 16];
    getrandom::fill(&mut bytes).map_err(|_| Problem::Internal)?;
    let n = u128::from_be_bytes(bytes);
    let mut handle = String::from("u_");
    for i in (0..26).rev() {
        handle.push(b"0123456789abcdefghjkmnpqrstvwxyz"[((n >> (5 * i)) & 31) as usize] as char);
    }
    Ok(handle)
}
