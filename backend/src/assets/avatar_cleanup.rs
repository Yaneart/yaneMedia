use super::avatar_id;
use std::{
    collections::HashSet,
    env, fs,
    path::PathBuf,
    time::{Duration, SystemTime},
};

pub async fn cleanup_avatars() -> Result<(), Box<dyn std::error::Error>> {
    let args = env::args().skip(1).collect::<Vec<_>>();
    let apply = match args.as_slice() {
        [] => false,
        [flag] if flag == "--apply" => true,
        _ => return Err("usage: avatar-cleanup [--apply]".into()),
    };
    let hours = env::var("PROFILE_ASSET_CLEANUP_GRACE_HOURS")
        .unwrap_or_else(|_| "24".into())
        .parse::<u64>()?;
    if !(1..=8760).contains(&hours) {
        return Err("invalid grace period".into());
    }
    let cutoff = SystemTime::now() - Duration::from_secs(hours * 3600);
    let root = PathBuf::from(env::var("PROFILE_ASSETS_ROOT")?);
    let files = fs::read_dir(&root)?;
    let pool = crate::database::connect(&env::var("DATABASE_URL")?).await?;
    let records = sqlx::query_as::<_, (String, bool)>(
        "SELECT object_key,created_at<=now()-$1*interval '1 hour'
        AND NOT EXISTS(SELECT FROM users WHERE avatar_asset_id=a.id) FROM profile_assets a",
    )
    .bind(hours as i32)
    .fetch_all(&pool)
    .await?;
    let mut known = HashSet::new();
    let mut candidates = Vec::new();
    for (key, orphan) in records {
        if orphan && avatar_id(&key).is_some() {
            candidates.push((key.clone(), "database"));
        }
        known.insert(key);
    }
    for file in files {
        let file = file?;
        let Ok(key) = file.file_name().into_string() else {
            continue;
        };
        if avatar_id(&key).is_some()
            && !known.contains(&key)
            && file.file_type()?.is_file()
            && file.metadata()?.modified()? <= cutoff
        {
            candidates.push((key, "filesystem"));
        }
    }
    candidates.sort();
    let mut deleted = 0;
    let mut skipped = 0;
    if apply {
        for (key, origin) in &candidates {
            let remove = if *origin == "database" {
                sqlx::query(
                    "DELETE FROM profile_assets a WHERE object_key=$1 AND NOT EXISTS
                    (SELECT FROM users WHERE avatar_asset_id=a.id)",
                )
                .bind(key)
                .execute(&pool)
                .await?
                .rows_affected()
                    == 1
            } else {
                sqlx::query_scalar(
                    "SELECT NOT EXISTS(SELECT FROM profile_assets WHERE object_key=$1)",
                )
                .bind(key)
                .fetch_one(&pool)
                .await?
            };
            if !remove {
                skipped += 1;
                continue;
            }
            match fs::remove_file(root.join(key)) {
                Ok(()) => deleted += 1,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
                Err(e) => return Err(e.into()),
            }
        }
    }
    let candidates = candidates
        .into_iter()
        .map(|(object_key, origin)| serde_json::json!({"objectKey":object_key,"origin":origin}))
        .collect::<Vec<_>>();
    println!(
        "{}",
        serde_json::json!({"dryRun":!apply,"candidates":candidates,"deleted":deleted,"skipped":skipped})
    );
    Ok(())
}
