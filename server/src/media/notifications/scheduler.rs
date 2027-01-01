use super::*;
use futures_util::future::join_all;
use releases::tracked::Release;
use sqlx::postgres::PgRow;
use time::OffsetDateTime;
use tokio::time::{Duration, Instant, sleep, sleep_until, timeout};

pub(super) fn start(app: Arc<App>, hub: Hub, workers: &mut bot::Workers) {
    #[cfg(feature = "contract-fixtures")]
    if std::env::var("NODE_ENV").as_deref() == Ok("test") {
        delivery::controls(hub, app);
        return;
    }
    let delay = Duration::from_secs(15);
    if hub.channels.push.is_some() {
        let hub = hub.clone();
        let (app, stop) = (app.clone(), workers.cancel.clone());
        workers.tasks.push(tokio::spawn(async move {
            let mut next = Instant::now() + delay;
            while stop.run_until_cancelled(sleep_until(next)).await.is_some() {
                // Finish the claimed batch on graceful shutdown.
                if deliver(&app, &hub).await.is_err() {
                    eprintln!("Release Push delivery failed");
                }
                // Match setInterval: skip ticks while the previous batch is active.
                while next <= Instant::now() {
                    next += delay;
                }
            }
        }));
    }
    let stop = workers.cancel.clone();
    workers.tasks.push(tokio::spawn(async move {
        stop.run_until_cancelled(async {
            sleep(delay).await;
            loop {
                if scan(&app, &hub).await.is_err() {
                    eprintln!("Release notification scan failed");
                }
                sleep(Duration::from_secs(300)).await;
            }
        })
        .await;
    }));
}

pub(super) async fn deliver(app: &App, hub: &Hub) -> Result<(), Problem> {
    if let Some(push) = &hub.channels.push {
        push.drain(app).await?
    }
    Ok(())
}

pub(super) async fn scan(app: &App, hub: &Hub) -> Result<(), Problem> {
    let mut after = String::new();
    loop {
        let rows = sqlx::query(include_str!("tracked.sql"))
            .bind(&after)
            .fetch_all(&hub.pool)
            .await?;
        let (anime, tmdb): (Vec<_>, Vec<_>) = rows
            .iter()
            .partition(|r| r.get::<&str, _>("type") == "anime");
        let ids = anime
            .iter()
            .map(|r| r.get::<&str, _>("shikimori"))
            .collect::<Vec<_>>();
        if let Ok(found) = app.tracked_anime(&ids).await {
            for (row, id) in anime.into_iter().zip(ids) {
                record(hub, row.get("mediaRef"), found.get(id)).await?
            }
        }
        for group in tmdb.chunks(3) {
            for result in join_all(group.iter().map(|row| check(app, hub, row))).await {
                result?
            }
            sleep(Duration::from_millis(500)).await;
        }
        if rows.len() < 30 {
            return Ok(());
        }
        after = rows.last().unwrap().get("mediaRef");
        sleep(Duration::from_secs(1)).await;
    }
}

async fn check(app: &App, hub: &Hub, row: &PgRow) -> Result<(), Problem> {
    let request = app.tracked_tmdb(
        row.get::<&str, _>("type") == "movie",
        row.get("tmdb"),
        row.get("imdb"),
    );
    if let Ok(Ok(item)) = timeout(Duration::from_secs(10), request).await {
        record(hub, row.get("mediaRef"), item.as_ref()).await?;
    }
    Ok(())
}

pub(super) fn body(event: &str, season: Option<i32>, episode: Option<i32>) -> String {
    match event {
        "movie-soon" => "Премьера через три дня".into(),
        "movie-today" => "Сегодня премьера фильма".into(),
        _ => {
            let season = season
                .map(|s| format!(" {s}-го сезона"))
                .unwrap_or_default();
            let episode = episode
                .map(|e| format!("{e}-я серия"))
                .unwrap_or_else(|| "новая серия".into());
            format!("Завтра выйдет {episode}{season}")
        }
    }
}

async fn record(hub: &Hub, key: &str, item: Option<&Release>) -> Result<(), Problem> {
    let mut tx = crate::registry::begin_media_write(&hub.pool).await?;
    let Some(slug) = sqlx::query_scalar::<_, String>(
        "select slug from media_works where media_ref=$1 and redirect_media_ref is null for share",
    )
    .bind(key)
    .fetch_optional(&mut *tx)
    .await?
    else {
        return Ok(());
    };
    let now = OffsetDateTime::now_utc();
    let old = item.is_some_and(|r| {
        r.episode.is_none() && r.date.midnight().assume_utc() < now - time::Duration::days(2)
    });
    sqlx::query(
        "insert into release_notification_checks(media_ref,next_check_at)
         values($1,now()+case when $2 then interval '168 hours' else interval '4 hours' end)
         on conflict(media_ref) do update set next_check_at=excluded.next_check_at",
    )
    .bind(key)
    .bind(old)
    .execute(&mut *tx)
    .await?;
    let Some(r) = item else {
        return Ok(tx.commit().await?);
    };
    let event = match (r.episode, (r.date - releases::moscow(now)).whole_days()) {
        (None, 3) => "movie-soon",
        (None, 0) => "movie-today",
        (Some(_), 1) => "episode-tomorrow",
        _ => return Ok(tx.commit().await?),
    };
    let event_key = r.episode.map_or_else(
        || event.to_string(),
        |e| format!("{event}:{}:{e}", r.season.unwrap_or_default()),
    );
    let date = r.date.to_string();
    let notices = sqlx::query_as::<_, (String, String, bool)>(include_str!("enqueue.sql"))
        .bind(event)
        .bind(event_key)
        .bind(&r.title)
        .bind(&r.poster)
        .bind(&date)
        .bind(r.season)
        .bind(r.episode)
        .bind(key)
        .bind(hub.channels.push.as_ref().map(|p| &p.public))
        .fetch_all(&mut *tx)
        .await?;
    // The queue must survive a process exit while waiting for the tab.
    tx.commit().await?;
    let path = format!("/media/{}", delivery::component(&slug));
    let detail = body(event, r.season, r.episode);
    let shown = join_all(notices.iter().map(|(id, user, popup)| {
        hub.notify(user, "releases");
        let card = popup.then(|| json!({"id":id,"title":r.title,"detail":detail,"path":path}));
        async move { hub.show(user, id, card).await.then_some(id) }
    }))
    .await
    .into_iter()
    .flatten()
    .collect::<Vec<_>>();
    if !shown.is_empty() {
        sqlx::query(
            "delete from push_deliveries where notification_id=any($1::text[]::uuid[])
             and release_date=$2::date",
        )
        .bind(shown)
        .bind(date)
        .execute(&hub.pool)
        .await?;
    }
    Ok(())
}
