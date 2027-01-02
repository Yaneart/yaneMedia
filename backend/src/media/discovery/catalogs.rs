use super::*;
use std::collections::HashMap;

#[derive(Clone)]
pub(super) struct Batch {
    pub rows: Arc<[Release]>,
    pub degraded: bool,
    pub stale: bool,
}
type Key = (bool, String, String);
#[derive(Default)]
struct Cache {
    entries: IndexMap<Key, (Instant, Batch)>,
    cooldown: HashMap<Url, Instant>,
}
pub(super) struct Catalogs {
    client: reqwest::Client,
    providers: Vec<(bool, Vec<Url>)>,
    cache: Mutex<Cache>,
}
impl Catalogs {
    pub fn load() -> Result<Self, &'static str> {
        let read = |key| std::env::var(key).unwrap_or_default().trim().to_owned();
        let fallback = read("JACRED_FALLBACK_URLS");
        let invalid = "invalid torrent catalog origin";
        if fallback.split(',').count() > 2 {
            return Err(invalid);
        }
        let mut providers = vec![];
        for (jac, base) in [(true, "JACRED_BASE_URL"), (false, "KNABEN_BASE_URL")] {
            let mut urls = vec![];
            let primary = read(base);
            for raw in std::iter::once(primary.as_str())
                .filter(|s| !s.is_empty())
                .chain(fallback.split(',').filter(|_| jac && !fallback.is_empty()))
            {
                let mut url = Url::parse(raw.trim()).map_err(|_| invalid)?;
                if !matches!(url.scheme(), "http" | "https")
                    || url.origin().ascii_serialization() != raw.trim()
                    || !url.username().is_empty()
                    || url.password().is_some()
                {
                    return Err(invalid);
                }
                url.set_path(if jac {
                    "/api/v1.0/torrents"
                } else {
                    "/v2/search"
                });
                if !urls.contains(&url) {
                    urls.push(url)
                }
            }
            if !urls.is_empty() {
                providers.push((jac, urls))
            }
        }
        let _ = tokio_rustls::rustls::crypto::aws_lc_rs::default_provider().install_default();
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(4))
            .build()
            .map_err(|_| "torrent HTTP client")?;
        Ok(Self {
            client,
            providers,
            cache: Mutex::default(),
        })
    }
    async fn fetch(&self, mut url: Url, jac: bool, title: &str) -> Option<Arc<[Release]>> {
        if jac {
            url.query_pairs_mut()
                .extend_pairs([("search", title), ("sort", "sid")]);
        } else {
            url.query_pairs_mut().extend_pairs([
                ("q", title),
                ("o", "seeders"),
                ("s", "300"),
                ("f", "0"),
            ]);
        }
        const MAX: usize = 2 * 1024 * 1024;
        let mut r = self
            .client
            .get(url)
            .header(ACCEPT, "application/json")
            .send()
            .await
            .ok()?;
        if !r.status().is_success()
            || r.content_length().is_some_and(|n| n > MAX as u64)
            || !r
                .headers()
                .get(CONTENT_TYPE)?
                .to_str()
                .ok()?
                .split(';')
                .next()?
                .trim()
                .eq_ignore_ascii_case("application/json")
        {
            return None;
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = r.chunk().await.ok()? {
            if bytes.len() + chunk.len() > MAX {
                return None;
            }
            bytes.extend_from_slice(&chunk)
        }
        let data: Value = serde_json::from_slice(&bytes).ok()?;
        if jac && data.as_object().is_some_and(|m| m.is_empty()) {
            return Some(Arc::from([]));
        }
        let rows = if jac { &data } else { &data["hits"] };
        Some(
            rows.as_array()?
                .iter()
                .filter_map(|v| release::parse(v, jac))
                .take(2000)
                .collect(),
        )
    }
    pub async fn search(&self, title: &str, kind: &str) -> Option<Batch> {
        let title = normalize(title.trim());
        let mut stale = None;
        let mut degraded = false;
        if self.providers.is_empty() {
            return Some(Batch {
                rows: Arc::from([]),
                degraded,
                stale: false,
            });
        }
        self.cache
            .lock()
            .unwrap()
            .entries
            .retain(|_, (at, _)| at.elapsed() < TTL);
        for (jac, urls) in &self.providers {
            let key = (*jac, title.clone(), kind.to_owned());
            let cached = self.cache.lock().unwrap().entries.get(&key).cloned();
            if let Some((at, mut hit)) = cached.clone()
                && at.elapsed() < Duration::from_secs(60)
            {
                hit.degraded |= degraded;
                return Some(hit);
            }
            let mut mirror = false;
            for url in urls {
                let skip = self
                    .cache
                    .lock()
                    .unwrap()
                    .cooldown
                    .get(url)
                    .is_some_and(|until| *until > Instant::now());
                if !skip {
                    if let Some(rows) = self.fetch(url.clone(), *jac, &title).await {
                        let mut b = Batch {
                            rows,
                            degraded: mirror,
                            stale: false,
                        };
                        let mut c = self.cache.lock().unwrap();
                        c.cooldown.remove(url);
                        c.entries.shift_remove(&key);
                        c.entries.insert(key, (Instant::now(), b.clone()));
                        if c.entries.len() > 100 {
                            c.entries.shift_remove_index(0);
                        }
                        b.degraded |= degraded;
                        return Some(b);
                    }
                    self.cache
                        .lock()
                        .unwrap()
                        .cooldown
                        .insert(url.clone(), Instant::now() + Duration::from_secs(60));
                }
                mirror = true;
                degraded = true;
            }
            if stale.is_none()
                && let Some((at, mut b)) = cached
                && at.elapsed() < TTL
                && !b.rows.is_empty()
            {
                b.degraded = true;
                b.stale = true;
                stale = Some((at, b));
            }
        }
        stale.filter(|(at, _)| at.elapsed() < TTL).map(|(_, b)| b)
    }
}

pub async fn probe() -> Result<(), &'static str> {
    let usage = "--query TITLE [--kind movie|tv|anime] [--rounds 1|2|3]";
    let mut args = std::env::args().skip(1);
    let (mut title, mut kind, mut rounds) = (String::new(), "movie".to_string(), 2u8);
    while let Some(k) = args.next() {
        let v = args.next().ok_or(usage)?;
        match k.as_str() {
            "--query" => title = v,
            "--kind" => kind = v,
            "--rounds" => rounds = v.parse().map_err(|_| usage)?,
            _ => return Err(usage),
        }
    }
    if !(1..=3).contains(&rounds)
        || !matches!(kind.as_str(), "movie" | "tv" | "anime")
        || title.trim().encode_utf16().count() < 2
        || title.encode_utf16().count() > 160
        || title.chars().any(|c| c.is_ascii_control())
    {
        return Err(usage);
    }
    let c = Catalogs::load()?;
    let mut failed = false;
    for round in 1..=rounds {
        let t = Instant::now();
        let result = c.search(&title, &kind).await;
        let ms = t.elapsed().as_millis();
        let report = if let Some(b) = result {
            let mut sources = std::collections::BTreeMap::new();
            let mut catalogs = std::collections::BTreeMap::new();
            for row in b.rows.iter() {
                *sources.entry(&row.tracker).or_insert(0) += 1;
                *catalogs.entry(row.catalog).or_insert(0) += 1;
            }
            failed |= b.degraded;
            json!({"round":round,"ms":ms,"degraded":b.degraded,"sources":sources,"catalogs":catalogs})
        } else {
            failed = true;
            json!({"round":round,"ms":ms,"error":"discovery_unavailable"})
        };
        println!("{report}");
    }
    if failed {
        Err("discovery degraded")
    } else {
        Ok(())
    }
}

#[cfg(test)]
#[tokio::test(start_paused = true)]
async fn cached_data_expires_even_during_outage() {
    let mut c = Catalogs::load().unwrap();
    let url = Url::parse("https://example.invalid/").unwrap();
    c.providers = vec![(true, vec![url.clone()])];
    let batch = Batch {
        rows: Arc::from([release::parse(&super::tests::row(), true).unwrap()]),
        degraded: false,
        stale: false,
    };
    let backup = Url::parse("https://backup.invalid/").unwrap();
    c.providers.push((false, vec![backup.clone()]));
    let now = Instant::now();
    {
        let cache = c.cache.get_mut().unwrap();
        cache
            .entries
            .insert((true, "Shogun".into(), "tv".into()), (now, batch));
        cache.cooldown.insert(url, now + TTL + TTL);
        cache.cooldown.insert(backup, now + TTL + TTL);
    }
    assert!(!c.search("Shōgun", "tv").await.unwrap().degraded);
    tokio::time::advance(Duration::from_secs(60)).await;
    let b = c.search("Shogun", "tv").await.unwrap();
    assert!(b.stale && b.degraded);
    tokio::time::advance(Duration::from_secs(540)).await;
    let mut fallback = release::parse(&super::tests::row(), true).unwrap();
    fallback.catalog = "Knaben";
    c.cache.get_mut().unwrap().entries.insert(
        (false, "Shogun".into(), "tv".into()),
        (
            now + Duration::from_secs(480),
            Batch {
                rows: Arc::from([fallback]),
                degraded: false,
                stale: false,
            },
        ),
    );
    let stale = c.search("Shogun", "tv").await.unwrap();
    assert!(stale.stale && stale.rows[0].catalog == "Knaben");
    tokio::time::advance(Duration::from_secs(480)).await;
    assert!(c.search("Shogun", "tv").await.is_none());
}
