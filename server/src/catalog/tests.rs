use super::*;
use serde_json::{Value, json};

async fn read(pool: &PgPool, input: &Value) -> Result<Value, CatalogError> {
    let scope = if input["scope"] == "home" {
        Scope::Home {
            kids: input["kids"] == true,
        }
    } else {
        Scope::Catalog(input["type"].as_str())
    };
    let page = input["offset"].as_i64().zip(input["limit"].as_i64());
    let mut snapshot = Snapshot::open(pool).await?;
    let rows = snapshot.collections(scope, page).await?;
    let count = snapshot.count_collections(scope).await?;
    let total = snapshot.count_items().await?;
    let refs: Vec<_> = input["refs"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap())
        .collect();
    let matches = snapshot.item_matches(&refs).await?;
    let routes = if input["kids"] == true {
        snapshot.register(rows.iter().map(|r| &r.item)).await?
    } else {
        snapshot
            .register_collections(&rows, page.map(|_| count))
            .await?
    };
    let links = registry::resolve_routes(pool, &refs).await?;
    Ok(json!({
        "rows":rows, "count":count, "total":total, "matches":matches,
        "routes":routes.into_iter().collect::<Vec<_>>(),
        "links":links.into_iter().collect::<Vec<_>>()
    }))
}

#[tokio::test]
#[ignore = "run.sh --rust-catalog supplies a disposable clone"]
async fn compare() {
    let pool = crate::database::connect("postgresql://pilot:pilot@127.0.0.1:5432/catalog_rust")
        .await
        .unwrap();
    let input: Value = serde_json::from_str(&std::env::var("INPUT").unwrap()).unwrap();
    let result = match read(&pool, &input).await {
        Ok(v) => v,
        Err(e) => {
            let status = match e {
                CatalogError::Unpublished => 503,
                CatalogError::InvalidIdentity(_) => 500,
                CatalogError::Registry(
                    RegistryError::Unavailable | RegistryError::MissingTarget,
                ) => 404,
                CatalogError::Database(_) | CatalogError::Registry(RegistryError::Database(_)) => {
                    panic!("{e}")
                }
                CatalogError::Registry(_) => 409,
            };
            json!({"status":status,"message":e.to_string()})
        }
    };
    pool.close().await;
    std::fs::write("/fixture/result.json", result.to_string()).unwrap();
}
