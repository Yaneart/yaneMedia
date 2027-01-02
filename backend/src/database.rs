use sqlx::{PgPool, postgres::PgPoolOptions};
use std::time::Duration;

pub async fn connect(url: &str) -> Result<PgPool, &'static str> {
    if !url.starts_with("postgres://") && !url.starts_with("postgresql://") {
        return Err("invalid DATABASE_URL");
    }

    let pool = PgPoolOptions::new()
        .max_connections(10)
        .acquire_timeout(Duration::from_secs(5))
        .after_connect(|conn, _| {
            Box::pin(async move {
                sqlx::raw_sql(
                    "SET SESSION CHARACTERISTICS AS TRANSACTION ISOLATION LEVEL READ COMMITTED;
                           SET lock_timeout = '5s'",
                )
                .execute(conn)
                .await?;
                Ok(())
            })
        })
        .connect(url)
        .await
        .map_err(|_| "PostgreSQL connection failed")?;

    if !matches!(
        sqlx::query_scalar::<_, i32>("select 1")
            .fetch_one(&pool)
            .await,
        Ok(1)
    ) {
        pool.close().await;
        return Err("PostgreSQL startup check failed");
    }
    Ok(pool)
}

#[cfg(test)]
mod tests;
