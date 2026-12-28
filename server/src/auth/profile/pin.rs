use super::*;
use registration::{dto_length, hash_password, valid_email};

pub(super) fn status(owner: &Session, configured: bool) -> Response {
    data(json!({"configured":configured,"email":owner.email}))
}

pub(super) async fn process(
    pool: &PgPool,
    owner: &Session,
    session: &str,
    action: &str,
    body: &Value,
) -> Result<Response, sqlx::Error> {
    let pin = body["pin"].as_str().unwrap_or_default();
    if action != "remove" && (pin.len() != 4 || !pin.bytes().all(|b| b.is_ascii_digit())) {
        return Ok(bad_input());
    }
    let verify = action == "verify";
    let (secret, query) = if verify {
        let email = body["email"].as_str().unwrap_or_default();
        if trim(email) != email || valid_email(email).is_none() {
            return Ok(bad_input());
        }
        if owner.email.as_deref() != Some(email) {
            return Ok(error(
                StatusCode::UNAUTHORIZED,
                "AUTH_REQUIRED",
                "Unauthorized",
            ));
        }
        (pin, "SELECT kids_pin_hash FROM users WHERE id=$1::uuid")
    } else {
        let password = body["password"].as_str().unwrap_or_default();
        if !(8..=128).contains(&dto_length(password)) {
            return Ok(bad_input());
        }
        (
            password,
            "SELECT password_hash FROM users WHERE id=$1::uuid",
        )
    };
    let invalid = || {
        if verify {
            error(
                StatusCode::FORBIDDEN,
                "KIDS_PIN_INVALID",
                "Неверный PIN-код",
            )
        } else {
            error(
                StatusCode::FORBIDDEN,
                "KIDS_PASSWORD_INVALID",
                "Неверный пароль",
            )
        }
    };
    let hash: Option<String> = sqlx::query_scalar(query)
        .bind(&owner.id)
        .fetch_one(pool)
        .await?;
    let Some(hash) = hash else {
        return Ok(if verify {
            error(
                StatusCode::NOT_FOUND,
                "KIDS_PIN_NOT_CONFIGURED",
                "PIN-код не задан",
            )
        } else {
            invalid()
        });
    };
    match login::verify_password(&hash, secret.to_owned()).await {
        Ok(true) => (),
        Ok(false) => return Ok(invalid()),
        Err(_) => return Ok(internal_error()),
    }
    let new_pin = if action == "set" {
        let Some(hash) = hash_password(pin.to_owned()).await else {
            return Ok(internal_error());
        };
        Some(hash)
    } else {
        None
    };
    // Argon2 runs outside the transaction. A reset, logout or PIN change may have won.
    let mut tx = pool.begin().await?;
    if lock_owner(&mut tx, session).await?.as_ref() != Some(&owner.id) {
        return Ok(Denied::Anonymous.into_response());
    }
    let result = if verify {
        let current: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT FROM users WHERE id=$1::uuid AND email=$2 AND kids_pin_hash=$3)",
        )
        .bind(&owner.id)
        .bind(&owner.email)
        .bind(hash)
        .fetch_one(&mut *tx)
        .await?;
        if !current {
            return Ok(invalid());
        }
        data(json!({"verified":true}))
    } else {
        let written =
            sqlx::query("UPDATE users SET kids_pin_hash=$3 WHERE id=$1::uuid AND password_hash=$2")
                .bind(&owner.id)
                .bind(hash)
                .bind(new_pin)
                .execute(&mut *tx)
                .await?;
        if written.rows_affected() != 1 {
            return Ok(invalid());
        }
        status(owner, action == "set")
    };
    tx.commit().await?;
    Ok(result)
}
