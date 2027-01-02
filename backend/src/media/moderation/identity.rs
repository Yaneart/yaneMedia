use super::*;
use sqlx::{Row, postgres::PgRow};

fn input(v: &Value) -> Result<(&str, &str), Problem> {
    let field = v["field"]
        .as_str()
        .filter(|f| matches!(*f, "handle" | "displayName"))
        .ok_or(http::INVALID)?;
    let raw = v["value"]
        .as_str()
        .filter(|s| s.chars().count() <= 50 && !s.contains('\0'))
        .ok_or(http::INVALID)?;
    Ok((field, raw))
}

fn normalize(field: &str, raw: &str) -> Result<String, Problem> {
    if field == "handle" {
        return auth::normalize_handle(raw).ok_or(Problem::Bad("Введите незарезервированный адрес из 3–30 латинских букв, цифр или знаков подчёркивания."));
    }
    let name = raw
        .split(|c: char| c == '\u{feff}' || c.is_whitespace() && c != '\u{85}')
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    if !auth::valid_name(&name) || name.contains(['<', '>']) {
        return Err(Problem::Bad(
            "Введите имя от 2 до 50 символов без угловых скобок, эмодзи.",
        ));
    }
    Ok(name)
}

fn changed(user: &PgRow, field: &str, value: &str) -> Result<(), Problem> {
    if value
        == user.get::<&str, _>(if field == "handle" {
            "handle"
        } else {
            "display_name"
        })
    {
        return Err(Problem::Bad("Укажите новое значение."));
    }
    Ok(())
}

pub(super) async fn create(pool: &PgPool, id: &str, v: &Value) -> Result<Response, Problem> {
    let (field, raw) = input(v)?;
    let reason = publication::plain_text(v["reason"].as_str().ok_or(http::INVALID)?, 1000)?;
    let value = normalize(field, raw)?;
    let mut tx = pool.begin().await?;
    let user = accounts::lock(&mut tx, id).await?;
    if user.get::<bool, _>("admin")
        || user.get::<bool, _>("unlimited")
        || !user.get::<bool, _>(if field == "handle" {
            "handle_full"
        } else {
            "name_full"
        })
    {
        return Err(Problem::Conflict(
            "Это поле ещё можно изменить самостоятельно.",
        ));
    }
    changed(&user, field, &value)?;
    let result = sqlx::query("insert into profile_change_requests(user_id,field,value,reason) values($1::text::uuid,$2,$3,$4) on conflict do nothing")
    .bind(id).bind(field).bind(value).bind(reason).execute(&mut *tx).await?;
    if result.rows_affected() == 0 {
        return Err(Problem::Conflict(
            "Заявка по этому полю уже на рассмотрении.",
        ));
    }
    tx.commit().await?;
    Ok(S::NO_CONTENT.into_response())
}

pub(super) fn validate(v: &Value) -> Result<(), Problem> {
    let action = v["action"].as_str().ok_or(http::INVALID)?;
    if !matches!(action, "grant" | "edit" | "reject" | "unlimited")
        || !matches!(v["field"].as_str(), Some("handle" | "displayName"))
        || (action == "grant" || v.get("attempts").is_some())
            && !matches!(accounts::integer(&v["attempts"]), Some(1..=3))
        || (action == "reject" || v.get("requestId").is_some())
            && !v["requestId"].as_str().is_some_and(http::uuid)
    {
        return Err(http::INVALID);
    }
    if action == "edit" || v.get("value").is_some() {
        input(v)?;
    }
    if (action == "edit") != v.get("value").is_some()
        || (action == "grant") != v.get("attempts").is_some()
    {
        return Err(Problem::Bad(
            "Параметры не подходят для выбранного действия.",
        ));
    }
    Ok(())
}

pub(super) async fn decide(
    tx: &mut PgConnection,
    user: &PgRow,
    id: &str,
    v: &Value,
    decision: &str,
) -> Result<Option<(&'static str, Option<String>)>, Problem> {
    let action = v["action"].as_str().ok_or(http::INVALID)?;
    let handle = v["field"] == "handle";
    let mut detail = String::from(if handle {
        "Адрес профиля"
    } else {
        "Имя"
    });
    if let Some(request) = v["requestId"].as_str() {
        let result = sqlx::query("update profile_change_requests set status=$4,decision=$5,decided_at=date_trunc('milliseconds',clock_timestamp())
        where id=$1::text::uuid and user_id=$2::text::uuid and field=$3 and status='open'")
        .bind(request).bind(id).bind(v["field"].as_str()).bind(if action == "reject" { "rejected" } else { "resolved" })
        .bind(decision).execute(&mut *tx).await?;
        if result.rows_affected() == 0 {
            return Err(Problem::Conflict(
                "Заявка уже рассмотрена или не относится к этому полю.",
            ));
        }
    }
    let event = match action {
        "edit" => {
            let (field, raw) = input(v)?;
            let value = normalize(field, raw)?;
            changed(user, field, &value)?;
            let result = sqlx::query("update users set updated_at=date_trunc('milliseconds',clock_timestamp()),
            handle=case when $2 then $3 else handle end,display_name=case when $2 then display_name else $3 end where id=$1::text::uuid")
            .bind(id).bind(handle).bind(&value).execute(&mut *tx).await;
            match result {
                Err(sqlx::Error::Database(e)) if e.constraint() == Some("users_handle_unique") => {
                    return Ok(None);
                }
                Err(e) => return Err(e.into()),
                Ok(_) => {}
            }
            detail.push_str(if handle { " → @" } else { " → " });
            detail.push_str(&value);
            "profile_identity_edit"
        }
        "grant" => {
            if user.get::<bool, _>("unlimited") {
                return Err(Problem::Conflict("У аккаунта уже есть безлимитный доступ."));
            }
            let n = accounts::integer(&v["attempts"]).ok_or(http::INVALID)?;
            sqlx::query("update users set handle_change_limit=handle_change_limit+$2,display_name_change_limit=display_name_change_limit+$3 where id=$1::text::uuid")
            .bind(id).bind(if handle { n } else { 0 }).bind(if handle { 0 } else { n }).execute(&mut *tx).await?;
            detail.push_str(&format!(" · +{n}"));
            "profile_identity_grant"
        }
        "unlimited" => {
            sqlx::query("update users set profile_changes_unlimited=true where id=$1::text::uuid")
                .bind(id)
                .execute(&mut *tx)
                .await?;
            sqlx::query("update profile_change_requests set status='resolved',decision=$2,decided_at=date_trunc('milliseconds',clock_timestamp())
             where user_id=$1::text::uuid and status='open'").bind(id).bind(decision).execute(&mut *tx).await?;
            detail = String::from("Имя и адрес профиля");
            "profile_identity_unlimited"
        }
        "reject" => "profile_change_request_reject",
        _ => return Err(http::INVALID),
    };
    Ok(Some((event, Some(detail))))
}
