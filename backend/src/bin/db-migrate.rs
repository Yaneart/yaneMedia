use serde::Deserialize;
use sha2::{Digest, Sha256};
use sqlx::{AssertSqlSafe, Connection, PgConnection};
use std::{env, fs, path::Path, process::ExitCode};

#[derive(Deserialize)]
struct Journal {
    dialect: String,
    version: String,
    entries: Vec<Entry>,
}

#[derive(Deserialize)]
struct Entry {
    idx: usize,
    version: String,
    tag: String,
    when: i64,
}

struct Migration {
    entry: Entry,
    sql: String,
    hash: String,
}

fn load(dir: &Path) -> Result<Vec<Migration>, Box<dyn std::error::Error>> {
    let journal: Journal = serde_json::from_slice(&fs::read(dir.join("meta/_journal.json"))?)?;
    let entries = journal.entries;
    let mut files = 0;
    for file in fs::read_dir(dir)? {
        if file?.path().extension().is_some_and(|ext| ext == "sql") {
            files += 1;
        }
    }
    if journal.dialect != "postgresql"
        || journal.version != "7"
        || entries.is_empty()
        || files != entries.len()
    {
        return Err("invalid Drizzle journal or SQL file count".into());
    }

    let mut migrations = Vec::new();
    let mut previous = 0;
    for (idx, entry) in entries.into_iter().enumerate() {
        if entry.idx != idx
            || entry.version != "7"
            || entry.when <= previous
            || !entry.tag.starts_with(&format!("{idx:04}_"))
            || entry.tag.contains(['/', '\\'])
        {
            return Err(format!("invalid Drizzle entry {idx}").into());
        }
        previous = entry.when;
        let sql = fs::read_to_string(dir.join(format!("{}.sql", entry.tag)))?;
        if sql.trim().is_empty() {
            return Err(format!("empty SQL at {idx}").into());
        }
        let hash = Sha256::digest(sql.as_bytes())
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        migrations.push(Migration { entry, sql, hash });
    }
    Ok(migrations)
}

async fn migrate() -> Result<usize, Box<dyn std::error::Error>> {
    let [dir] = env::args_os()
        .skip(1)
        .collect::<Vec<_>>()
        .try_into()
        .map_err(|_| "usage: db-migrate <migrations-directory>")?;
    let migrations = load(Path::new(&dir))?;
    let url = env::var("DATABASE_URL").map_err(|_| "DATABASE_URL required")?;
    if !url.starts_with("postgresql://") && !url.starts_with("postgres://") {
        return Err("invalid DATABASE_URL".into());
    }
    let mut conn = PgConnection::connect(&url)
        .await
        .map_err(|_| "PostgreSQL connection failed")?;
    let mut tx = conn.begin().await?;
    // A waiter must see the previous runner's commit after acquiring the lock.
    sqlx::raw_sql(
        "SET TRANSACTION ISOLATION LEVEL READ COMMITTED;
        SET LOCAL lock_timeout = '30s';
        SET LOCAL search_path = public;
        SELECT pg_advisory_xact_lock(725134, 10);
        CREATE SCHEMA IF NOT EXISTS drizzle;
        CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations (
            id serial PRIMARY KEY, hash text NOT NULL, created_at bigint
        )",
    )
    .execute(&mut *tx)
    .await?;
    let applied = sqlx::query_as::<_, (i64, String)>(
        "SELECT created_at, hash FROM drizzle.__drizzle_migrations ORDER BY id",
    )
    .fetch_all(&mut *tx)
    .await?;
    for (idx, (when, hash)) in applied.iter().enumerate() {
        if !migrations
            .get(idx)
            .is_some_and(|m| m.entry.when == *when && m.hash == *hash)
        {
            return Err(format!("Drizzle history mismatch at {idx}").into());
        }
    }

    for m in &migrations[applied.len()..] {
        eprintln!("Applying {}", m.entry.tag);
        // Only trusted release SQL, read and hashed together before connecting.
        for stmt in m.sql.split("--> statement-breakpoint") {
            if !stmt.trim().is_empty() {
                sqlx::raw_sql(AssertSqlSafe(stmt.to_owned()))
                    .execute(&mut *tx)
                    .await?;
            }
        }
        sqlx::query("INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, $2)")
            .bind(&m.hash)
            .bind(m.entry.when)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(migrations.len() - applied.len())
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    match migrate().await {
        Ok(count) => {
            println!("Applied {count} migrations");
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("db-migrate: {error}");
            ExitCode::FAILURE
        }
    }
}
