use super::*;
use futures_util::{StreamExt, TryStreamExt, future::try_join_all, stream};
use indexmap::{IndexMap, IndexSet};
use std::{
    collections::HashMap,
    sync::{Mutex, Weak},
};
use tokio::{sync::OnceCell, time::Instant};

#[derive(Clone, Default)]
struct Resolution {
    card: Option<Value>,
    degraded: bool,
    stale: bool,
    unavailable: bool,
}
#[derive(Default)]
struct Entries {
    ready: IndexMap<String, (Instant, Resolution)>,
    pending: HashMap<String, Weak<OnceCell<Resolution>>>,
}
#[derive(Default)]
pub(super) struct Cache(Mutex<Entries>);

const FRESH: u64 = 5 * 60;
const STALE: u64 = 30 * 60;

async fn cached(
    cache: &Cache,
    key: &str,
    load: impl Future<Output = Result<Option<(Value, bool, bool)>, Problem>>,
) -> Result<Resolution, Problem> {
    let now = Instant::now();
    let (slot, previous) = {
        let mut entries = cache.0.lock().unwrap();
        if let Some((time, r)) = entries.ready.get(key)
            && now.duration_since(*time).as_secs() < FRESH
        {
            return Ok(r.clone());
        }
        // Cancelled requests leave only weak references. No database or
        // provider work outlives the last waiter.
        entries.pending.retain(|_, w| w.strong_count() > 0);
        let slot = entries
            .pending
            .get(key)
            .and_then(Weak::upgrade)
            .unwrap_or_else(|| {
                let slot = Arc::new(OnceCell::new());
                entries.pending.insert(key.into(), Arc::downgrade(&slot));
                slot
            });
        (slot, entries.ready.get(key).cloned())
    };
    slot.get_or_try_init(|| async move {
        let unavailable = match load.await {
            Ok(Some((card, degraded, stale))) => {
                let r = Resolution {
                    card: Some(card),
                    degraded,
                    stale,
                    unavailable: false,
                };
                let mut entries = cache.0.lock().unwrap();
                entries.ready.shift_remove(key);
                entries.ready.insert(key.into(), (now, r.clone()));
                if entries.ready.len() > 500 {
                    entries.ready.shift_remove_index(0);
                }
                return Ok(r);
            }
            Ok(None) => false,
            Err(Problem::Unavailable(_)) => true,
            Err(e) => return Err(e),
        };
        if let Some((time, r)) = previous
            && now.duration_since(time).as_secs() < FRESH + STALE
        {
            return Ok(Resolution {
                card: r.card,
                degraded: true,
                stale: true,
                unavailable,
            });
        }
        Ok(Resolution {
            unavailable,
            ..Default::default()
        })
    })
    .await
    .cloned()
}

impl App {
    async fn published(&self, aliases: &[Vec<String>]) -> Result<Vec<Option<Value>>, Problem> {
        let keys: Vec<_> = aliases
            .iter()
            .flatten()
            .map(String::as_str)
            .collect::<IndexSet<_>>()
            .into_iter()
            .collect();
        let mut snapshot = catalog::Snapshot::open(&self.pool).await?;
        let rows = snapshot.item_matches(&keys).await?;
        let routes = snapshot.register(rows.iter().map(|(_, i)| i)).await?;
        let mut cards = HashMap::new();
        for (key, item) in &rows {
            let route = routes
                .get(item.media_ref.as_str())
                .ok_or(Problem::Missing)?;
            cards.insert(*key, catalog::http::card(item, route));
        }
        Ok(aliases
            .iter()
            .map(|keys| keys.iter().find_map(|key| cards.get(key.as_str()).cloned()))
            .collect())
    }

    async fn resolutions(
        &self,
        refs: &[String],
        allow_missing_works: bool,
    ) -> Result<Vec<Resolution>, Problem> {
        let identities =
            try_join_all(refs.iter().map(|s| registry::resolve(&self.pool, s))).await?;
        // A missing work key has no external ID to look up. Keep its slot in the batch.
        let aliases: Vec<_> = identities
            .into_iter()
            .zip(refs)
            .map(|(identity, key)| match identity {
                Some(work) => work.aliases,
                None if allow_missing_works
                    && key
                        .get(..5)
                        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("work_")) =>
                {
                    vec![]
                }
                None => vec![key.clone()],
            })
            .collect();
        let published = self.published(&aliases).await?;
        stream::iter(published.into_iter().zip(aliases).enumerate().map(
            |(i, (card, keys))| async move {
                if card.is_some() || (allow_missing_works && keys.is_empty()) {
                    Ok(Resolution {
                        card,
                        ..Default::default()
                    })
                } else {
                    cached(
                        &self.summaries,
                        &refs[i],
                        self.details(&refs[i], DetailView::Summary),
                    )
                    .await
                }
            },
        ))
        .buffered(3)
        .try_collect()
        .await
    }

    pub(super) async fn require_cards(&self, refs: &[String]) -> Result<(), Problem> {
        check_cards(&self.resolutions(refs, false).await?)
    }

    pub(super) async fn cards(&self, refs: &[String]) -> Result<Vec<Option<Value>>, Problem> {
        if refs.is_empty() {
            return Ok(vec![]);
        }
        let results = self.resolutions(refs, true).await?;
        if results.iter().all(|r| r.card.is_none()) && results.iter().any(|r| r.unavailable) {
            return Err(Problem::Unavailable(
                "Media catalog is temporarily unavailable",
            ));
        }
        Ok(results.into_iter().map(|r| r.card).collect())
    }

    pub(super) async fn resolve(&self, refs: &[String]) -> Result<Value, Problem> {
        let results = self.resolutions(refs, true).await?;
        let mut items = IndexMap::new();
        let mut matches = vec![];
        let mut degraded = false;
        let mut stale = false;
        let mut unavailable = false;
        for (i, r) in results.into_iter().enumerate() {
            degraded |= r.degraded;
            stale |= r.stale;
            unavailable |= r.unavailable;
            if let Some(card) = r.card {
                items.insert(card["mediaRef"].as_str().unwrap().to_owned(), card.clone());
                matches.push(json!({"requestIndex":i,"item":card}));
            }
        }
        if items.is_empty() && unavailable {
            return Err(Problem::Unavailable(
                "Media catalog is temporarily unavailable",
            ));
        }
        let partial = matches.len() != refs.len();
        Ok(json!({
            "items": items.into_values().collect::<Vec<_>>(), "matches": matches,
            "partial": partial, "degraded": partial || degraded || stale, "stale": stale
        }))
    }
}

// Writes require every card. A definite miss takes precedence over a temporary outage.
fn check_cards(results: &[Resolution]) -> Result<(), Problem> {
    if results.iter().any(|r| r.card.is_none() && !r.unavailable) {
        return Err(Problem::Missing);
    }
    if results.iter().any(|r| r.card.is_none()) {
        return Err(PROVIDERS);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::time::{Duration, advance};

    #[test]
    fn batch_with_card_and_outage_is_retryable() {
        let found = Resolution {
            card: Some(json!({})),
            ..Default::default()
        };
        let outage = Resolution {
            unavailable: true,
            ..Default::default()
        };
        assert!(matches!(
            check_cards(&[found, outage]),
            Err(Problem::Unavailable(_))
        ));
    }

    #[test]
    fn batch_with_outage_and_definite_miss_is_not_found() {
        let outage = Resolution {
            unavailable: true,
            ..Default::default()
        };
        assert!(matches!(
            check_cards(&[outage, Resolution::default()]),
            Err(Problem::Missing)
        ));
    }

    #[tokio::test(start_paused = true)]
    async fn stale_after_miss_or_failure_never_extends_expiration() {
        let slot = Cache::default();
        let card = json!({"slug":"north"});
        let stored = cached(&slot, "key", async {
            Ok(Some((card.clone(), false, false)))
        })
        .await
        .ok()
        .unwrap();
        advance(Duration::from_secs(299)).await;
        let hit = cached(&slot, "key", async { panic!("fresh card reloaded") })
            .await
            .ok()
            .unwrap();
        assert_eq!(hit.card, stored.card);
        advance(Duration::from_secs(1)).await;
        let miss = cached(&slot, "key", async { Ok(None) }).await.ok().unwrap();
        assert!(miss.stale && miss.degraded && !miss.unavailable);
        advance(Duration::from_secs(1799)).await;
        let fallback = cached(&slot, "key", async { Err(PROVIDERS) })
            .await
            .ok()
            .unwrap();
        assert!(fallback.stale && fallback.unavailable);
        assert_eq!(fallback.card, Some(card));
        advance(Duration::from_secs(1)).await;
        let expired = cached(&slot, "key", async { Err(PROVIDERS) })
            .await
            .ok()
            .unwrap();
        assert!(expired.card.is_none() && expired.unavailable && !expired.stale);
    }

    #[tokio::test]
    async fn concurrent_outage_is_shared_and_next_call_retries() {
        let cache = Cache::default();
        let fail = async {
            tokio::task::yield_now().await;
            Err(PROVIDERS)
        };
        let (a, b) = tokio::join!(biased;
            cached(&cache,"key",fail),
            cached(&cache,"key",async {panic!("duplicate load")})
        );
        assert!(a.ok().unwrap().unavailable && b.ok().unwrap().unavailable);
        let recovered = cached(&cache, "key", async { Ok(Some((json!({}), false, false))) })
            .await
            .ok()
            .unwrap();
        assert!(recovered.card.is_some());
    }
    #[tokio::test]
    async fn misses_do_not_evict_a_good_card() {
        let cache = Cache::default();
        assert!(
            cached(&cache, "key", async { Ok(Some((json!({}), false, false))) })
                .await
                .is_ok()
        );
        for i in 0..500 {
            assert!(
                cached(&cache, &i.to_string(), async { Ok(None) })
                    .await
                    .is_ok()
            );
        }
        assert!(
            cached(&cache, "key", async { panic!("fresh card evicted") })
                .await
                .is_ok()
        );
    }
}
