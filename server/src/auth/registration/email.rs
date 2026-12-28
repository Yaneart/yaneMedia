use super::*;

fn conflict(message: &str) -> Response {
    error(StatusCode::CONFLICT, "RESOURCE_CONFLICT", message)
}
const TAKEN: &str = "Эта почта уже привязана к другому аккаунту.";
const UNAVAILABLE: &str = "Добавление почты недоступно для этого аккаунта.";

impl Credentials {
    pub(super) async fn add_email(
        &self,
        user: Session,
        email: Address,
        password: String,
        session: String,
    ) -> Result<Response, sqlx::Error> {
        if user.email.is_some() {
            return Ok(conflict(UNAVAILABLE));
        }
        let Some(mail) = &self.mail else {
            return Ok(error(
                StatusCode::SERVICE_UNAVAILABLE,
                "MAIL_NOT_CONFIGURED",
                "Отправка писем не настроена. Можно продолжить без аккаунта.",
            ));
        };
        if self.conflict(email.as_ref()).await?.is_some() {
            return Ok(conflict(TAKEN));
        }
        let Some(token) = generate_token() else {
            return Ok(internal_error());
        };
        let Some(password) = hash_password(password).await else {
            return Ok(internal_error());
        };
        let mut tx = self.pool.begin().await?;
        if lock_owner(&mut tx, &session).await?.as_ref() != Some(&user.id) {
            return Ok(Denied::Anonymous.into_response());
        }
        let eligible: bool = sqlx::query_scalar(
            "SELECT email IS NULL AND telegram_subject IS NOT NULL FROM users WHERE id=$1::uuid",
        )
        .bind(&user.id)
        .fetch_one(&mut *tx)
        .await?;
        if !eligible {
            return Ok(conflict(UNAVAILABLE));
        }
        let hash = digest(&token);
        let prior = sqlx::query(
            "INSERT INTO email_verification_tokens(user_id,token_hash,expires_at,pending_email,pending_password_hash)
            VALUES($1::uuid,$2,clock_timestamp()+interval '24 hours',$3,$4)
            ON CONFLICT(user_id) DO UPDATE SET token_hash=excluded.token_hash,expires_at=excluded.expires_at,
                created_at=clock_timestamp(),pending_email=excluded.pending_email,pending_password_hash=excluded.pending_password_hash
            WHERE email_verification_tokens.created_at<=clock_timestamp()-interval '60 seconds'
            RETURNING old.token_hash::text,old.created_at::text,old.expires_at::text,old.pending_email,old.pending_password_hash",
        )
        .bind(&user.id)
        .bind(&hash)
        .bind(email.to_string())
        .bind(password)
        .fetch_optional(&mut *tx)
        .await?;
        let Some(prior) = prior else {
            return Ok(error(
                StatusCode::TOO_MANY_REQUESTS,
                "RATE_LIMITED",
                "Повторите запрос через минуту.",
            ));
        };
        tx.commit().await?;
        let url = format!(
            "{}/verify-email?add=1#token={token}",
            self.origin.to_str().unwrap()
        );
        self.send_verification(mail, email, &url, &hash, Some(prior), success())
            .await
    }

    pub(super) async fn confirm(
        &self,
        user: &Session,
        hash: &str,
        session: &str,
    ) -> Result<Response, sqlx::Error> {
        let mut tx = self.pool.begin().await?;
        if lock_owner(&mut tx, session).await?.as_ref() != Some(&user.id) {
            return Ok(Denied::Anonymous.into_response());
        }
        let result = sqlx::query(
            "WITH pending AS (
            DELETE FROM email_verification_tokens WHERE user_id=$1::uuid AND token_hash=$2::char(64)
            AND expires_at>clock_timestamp() AND pending_email IS NOT NULL AND pending_password_hash IS NOT NULL
            RETURNING pending_email,pending_password_hash)
            UPDATE users SET email=pending_email,password_hash=pending_password_hash,email_verified_at=now(),updated_at=now()
            FROM pending WHERE id=$1::uuid AND email IS NULL AND email_verified_at IS NULL AND telegram_subject IS NOT NULL",
        )
        .bind(&user.id)
        .bind(hash)
        .execute(&mut *tx)
        .await;
        match result {
            Err(sqlx::Error::Database(e)) if e.constraint() == Some("users_email_unique") => {
                Ok(conflict(TAKEN))
            }
            Err(e) => Err(e),
            Ok(r) if r.rows_affected() == 1 => {
                tx.commit().await?;
                Ok(success())
            }
            _ => Ok(invalid(
                "Ссылка недействительна или срок её действия истёк.",
            )),
        }
    }
}
