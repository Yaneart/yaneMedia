use super::*;

struct Draft {
    title: Option<String>,
    body: Option<String>,
    spoiler: Option<bool>,
    expected: Option<String>,
}

fn draft(value: &Value, create: bool) -> Result<Draft, Problem> {
    if !value.as_object().is_some_and(|o| {
        !o.is_empty()
            && o.keys().all(|k| {
                matches!(k.as_str(), "title" | "body" | "isSpoiler")
                    || (!create && k == "expectedUpdatedAt")
            })
    }) {
        return Err(Problem::Bad(
            "Укажите только разрешённые поля для изменения",
        ));
    }
    let text = |field: &str, min, max| {
        if !create && value.get(field).is_none() {
            return Ok(None);
        }
        let s = http::trim(value[field].as_str().ok_or(http::INVALID)?);
        let normalized = if field == "title" {
            s.split(|c: char| c == '\u{feff}' || c.is_whitespace() && c != '\u{85}')
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join(" ")
        } else {
            s.replace("\r\n", "\n").replace('\r', "\n")
        };
        if normalized.contains(['<', '>', '\0'])
            || !(min..=max).contains(&normalized.chars().count())
        {
            return Err(http::INVALID);
        }
        Ok(Some(normalized))
    };
    let spoiler = if create || value.get("isSpoiler").is_some() {
        Some(value["isSpoiler"].as_bool().ok_or(http::INVALID)?)
    } else {
        None
    };
    let expected = if create {
        None
    } else {
        let s = value["expectedUpdatedAt"].as_str().ok_or(http::INVALID)?;
        if s.len() != 24
            || s.as_bytes()[10] != b'T'
            || !s.ends_with('Z')
            || time::OffsetDateTime::parse(s, &time::format_description::well_known::Rfc3339)
                .is_err()
        {
            return Err(http::INVALID);
        }
        Some(s.to_owned())
    };
    Ok(Draft {
        title: text("title", 1, 120)?,
        body: text("body", 20, 10000)?,
        spoiler,
        expected,
    })
}

async fn allowed(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    owner: &str,
) -> Result<Option<Response>, Problem> {
    let (verified, restricted) = sqlx::query_as::<_, (bool,bool)>(
        "select email_verified_at is not null or telegram_subject is not null,
        coalesce(posting_restricted_until>clock_timestamp(),false) from users where id=$1::text::uuid for share",
    )
        .bind(owner).fetch_one(&mut **tx).await?;
    Ok(if !verified {
        Some(error(
            S::FORBIDDEN,
            "EMAIL_VERIFICATION_REQUIRED",
            "Подтвердите email перед публикацией",
        ))
    } else if restricted {
        Some(error(
            S::FORBIDDEN,
            "POSTING_RESTRICTED",
            "Публикация временно ограничена. Причина указана в разделе «Уведомления модерации» в профиле.",
        ))
    } else {
        None
    })
}

pub(super) async fn apply(
    app: &App,
    user: &Session,
    key: &str,
    req: Request,
) -> Result<Response, Problem> {
    let create = req.method() == Method::POST;
    let delete = req.method() == Method::DELETE;
    let input = if delete {
        if req
            .headers()
            .get(CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| {
                v.split(';')
                    .next()
                    .unwrap()
                    .trim()
                    .eq_ignore_ascii_case("application/json")
            })
        {
            let Ok(bytes) = axum::body::to_bytes(req.into_body(), 102400).await else {
                return Ok(error(
                    S::PAYLOAD_TOO_LARGE,
                    "PAYLOAD_TOO_LARGE",
                    "Payload too large",
                ));
            };
            if !bytes.is_empty()
                && !matches!(
                    serde_json::from_slice::<Value>(&bytes),
                    Ok(Value::Object(_) | Value::Array(_))
                )
            {
                return Err(Problem::Bad("Invalid request body"));
            }
        }
        None
    } else {
        let (_, body) = match auth::json_body(req).await {
            Ok(b) => b,
            Err(r) => return Ok(r),
        };
        Some(draft(&body, create)?)
    };
    let prepared = if create {
        match ratings::card(app, key.into()).await {
            Ok(m) => Some(m),
            Err(r) => return Ok(r),
        }
    } else {
        None
    };
    let mut tx = registry::begin_user_write(&app.pool, &user.id, vec![]).await?;
    let select = |id: String| {
        sqlx::query(concat!(
            include_str!("select.sql"),
            " where r.review_id=$1 and r.user_id=$2::text::uuid and r.deleted_at is null"
        ))
        .bind(id)
        .bind(&user.id)
    };
    let (row, media) = if let Some(mut media) = prepared {
        let target = ratings::current(&mut tx, &mut media).await?;
        if let Some(r) = allowed(&mut tx, &user.id).await? {
            return Ok(r);
        }
        let d = input.unwrap();
        let id = sqlx::query_scalar::<_,String>(
            "insert into reviews(user_id,media_ref,title,body,is_spoiler,created_at,updated_at)
            values($1::text::uuid,$2,$3,$4,$5,date_trunc('milliseconds',now()),date_trunc('milliseconds',now()))
            on conflict(user_id,media_ref) where user_id is not null and deleted_at is null do nothing returning review_id",
        )
            .bind(&user.id).bind(target).bind(d.title).bind(d.body).bind(d.spoiler).fetch_optional(&mut *tx).await?;
        let Some(id) = id else {
            return Ok(error(
                S::CONFLICT,
                "REVIEW_ALREADY_EXISTS",
                "У вас уже есть активная рецензия на это произведение",
            ));
        };
        let row = select(id).fetch_one(&mut *tx).await?;
        tx.commit().await?;
        (row, media)
    } else {
        let current = sqlx::query(
            "select media_ref,user_id::text,title,body,is_spoiler,deleted_at is not null as deleted,
            to_char(updated_at at time zone 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') as updated
            from reviews where review_id=$1",
        )
        .bind(key)
        .fetch_optional(&mut *tx)
        .await?;
        let Some(row) = current.filter(|r| delete || !r.get::<bool, _>("deleted")) else {
            return Ok(missing());
        };
        if row.get::<Option<&str>, _>("user_id") != Some(&user.id) {
            return Ok(error(
                S::FORBIDDEN,
                "ACTION_FORBIDDEN",
                "Изменять рецензию может только её автор",
            ));
        }
        let Some(d) = input else {
            sqlx::query(
                "update reviews set deleted_at=clock_timestamp()
                 where review_id=$1 and user_id=$2::text::uuid and deleted_at is null",
            )
            .bind(key)
            .bind(&user.id)
            .execute(&mut *tx)
            .await?;
            tx.commit().await?;
            return Ok(S::NO_CONTENT.into_response());
        };
        let conflict = || {
            error(
                S::CONFLICT,
                "EDIT_CONFLICT",
                "Рецензия была изменена. Обновите данные и повторите попытку",
            )
        };
        if d.expected.as_deref() != Some(row.get("updated")) {
            return Ok(conflict());
        }
        if d.title.is_none() && d.body.is_none() && d.spoiler.is_none() {
            return Err(Problem::Bad(
                "Укажите хотя бы одно поле рецензии для изменения",
            ));
        }
        if d.title
            .as_deref()
            .is_some_and(|v| v != row.get::<&str, _>("title"))
            || d.body
                .as_deref()
                .is_some_and(|v| v != row.get::<&str, _>("body"))
            || d.spoiler
                .is_some_and(|v| v != row.get::<bool, _>("is_spoiler"))
        {
            if let Some(r) = allowed(&mut tx, &user.id).await? {
                return Ok(r);
            }
            let result = sqlx::query(
                "update reviews set title=coalesce($3,title),body=coalesce($4,body),
                is_spoiler=coalesce($5,is_spoiler),
                updated_at=greatest(date_trunc('milliseconds',now()),updated_at+interval '1 millisecond')
                where review_id=$1 and user_id=$2::text::uuid and deleted_at is null
                and date_trunc('milliseconds',updated_at)=$6::text::timestamptz",
            )
                .bind(key).bind(&user.id).bind(d.title).bind(d.body).bind(d.spoiler).bind(d.expected).execute(&mut *tx).await?;
            if result.rows_affected() == 0 {
                return Ok(conflict());
            }
        }
        // Resolving a card can require the exclusive registry lock and retire
        // the ID even after an unchanged PATCH. Re-read the active row below.
        tx.commit().await?;
        let media = match ratings::card(app, row.get("media_ref")).await {
            Ok(m) => m,
            Err(r) => return Ok(r),
        };
        let Some(row) = select(key.to_owned()).fetch_optional(&app.pool).await? else {
            return Ok(missing());
        };
        (row, media)
    };
    Ok(response(
        if create { S::CREATED } else { S::OK },
        json!({"data":dto(&row,media,Some(user),false,false)}),
    ))
}
