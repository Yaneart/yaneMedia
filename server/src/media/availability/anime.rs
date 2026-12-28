use super::*;
use seasons::parse_part;

pub(super) fn release(
    chain: &[Value],
    key: &str,
    Episode(coords): Episode,
) -> Option<ReleaseEpisode> {
    let [Some(season), Some(episode), Some(absolute)] = coords else {
        return None;
    };
    let index = chain.iter().position(|v| v["mediaRef"] == key)?;
    let item = &chain[index];
    if item["number"] != season {
        return None;
    }
    let local = episode.checked_sub(item["seasonEpisodeOffset"].as_u64()?.try_into().ok()?)?;
    let mut counts = vec![];
    let mut offset = 0u32;
    for (i, v) in chain.iter().enumerate() {
        let count: u32 = v["episodesCount"].as_u64()?.try_into().ok()?;
        if v["releaseIndex"] != i || v["absoluteEpisodeOffset"] != offset || count == 0 {
            return None;
        }
        if i == index && (!(1..=count).contains(&local) || offset.checked_add(local)? != absolute) {
            return None;
        }
        counts.push(count);
        offset = offset.checked_add(count)?;
    }
    Some(ReleaseEpisode {
        release_index: index,
        release_episode_number: local,
        release_episode_counts: counts,
    })
}

pub(super) fn titles(q: &StreamQuery, m: Option<&Metadata>) -> (Vec<String>, Vec<String>) {
    let title = q.title.as_deref().unwrap_or_default();
    let offset = q.episode_number.unwrap_or(0).saturating_sub(
        q.anime_release_episode
            .as_ref()
            .map_or(0, |r| r.release_episode_number),
    );
    let mut names = IndexSet::new();
    if offset == 0 || parse_part(title).is_some() {
        names.insert(title.to_owned());
    }
    let Some(i) = m.map(|m| &m.item).filter(|i| {
        i.year == q.year
            && i.ids.iter().any(|(k, id)| {
                matches!(
                    k,
                    Namespace::Shikimori | Namespace::AniList | Namespace::MyAnimeList
                ) && q.ids.get(k) == Some(id)
            })
    }) else {
        return (names.into_iter().collect(), vec![]);
    };
    let part = [i.original_title.as_deref(), Some(&i.title), Some(title)]
        .into_iter()
        .flatten()
        .find_map(parse_part)
        .map(|(_, n)| n);
    let mut aliases = IndexSet::new();
    let mut variants = vec![];
    let mut bases = IndexSet::new();
    for alias in std::iter::once(&i.title)
        .chain(i.original_title.iter())
        .chain(&i.alternative_titles)
    {
        if let Some(n @ 2..) = part {
            let Some((base, p)) = parse_part(alias) else {
                continue;
            };
            if p != n {
                continue;
            }
            if alias
                .split(|c: char| !c.is_ascii_alphanumeric() && c != '_')
                .any(|word| word.eq_ignore_ascii_case("cour") || word.eq_ignore_ascii_case("part"))
            {
                let ordinal = match n {
                    2 => "nd",
                    3 => "rd",
                    _ => "th",
                };
                variants.push(format!("{base} {n}{ordinal} Cour"));
                variants.push(format!("{base} Cour {n}"));
            }
            if offset > 0 {
                bases.insert(base);
            }
        }
        aliases.insert(alias.clone());
    }
    aliases.extend(variants);
    names.extend(
        aliases
            .into_iter()
            .filter(|s| s != title && !s.trim().is_empty())
            .take(if part.is_some() { 8 } else { 3 }),
    );
    (
        names.into_iter().collect(),
        bases.into_iter().take(3).collect(),
    )
}

fn combined(q: &StreamQuery) -> Option<ReleaseEpisode> {
    let r = q.anime_release_episode.as_ref()?;
    let offset = q.episode_number?.checked_sub(r.release_episode_number)?;
    let mut counts = r.release_episode_counts.clone();
    let mut start = r.release_index;
    let mut remaining = offset;
    while remaining > 0 {
        start = start.checked_sub(1)?;
        remaining = remaining.checked_sub(counts[start])?;
    }
    let count = counts[r.release_index].checked_add(offset)?;
    counts.splice(start..=r.release_index, [count]);
    Some(ReleaseEpisode {
        release_index: start,
        release_episode_number: q.episode_number?,
        release_episode_counts: counts,
    })
}

const LIBERTY: &str = "aniliberty-streaming";
fn missing(v: &Value, p: &str) -> bool {
    rows(&v["meta"]["providers"]["successful"])
        .iter()
        .any(|name| name == p)
        && !rows(&v["options"]).iter().any(|o| o["provider"] == p)
}

// Only accept a provider if every matching suffix points at the same options.
#[derive(Default)]
struct Candidate {
    ids: Vec<String>,
    options: Vec<Value>,
    invalid: bool,
}
impl Candidate {
    fn consider(&mut self, p: &str, v: &Value) {
        let options: Vec<_> = rows(&v["options"])
            .iter()
            .filter(|o| o["provider"] == p)
            .cloned()
            .collect();
        if options.is_empty() {
            return;
        }
        let mut ids: Vec<_> = options.iter().map(|o| o["id"].to_string()).collect();
        ids.sort();
        self.invalid |= !self.ids.is_empty() && self.ids != ids;
        self.ids = ids;
        self.options = options;
    }
}

pub(super) async fn retry(
    engine: &Engine,
    v: &mut Value,
    mut suffix: Value,
    agent: &str,
    bases: &[String],
) {
    let Ok(mut q) = serde_json::from_value::<StreamQuery>(suffix.clone()) else {
        return;
    };
    if !bases.is_empty()
        && missing(v, LIBERTY)
        && let Some(r) = combined(&q)
    {
        q.anime_release_episode = Some(r);
        if let Ok(result) = engine.availability(q, agent, Some(bases)).await
            && rows(&result["meta"]["providers"]["successful"])
                .iter()
                .any(|p| p == LIBERTY)
        {
            // This result is final even if a later provider times out.
            if let Some(e) = rows(&result["episodes"])
                .iter()
                .find(|e| rows(&e["options"]).iter().any(|o| o["provider"] == LIBERTY))
            {
                let options = rows(&e["options"])
                    .iter()
                    .filter(|o| o["provider"] == LIBERTY)
                    .cloned()
                    .collect();
                append(v, options, e["title"].clone());
            }
        } else {
            v["meta"]["warnings"] = json!([{"code":"RELEASE_LOOKUP_FAILED"}]);
        }
    }

    let release = &suffix["animeReleaseEpisode"];
    let counts = rows(&release["releaseEpisodeCounts"]).to_vec();
    let index = release["releaseIndex"].as_u64().unwrap_or_default() as usize;
    if index == 0 || counts.len() > 12 {
        return;
    }
    let mut candidates: Vec<_> = [
        "collaps-streaming",
        "alloha-streaming",
        "mirage-streaming",
        "veoveo-streaming",
        "videohub-streaming",
    ]
    .into_iter()
    .filter(|p| missing(v, p))
    .map(|p| (p, Candidate::default()))
    .collect();
    for start in 1..=index {
        if candidates.iter().all(|(_, c)| c.invalid) {
            return;
        }
        suffix["absoluteEpisodeNumber"] = json!(
            suffix["absoluteEpisodeNumber"].as_u64().unwrap() - counts[start - 1].as_u64().unwrap()
        );
        suffix["animeReleaseEpisode"]["releaseIndex"] = json!(index - start);
        suffix["animeReleaseEpisode"]["releaseEpisodeCounts"] = json!(&counts[start..]);
        let Ok(query) = serde_json::from_value(suffix.clone()) else {
            return;
        };
        let Ok(result) = engine.availability(query, agent, Some(&[])).await else {
            v["meta"]["warnings"] = json!([{"code":"RELEASE_LOOKUP_FAILED"}]);
            return;
        };
        for (p, c) in &mut candidates {
            if !rows(&result["meta"]["providers"]["successful"])
                .iter()
                .any(|name| name == *p)
            {
                v["meta"]["warnings"] = json!([{"code":"RELEASE_LOOKUP_FAILED"}]);
                c.invalid = true;
            }
            c.consider(p, &result);
        }
    }
    let extra = candidates
        .into_iter()
        .filter(|(_, c)| !c.invalid)
        .flat_map(|(_, c)| c.options)
        .collect();
    append(v, extra, Value::Null);
}

fn append(v: &mut Value, mut extra: Vec<Value>, title: Value) {
    let requested = rows(&v["meta"]["providers"]["requested"]).to_vec();
    if extra.is_empty() {
        return;
    }
    if extra.iter().any(|o| o["availability"] == "unknown") {
        v["meta"]["warnings"] = json!([{"code":"STREAM_VALIDATION_DEGRADED"}]);
    }
    let mut pos = json!({});
    for k in FIELDS {
        pos[k] = v["query"][k].clone()
    }
    for o in &mut extra {
        o["episode"] = pos.clone()
    }
    if v["episodes"].is_null() {
        v["episodes"] = json!([]);
    }
    let episodes = v["episodes"].as_array_mut().unwrap();
    if !episodes
        .iter()
        .any(|e| FIELDS.iter().all(|k| e[*k] == pos[*k]))
    {
        pos["options"] = json!([]);
        episodes.push(pos.clone());
    }
    let entry = episodes
        .iter_mut()
        .find(|e| FIELDS.iter().all(|k| e[*k] == pos[*k]))
        .unwrap();
    if entry["title"].is_null() {
        entry["title"] = title;
    }
    let opts = entry["options"].as_array_mut().unwrap();
    opts.extend(extra);
    opts.sort_by_key(|o| requested.iter().position(|p| p == &o["provider"]));
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn suffix_disagreement_excludes_only_that_provider() {
        let mut c = Candidate::default();
        let options =
            |id| json!({"options":[{"provider":"a","id":id},{"provider":"b","id":"other"}]});
        c.consider("a", &options("one"));
        c.consider("a", &options("one"));
        assert_eq!(c.options.len(), 1);
        assert!(!c.invalid);
        c.consider("a", &options("two"));
        c.consider("a", &options("two"));
        assert!(c.invalid);
    }

    #[tokio::test]
    async fn slow_suffix_keeps_confirmed_combined_episode() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let calls = Arc::new(AtomicUsize::new(0));
        let seen = calls.clone();
        let engine = Engine::new(
            EngineConfig {
                streaming: StreamingConfig {
                    collaps: "fixture".into(),
                    ..Default::default()
                },
                ..Default::default()
            },
            |r| async move {
                if r.url.ends_with("/animes/13/external_links") {
                    Ok(json!([{"entry_type":"Anime","entry_id":13,"kind":"kinopoisk","url":"https://kinopoisk.ru/series/43/"}]).to_string().into_bytes())
                } else {
                    Ok(b"{}".to_vec())
                }
            },
            move |r| {
                let calls = calls.clone();
                async move {
                    if r.provider == LIBERTY {
                        let row = json!({"id":13,"name":{"main":"Moon"},"year":2024,"episodes":[{"id":"ep13","ordinal":13,"hls_720":"https://cdn.test/13.m3u8"}]});
                        return Ok(if r.url.path().ends_with("/13") {
                            row
                        } else {
                            json!([row])
                        });
                    }
                    if r.provider == "collaps-streaming"
                        && calls.fetch_add(1, Ordering::Relaxed) > 0
                    {
                        return std::future::pending().await;
                    }
                    Ok(Value::Null)
                }
            },
        );
        let q = json!({
            "type":"anime","title":"Moon Part 2","year":2024,"ids":{"shikimori":"13"},
            "seasonNumber":1,"episodeNumber":13,"absoluteEpisodeNumber":13,
            "animeReleaseEpisode":{"releaseIndex":1,"releaseEpisodeNumber":1,"releaseEpisodeCounts":[12,10]}
        });
        let providers = [LIBERTY, "collaps-streaming"];
        let mut v =
            json!({"query":q,"meta":{"providers":{"successful":providers,"requested":providers}}});
        let result = tokio::time::timeout(
            std::time::Duration::from_millis(500),
            retry(&engine, &mut v, q, "test", &["Moon".into()]),
        )
        .await;
        assert!(result.is_err());
        assert_eq!(seen.load(Ordering::Relaxed), 2);
        assert_eq!(v["episodes"][0]["options"][0]["provider"], LIBERTY);
    }
}
