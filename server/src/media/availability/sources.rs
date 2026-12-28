use super::*;
use dto::compact;
use std::sync::Mutex;

fn text(v: &Value) -> Option<&str> {
    v.as_str().map(str::trim).filter(|s| !s.is_empty())
}
fn coordinates(v: &Value) -> Value {
    let mut out = json!({});
    for k in FIELDS {
        if v[k].is_u64() {
            out[k] = v[k].clone()
        }
    }
    out
}

fn options<'a>(
    values: impl Iterator<Item = &'a Value>,
    fallback: &Value,
    now: OffsetDateTime,
    expired: &mut bool,
) -> Vec<Value> {
    let mut sources = IndexMap::new();
    for o in values {
        let player = &o["player"];
        let access = &o["access"];
        let (Some(id), Some(provider), Some(label), Some(url)) = (
            text(&o["id"]),
            text(&o["provider"]),
            text(&player["label"]),
            text(&access["url"]).and_then(|s| Url::parse(s).ok()),
        ) else {
            continue;
        };
        if !matches!(url.scheme(), "https" | "http")
            || !url.username().is_empty()
            || url.password().is_some()
        {
            continue;
        }
        if let Some(exp) = o.get("expiresAt") {
            let Some(at) = exp
                .as_str()
                .and_then(|s| OffsetDateTime::parse(s, &Rfc3339).ok())
            else {
                continue;
            };
            if at <= now {
                *expired = true;
                continue;
            }
        }
        let browser = url.scheme() == "https"
            && access.get("method").is_none_or(|m| m == "GET")
            && text(&access["referer"]).is_none()
            && player["kind"] != "external"
            && access["headers"]
                .as_object()
                .is_none_or(|h| h.keys().all(|k| k.eq_ignore_ascii_case("user-agent")));
        let mut episode = coordinates(&o["episode"]);
        for k in FIELDS {
            if episode[k].is_null() && fallback[k].is_u64() {
                episode[k] = fallback[k].clone()
            }
        }
        let t = &o["translation"];
        let translation = text(&t["title"]).map(|title| {
            compact(json!({
                "title": title, "type": text(&t["type"]).unwrap_or("unknown"),
                "team": text(&t["team"]), "language": text(&t["language"])
            }))
        });
        let q = &o["quality"];
        let quality =
            text(&q["label"]).map(|label| compact(json!({"label":label,"height":q["height"]})));
        let target = if player["kind"] == "embed"
            && text(&player["provider"]).is_some_and(|p| p.eq_ignore_ascii_case("kodik"))
        {
            "kodik"
        } else {
            url.as_str()
        };
        let key = json!([target, episode]);
        let rank = (
            browser,
            match text(&o["availability"]) {
                Some("available") => 2,
                Some("unknown") => 1,
                _ => 0,
            },
            o["discovery"] == "direct",
        );
        if let Some((old, _)) = sources.get(&key)
            && *old >= rank
        {
            continue;
        }
        let source = compact(json!({
            "sourceRef":format!("stream:{provider}:{id}"), "provider":provider,
            "kind":player["kind"], "label":label, "translation":translation, "quality":quality,
            "episode":(episode!=json!({})).then_some(episode), "url":url.as_str(),
            "availability":o["availability"], "browserSupported":browser, "expiresAt":o["expiresAt"]
        }));
        sources.insert(key, (rank, source));
    }
    sources.into_values().map(|(_, v)| v).collect()
}

pub(super) fn map(v: &Value, selection: Episode, now: OffsetDateTime) -> Value {
    let mut expired = false;
    let top = rows(&v["options"])
        .iter()
        .filter(|o| o["episode"].is_null());
    let sources = options(top, &Value::Null, now, &mut expired);
    let mut episodes = vec![];
    for e in rows(&v["episodes"]) {
        let mut item = coordinates(e);
        if item == json!({}) {
            continue;
        }
        let opts = options(rows(&e["options"]).iter(), e, now, &mut expired);
        if !selection.matches(e) {
            continue;
        }
        if let Some(title) = text(&e["title"]) {
            item["title"] = json!(title)
        }
        item["sources"] = Value::Array(opts);
        episodes.push(item);
    }
    let meta = &v["meta"];
    let degraded = meta["stale"] == true
        || !rows(&meta["providers"]["failed"]).is_empty()
        || !rows(&meta["warnings"]).is_empty();
    json!({"sources":sources,"episodes":episodes,"checkedAt":v["checkedAt"],"degraded":degraded,"hasExpiredSources":expired})
}

type Entries = IndexMap<String, (OffsetDateTime, Value)>;
#[derive(Default)]
pub(in crate::media) struct Cache(Mutex<IndexMap<String, Entries>>);
impl Cache {
    pub(super) fn complete(&self, key: String, data: &mut Value, meta: &Value) {
        let providers = &meta["providers"];
        if meta["cached"] == false
            && let Some(at) =
                text(&data["checkedAt"]).and_then(|s| OffsetDateTime::parse(s, &Rfc3339).ok())
        {
            let mut cache = self.0.lock().unwrap();
            let mut entries = cache.shift_remove(&key).unwrap_or_default();
            for p in rows(&providers["successful"]).iter().filter_map(text) {
                if entries.get(p).is_some_and(|(old, _)| *old > at) {
                    continue;
                }
                let best = rows(&data["sources"])
                    .iter()
                    .filter(|s| {
                        s["provider"] == p
                            && s["kind"] == "embed"
                            && s["browserSupported"] == true
                            && s["expiresAt"].is_null()
                            && matches!(text(&s["availability"]), Some("available" | "unknown"))
                    })
                    .min_by_key(|s| !s["translation"].is_null());
                if let Some(s) = best {
                    entries.insert(p.into(), (at, s.clone()));
                } else {
                    entries.shift_remove(p);
                }
            }
            for f in rows(&providers["failed"]) {
                if f["retryable"] == false
                    && let Some(p) = text(&f["provider"])
                    && entries.get(p).is_some_and(|(old, _)| *old <= at)
                {
                    entries.shift_remove(p);
                }
            }
            if !entries.is_empty() {
                cache.insert(key.clone(), entries);
            }
            if cache.len() > 500 {
                cache.shift_remove_index(0);
            }
        }
        if let Some(mut restored) = self.restore(&key, &providers["failed"]) {
            for s in restored["sources"].as_array_mut().unwrap().drain(..) {
                let sources = data["sources"].as_array_mut().unwrap();
                if !sources
                    .iter()
                    .any(|present| present["provider"] == s["provider"])
                {
                    sources.push(s)
                }
            }
        }
    }
    pub(super) fn restore(&self, key: &str, failed: &Value) -> Option<Value> {
        let cache = self.0.lock().unwrap();
        let entries = cache.get(key)?;
        let now = OffsetDateTime::now_utc();
        let sources: Vec<_> = rows(failed)
            .iter()
            .filter(|f| f["retryable"] == true)
            .filter_map(|f| {
                let (at, s) = entries.get(text(&f["provider"])?)?;
                if now - *at >= time::Duration::DAY {
                    return None;
                }
                let mut source = s.clone();
                source["availability"] = json!("unknown");
                Some(source)
            })
            .collect();
        (!sources.is_empty()).then(|| {
            json!({
                "sources":sources,"episodes":[],"checkedAt":now.format(&Rfc3339).unwrap(),
                "degraded":true,"hasExpiredSources":false
            })
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn deduplicate_by_player_and_drop_expired_and_unsafe_sources() {
        let item = |id: &str, url: &str| json!({"id":id,"provider":"p","player":{"label":"Player","kind":"embed","provider":"Kodik"},"access":{"url":url},"availability":"available"});
        let mut blocked = item("blocked", "https://a.test");
        blocked["access"]["headers"] = json!({"Cookie":"secret"});
        let mut expired = item("expired", "https://a.test/old");
        expired["expiresAt"] = json!("2025-12-01T00:00:00Z");
        let input = json!({"options":[blocked,item("ok","https://b.test"),item("other","https://c.test"),expired,item("bad","https://user:secret@example.org/")]});
        let now = OffsetDateTime::parse("2025-12-01T00:00:00Z", &Rfc3339).unwrap();
        let data = map(&input, Episode::default(), now);
        assert_eq!(rows(&data["sources"]).len(), 1);
        assert_eq!(data["sources"][0]["sourceRef"], "stream:p:ok");
        assert_eq!(data["hasExpiredSources"], true);
        assert!(!data.to_string().contains("secret"));
    }
    #[test]
    fn fallback_is_bounded_by_provider_title_and_age() {
        let cache = Cache::default();
        let now = OffsetDateTime::now_utc();
        let failure = json!([{"provider":"p","retryable":true}]);
        let meta = json!({"cached":false,"providers":{"successful":["p"]}});
        let valid = json!({"provider":"p","kind":"embed","browserSupported":true,"availability":"available"});
        let mut data = json!({"checkedAt":now.format(&Rfc3339).unwrap(),"sources":[valid]});
        cache.complete("movie".into(), &mut data, &meta);
        assert_eq!(
            cache.restore("movie", &failure).unwrap()["sources"][0]["availability"],
            "unknown"
        );
        assert!(cache.restore("other", &failure).is_none());
        assert!(
            cache
                .restore("movie", &json!([{"provider":"p","retryable":false}]))
                .is_none()
        );
        data["checkedAt"] = json!((now - time::Duration::DAY).format(&Rfc3339).unwrap());
        cache.complete("old".into(), &mut data, &meta);
        assert!(cache.restore("old", &failure).is_none());
        data["sources"][0]["expiresAt"] = json!("2099-01-01T00:00:00Z");
        data["checkedAt"] = json!(now.format(&Rfc3339).unwrap());
        cache.complete("movie".into(), &mut data, &meta);
        assert!(cache.restore("movie", &failure).is_none());
    }
}
