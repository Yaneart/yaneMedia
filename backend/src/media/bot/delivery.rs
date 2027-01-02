use super::*;
use api::{Failure, Sent};
use sqlx::Row;

const ELIGIBLE: &str = "a.chat_id is not null and u.release_notifications_enabled
    and not ('release.telegram'=any(u.muted_notifications))
    and (u.banned_at is null or u.banned_until<=now())
    and (a.mode='instant' or (a.mode='daily' and a.last_digest_on is distinct from clock.day
    and clock.moscow::time>=time '20:00'))";
const CLOCK: &str =
    "with local_time as (select $1::text::timestamptz at time zone 'Europe/Moscow' as moscow),
    clock as (select moscow,moscow::date as day from local_time)";
const PENDING: &str = "from release_notifications n join favorites f using(user_id,media_ref)
    join media_works w on w.media_ref=n.media_ref and w.redirect_media_ref is null
    where n.user_id=a.user_id and (
      (n.event='episode-tomorrow' and n.release_date=clock.day+1) or
      (n.event='movie-soon' and n.release_date=clock.day+3) or
      (n.event='movie-today' and n.release_date between clock.day-case when a.mode='daily' then 1 else 0 end and clock.day))
    and (n.created_at>=a.enabled_at or n.release_date>(a.enabled_at at time zone 'Europe/Moscow')::date)
    and not exists(select 1 from telegram_bot_mutes m where m.user_id=n.user_id and m.media_ref=n.media_ref)
    and not exists(select 1 from telegram_bot_deliveries d where d.notification_id=n.id and d.release_date=n.release_date)";

// Only the static fragments above are interpolated. All variable values are bound.
impl Bot {
    pub(super) async fn deliver(&self, pool: &PgPool, now: &str, stop: &CancellationToken) -> Sent {
        let users = sqlx::query_scalar::<_, String>(sqlx::AssertSqlSafe(format!(
            "{CLOCK}
            select a.user_id::text from clock,telegram_bot_accounts a join users u on u.id=a.user_id
            where {ELIGIBLE} and exists(select 1 {PENDING}) order by a.user_id limit 40"
        )))
        .bind(now)
        .fetch_all(pool)
        .await?;
        for user in users {
            if stop.is_cancelled() {
                break;
            }
            if let Err(err) = self.pending(pool, now, &user).await {
                eprintln!("Telegram release message failed");
                if matches!(err, Failure::Api(429, _)) {
                    break;
                }
            }
        }
        Ok(())
    }
    async fn pending(&self, pool: &PgPool, now: &str, user: &str) -> Sent {
        let mut tx = pool.begin().await?;
        let account = sqlx::query_as::<_, (String, bool, String)>(sqlx::AssertSqlSafe(format!(
            "{CLOCK}
            select a.chat_id,a.mode='daily',clock.day::text from clock,telegram_bot_accounts a join users u on u.id=a.user_id
            where a.user_id=$2::text::uuid and {ELIGIBLE} for update of a skip locked"
        )))
            .bind(now).bind(user).fetch_optional(&mut *tx).await?;
        let Some((chat, daily, day)) = account else {
            return Ok(());
        };
        let rows = sqlx::query(sqlx::AssertSqlSafe(format!(
            "{CLOCK}
            select r.* from clock,telegram_bot_accounts a,lateral (
            select n.id::text,n.release_date::text,n.media_ref,w.slug,n.title,n.event,n.episode,n.season
            {PENDING} order by n.release_date,n.id limit $3) r where a.user_id=$2::text::uuid order by r.release_date,r.id"
        )))
            .bind(now).bind(user).bind(if daily{100}else{1}).fetch_all(&mut *tx).await?;
        if rows.is_empty() {
            return Ok(());
        }
        let mut lines = vec![];
        let mut buttons = vec![];
        if daily {
            lines.push(
                if rows
                    .iter()
                    .all(|r| r.get::<&str, _>("event") == "episode-tomorrow")
                {
                    "Завтра выйдут серии из избранного"
                } else {
                    "Сводка релизов из избранного"
                }
                .into(),
            );
        }
        for r in rows.iter().take(10) {
            let title = r.get::<&str, _>("title");
            let episode = r.get::<Option<i32>, _>("episode");
            let season = r.get::<Option<i32>, _>("season");
            let date = r
                .get::<&str, _>("release_date")
                .split('-')
                .rev()
                .collect::<Vec<_>>()
                .join(".");
            let label = match r.get::<&str, _>("event") {
                "episode-tomorrow" => {
                    format!("завтра выйдет серия {}", episode.unwrap_or_default())
                }
                "movie-soon" => "скоро премьера".into(),
                _ => "дата премьеры".into(),
            };
            lines.push(format!("{} · {label} · {date}", cards::cut(title, 250)));
            let text = match (daily, episode) {
                (true, Some(n)) => format!("{title} · серия {n}"),
                (true, None) => title.to_owned(),
                (false, Some(_)) => "Открыть серию".into(),
                (false, None) => "Открыть фильм".into(),
            };
            let url = self.media_url(r.get("slug"), episode.map(i64::from), season.map(i64::from));
            let action = self.action(user, &format!("mute:{}", r.get::<&str, _>("media_ref")));
            buttons.push(
                json!([{"text":text,"url":url},{"text":"Не напоминать","callback_data":action}]),
            );
        }
        if rows.len() > 10 {
            lines.push(format!("Ещё {} в уведомлениях сайта.", rows.len() - 10))
        }
        match self.send(&chat, &lines.join("\n"), buttons, None).await {
            Err(Failure::Api(403, _)) => {
                sqlx::query("update telegram_bot_accounts set mode='off',enabled_at=null where user_id=$1::text::uuid").bind(user).execute(&mut *tx).await?;
            }
            result => {
                result?;
                let ids: Vec<String> = rows.iter().map(|r| r.get("id")).collect();
                let dates: Vec<String> = rows.iter().map(|r| r.get("release_date")).collect();
                sqlx::query("insert into telegram_bot_deliveries(notification_id,release_date)
                    select id::uuid,d::date from unnest($1::text[],$2::text[]) t(id,d) on conflict do nothing")
                    .bind(ids).bind(dates).execute(&mut *tx).await?;
                if daily {
                    sqlx::query("update telegram_bot_accounts set last_digest_on=$2::text::date where user_id=$1::text::uuid")
                        .bind(user).bind(day).execute(&mut *tx).await?;
                }
            }
        }
        tx.commit().await?;
        Ok(())
    }
}
