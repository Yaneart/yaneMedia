use super::canonicalization::move_library;
use sqlx::{Postgres, Transaction};

pub(super) async fn merge(
    tx: &mut Transaction<'_, Postgres>,
    target: &str,
    sources: &[&str],
) -> sqlx::Result<()> {
    move_library(tx, target, sources, None).await?;
    sqlx::query("delete from release_notification_checks where media_ref=any($1)")
        .bind(sources)
        .execute(&mut **tx)
        .await?;
    for statement in [
        "update media_comments set media_ref=$1 where media_ref=any($2)",
        "with moved as (
            delete from telegram_bot_mutes where media_ref=any($2) returning user_id
        )
        insert into telegram_bot_mutes(user_id,media_ref)
        select user_id,$1 from moved on conflict do nothing",
        "update friendships set watchlist=array(
            select case when ref=any($2::text[]) then $1 else ref end
            from unnest(watchlist) with ordinality as entries(ref,pos)
            group by 1 order by min(pos)
        ) where watchlist && $2::text[]",
        "update media_work_aliases set media_ref=$1 where media_ref=any($2)",
        "update media_works set redirect_media_ref=$1,updated_at=date_trunc('milliseconds',statement_timestamp())
         where media_ref=any($2)",
    ] {
        sqlx::query(statement).bind(target).bind(sources).execute(&mut **tx).await?;
    }
    Ok(())
}
