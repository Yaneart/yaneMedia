use super::*;
use sqlx::Connection;

pub(super) async fn changes(db: &mut PgConnection, items: &[Item]) -> Result<Value> {
    let rows = sqlx::query_as::<_, (String, bool)>(
        "select media_ref, active from media_catalog_items i
         join catalog_revisions r on i.revision_id=r.id where r.status='published'",
    )
    .fetch_all(db)
    .await?;
    let mut states = rows
        .into_iter()
        .collect::<std::collections::BTreeMap<_, _>>();
    let (mut update, mut add): (Vec<_>, Vec<_>) = items
        .iter()
        .map(|i| &i.key)
        .partition(|key| states.remove(*key).is_some());
    add.sort();
    update.sort();
    let deactivate: Vec<_> = states
        .into_iter()
        .filter_map(|(key, active)| active.then_some(key))
        .collect();
    Ok(json!({"add":add,"update":update,"deactivate":deactivate}))
}

pub(super) async fn publish(
    db: &mut PgConnection,
    id: &str,
    cards: &[Value],
    groups: &[Value],
) -> Result<()> {
    let mut tx = db.begin().await?;
    sqlx::query("lock table catalog_revisions in share row exclusive mode")
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "select id from catalog_revisions where id=$1::text::uuid and status='staging' for update",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    // Replace even partially written Nest staging rows, never mutate previous editions.
    for sql in [
        "delete from media_collections where revision_id=$1::text::uuid",
        "delete from media_catalog_items where revision_id=$1::text::uuid",
    ] {
        sqlx::query(sql).bind(id).execute(&mut *tx).await?;
    }
    let cards = serde_json::to_string(cards)?;
    sqlx::query(include_str!("items.sql"))
        .bind(id)
        .bind(&cards)
        .execute(&mut *tx)
        .await?;
    // Old aliases are still public links. Neither reader can resolve two
    // different IDs for the same provider on a single editorial item.
    let aliases = sqlx::query_as::<_, (String, String)>(include_str!("aliases.sql"))
        .bind(id)
        .bind(&cards)
        .fetch_all(&mut *tx)
        .await?;
    let mut seen = std::collections::HashSet::new();
    for (key, alias) in &aliases {
        let (provider, _) = catalog::external_id(alias).ok_or("Invalid catalog alias")?;
        if !seen.insert((key, provider)) {
            return Err(format!("Conflicting {provider} aliases for {key}").into());
        }
    }
    sqlx::query(include_str!("collections.sql"))
        .bind(id)
        .bind(serde_json::to_string(groups)?)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "update catalog_revisions set status='retired', updated_at=clock_timestamp()
         where status='published'",
    )
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "update catalog_revisions set status='published', published_at=clock_timestamp(),
         updated_at=clock_timestamp() where id=$1::text::uuid and status='staging' returning id",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}
