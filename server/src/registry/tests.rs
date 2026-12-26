use super::*;
use serde_json::{Value, json};

async fn run(pool: &PgPool, case: &Value) -> Result<Value, RegistryError> {
    let input = &case["input"];
    let method = case["method"].as_str().unwrap();
    if method == "canonicalizeUserMedia" {
        let mappings = serde_json::from_value(input["mappings"].clone()).unwrap();
        return Ok(json!(
            canonicalize_user_media(pool, mappings, input["userId"].as_str()).await?
        ));
    }
    if matches!(method, "resolveOrCreate" | "resolveOrMergeVerified") {
        let registration = serde_json::from_value(input.clone()).unwrap();
        return Ok(json!(if method == "resolveOrCreate" {
            resolve_or_create(pool, &registration).await?
        } else {
            resolve_or_merge_verified(pool, &registration).await?
        }));
    }
    if method == "resolve" {
        return Ok(json!(resolve(pool, input.as_str().unwrap()).await?));
    }
    let keys: Vec<_> = input
        .as_array()
        .unwrap()
        .iter()
        .map(|key| key.as_str().unwrap())
        .collect();
    Ok(match method {
        "resolveRoutes" => json!(
            resolve_routes(pool, &keys)
                .await?
                .into_iter()
                .collect::<Vec<_>>()
        ),
        "resolveRefs" => json!(
            resolve_refs(pool, &keys)
                .await?
                .into_iter()
                .collect::<Vec<_>>()
        ),
        _ => panic!("unknown method {method}"),
    })
}

async fn registry_calls(pool: &PgPool) -> sqlx::Result<i64> {
    sqlx::query_scalar(
        "select coalesce(sum(calls), 0)::bigint from pg_stat_statements
         where dbid = (select oid from pg_database where datname = current_database())
           and (query ilike '%media_works%' or query ilike '%media_work_aliases%')
           and query not ilike '%pg_stat_statements%'",
    )
    .fetch_one(pool)
    .await
}

#[tokio::test]
#[ignore = "run.sh --rust-registry supplies NestJS results and an isolated read-only database"]
async fn reads() -> sqlx::Result<()> {
    let trace: Vec<Value> = serde_json::from_slice(&std::fs::read("/output/routes.json")?).unwrap();
    assert!(!trace.is_empty());
    let pool = crate::database::connect("postgresql://pilot:pilot@127.0.0.1:5432/replay")
        .await
        .unwrap();
    let mut expected_calls = registry_calls(&pool).await?;
    for case in trace {
        let actual = match run(&pool, &case).await {
            Ok(result) => result,
            Err(RegistryError::Database(e)) => return Err(e),
            Err(error) => {
                json!({"status": if matches!(error,RegistryError::Cycle) {409} else {404}, "message": error.to_string()})
            }
        };
        assert_eq!(actual, case["result"], "{case}");
        // Error cases put the bad key last, so they also visit every batch.
        let count = case["input"].as_array().map_or(1, |keys| {
            keys.iter()
                .map(|v| v.as_str().unwrap())
                .collect::<HashSet<_>>()
                .len()
        });
        expected_calls += count.div_ceil(100) as i64;
        assert_eq!(registry_calls(&pool).await?, expected_calls, "{case}");
    }
    Ok(())
}

#[tokio::test]
#[ignore = "run.sh --rust-registry supplies an isolated writable database"]
async fn call() -> sqlx::Result<()> {
    let case: Value = serde_json::from_str(&std::env::var("REGISTRY_CASE").unwrap()).unwrap();
    let db = if case["merge"] == true {
        "merge_replay"
    } else {
        "replay"
    };
    let pool = crate::database::connect(&format!("postgresql://pilot:pilot@127.0.0.1:5432/{db}"))
        .await
        .unwrap();
    let result = match run(&pool, &case).await {
        Ok(work) => json!(work),
        Err(RegistryError::Database(sqlx::Error::Database(e)))
            if e.message() == "fixture failure" =>
        {
            json!({"status":500,"message":e.message()})
        }
        Err(RegistryError::Database(e)) => return Err(e),
        Err(error) => {
            json!({"status": if matches!(error,RegistryError::Unavailable) {404} else {409}, "message": error.to_string()})
        }
    };
    pool.close().await;
    println!("result={result}");
    Ok(())
}
