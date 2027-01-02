use super::connect;
use sqlx::{Connection, PgConnection, Postgres, Transaction, query, query_scalar};

async fn insert(tx: &mut Transaction<'_, Postgres>) -> sqlx::Result<()> {
    query("select pg_advisory_xact_lock(725134, 7)")
        .execute(&mut **tx)
        .await?;
    query("insert into probe values (1)")
        .execute(&mut **tx)
        .await?;
    Ok(())
}

async fn count(conn: &mut PgConnection) -> sqlx::Result<i64> {
    query_scalar("select count(*) from probe")
        .fetch_one(conn)
        .await
}

async fn check_released(pool: &sqlx::PgPool, conn: &mut PgConnection) -> sqlx::Result<()> {
    query("select pg_advisory_xact_lock(725134, 7)")
        .execute(&mut *conn)
        .await?;
    assert_eq!(count(conn).await?, 2);
    // SQLx finishes its asynchronous return-to-pool ping after rollback.
    while pool.num_idle() == 0 {
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    Ok(())
}

#[tokio::test]
#[ignore = "requires isolated PostgreSQL pilot database (see backend/README.md)"]
async fn transactions() -> sqlx::Result<()> {
    let url = std::env::var("DATABASE_URL").unwrap();
    assert!(url == "postgresql://pilot:pilot@127.0.0.1:5432/pilot");
    let pool = connect(&url).await.unwrap();
    let mut observer = pool.acquire().await?;
    query("create table probe (id int)")
        .execute(&mut *observer)
        .await?;

    let mut tx = pool.begin().await?;
    let pid: i32 = query_scalar("select pg_backend_pid()")
        .fetch_one(&mut *tx)
        .await?;
    assert_eq!(
        query_scalar::<_, String>("show transaction_isolation")
            .fetch_one(&mut *tx)
            .await?,
        "read committed"
    );
    query("insert into probe values (0)")
        .execute(&mut *tx)
        .await?;
    insert(&mut tx).await?;
    assert_eq!(count(&mut tx).await?, 2);
    let mut snapshot = observer.begin().await?;
    assert_eq!(count(&mut snapshot).await?, 0);
    assert!(
        !query_scalar::<_, bool>("select pg_try_advisory_xact_lock(725134, 7)")
            .fetch_one(&mut *snapshot)
            .await?
    );
    tx.commit().await?;
    check_released(&pool, &mut snapshot).await?;
    snapshot.commit().await?;

    let mut tx = pool.begin().await?;
    insert(&mut tx).await?;
    let error = query("select 1/0").execute(&mut *tx).await.unwrap_err();
    assert_eq!(
        error.as_database_error().unwrap().code().as_deref(),
        Some("22012")
    );
    drop(tx);
    check_released(&pool, &mut observer).await?;

    let mut tx = pool.begin().await?;
    insert(&mut tx).await?;
    let blocked = tokio::spawn(async move {
        query("select pg_sleep(30)").execute(&mut *tx).await?;
        tx.commit().await
    });
    // Cancel only after the writer has reached the server.
    while !query_scalar::<_, bool>(
        "select exists(select from pg_stat_activity where pid=$1 and wait_event='PgSleep')",
    )
    .bind(pid)
    .fetch_one(&mut *observer)
    .await?
    {
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    assert!(
        query_scalar::<_, bool>("select pg_cancel_backend($1)")
            .bind(pid)
            .fetch_one(&mut *observer)
            .await?
    );
    let error = blocked.await.unwrap().unwrap_err();
    assert_eq!(
        error.as_database_error().unwrap().code().as_deref(),
        Some("57014")
    );
    check_released(&pool, &mut observer).await?;

    let mut tx = pool.begin().await?;
    insert(&mut tx).await?;
    let task = tokio::spawn(async move {
        std::future::pending::<()>().await;
        tx.commit().await
    });
    task.abort();
    assert!(task.await.unwrap_err().is_cancelled());
    check_released(&pool, &mut observer).await?;
    assert_eq!(
        query_scalar::<_, i32>("select pg_backend_pid()")
            .fetch_one(&pool)
            .await?,
        pid
    );
    assert_eq!(pool.size(), 2);
    drop(observer);
    pool.close().await;
    assert_eq!(pool.size(), 0);
    Ok(())
}
