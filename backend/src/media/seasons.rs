// Only reciprocal story links contribute numbered releases.
use super::*;
use indexmap::IndexMap;
use media_engine::{RelatedQuery, Relation, map_anime_releases_to_canonical_seasons};
use regex::Regex;
use std::{
    collections::{HashMap, HashSet},
    sync::{LazyLock, Mutex},
    time::Duration,
};
use tokio::time::Instant;
use unicode_normalization::UnicodeNormalization;

pub(super) type Cache = Mutex<IndexMap<String, (Instant, Arc<Vec<Value>>)>>;
#[derive(Clone)]
struct Node {
    ids: ExternalIds,
    title: String,
    year: Option<u16>,
    count: u32,
    titles: Vec<String>,
    declared: Option<usize>,
}
fn key(ids: &ExternalIds) -> Option<String> {
    use Namespace::*;
    ids.get(&MyAnimeList)
        .or(ids.get(&Shikimori))
        .cloned()
        .or_else(|| ids.get(&AniList).map(|id| format!("ani:{id}")))
}
fn numbered(kind: Option<&str>) -> bool {
    matches!(kind, Some("tv" | "ona"))
}
pub(super) fn playable(status: Option<&str>) -> bool {
    matches!(status, Some("released" | "ended" | "ongoing"))
}
fn declared(title: &str, original: Option<&str>) -> Option<usize> {
    static SEASON: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)(?-u:\b)(?:season\s*([1-9][0-9]?)|([1-9][0-9]?)(?:st|nd|rd|th)?\s*season)(?-u:\b)").unwrap()
    });
    original.into_iter().chain([title]).find_map(|s| {
        let c = SEASON.captures(s)?;
        c.get(1).or(c.get(2))?.as_str().parse().ok()
    })
}
pub(super) fn parse_part(title: &str) -> Option<(String, usize)> {
    static PART: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)(?:(?-u:\b)(?:part|cour)\s*([1-9][0-9]?)(?-u:\b)|(?-u:\b)([1-9][0-9]?)(?:st|nd|rd|th)\s+cour(?-u:\b)|часть\s*([1-9][0-9]?))").unwrap()
    });
    let n = PART
        .captures(title)?
        .iter()
        .skip(1)
        .flatten()
        .next()?
        .as_str()
        .parse()
        .ok()?;
    Some((
        PART.replace(title, "")
            .trim()
            .trim_end_matches([' ', '.', ':', '–', '—', '-'])
            .into(),
        n,
    ))
}
fn part(title: &str) -> (String, usize) {
    let (title, n) = parse_part(title).unwrap_or_else(|| (title.into(), 1));
    let base = title
        .nfkc()
        .flat_map(char::to_lowercase)
        .map(|c| if c == '×' { 'x' } else { c })
        .filter(|c| c.is_alphanumeric())
        .collect();
    (base, n)
}
fn titles(title: &str, original: Option<&String>, others: &[String]) -> Vec<String> {
    let mut names = vec![title.into()];
    names.extend(original.cloned());
    names.extend_from_slice(others);
    names
}
impl Node {
    fn from_details(m: &Metadata) -> Option<Self> {
        let i = &m.item;
        Some(Self {
            ids: i.ids.clone(),
            title: i.title.clone(),
            year: i.year,
            count: m.fields.episodes_count.filter(|n| *n > 0)?,
            titles: titles(&i.title, i.original_title.as_ref(), &i.alternative_titles),
            declared: declared(&i.title, i.original_title.as_deref()),
        })
    }
    fn key(&self) -> String {
        key(&self.ids).unwrap()
    }
}
fn select(rows: &[Relation], direction: &str, season: bool) -> Result<Option<Node>, ()> {
    let mut selected: Option<Node> = None;
    for row in rows {
        let i = &row.item;
        if row.kind != direction
            || !playable(i.status)
            || numbered(i.anime_kind.as_deref()) != season
        {
            continue;
        }
        let Some(count) = i.episodes_count.filter(|n| *n > 0) else {
            continue;
        };
        let Some(id) = key(&i.ids) else { continue };
        let names = titles(&i.title, i.original_title.as_ref(), &i.alternative_titles);
        if let Some(n) = &mut selected {
            if n.key() != id {
                return Err(());
            }
            n.titles.extend(names);
        } else {
            selected = Some(Node {
                ids: i.ids.clone(),
                title: i.title.clone(),
                year: i.year,
                count,
                titles: names,
                declared: declared(&i.title, i.original_title.as_deref()),
            })
        }
    }
    Ok(selected)
}
struct Graph<'a> {
    engine: &'a Engine,
    rows: HashMap<String, Vec<Relation>>,
    recoverable: bool,
}
impl Graph<'_> {
    async fn next(&mut self, start: &Node, direction: &str) -> Result<Option<Node>, ()> {
        let mut cursor = start.clone();
        let mut seen = HashSet::new();
        for _ in 0..=3 {
            let id = cursor.key();
            if !seen.insert(id.clone()) {
                break;
            }
            if !self.rows.contains_key(&id) {
                let r = self
                    .engine
                    .related(RelatedQuery {
                        ids: cursor.ids,
                        r#type: MediaType::Anime,
                        language: "ru".into(),
                        limit: 100,
                    })
                    .await
                    .map_err(|_| {
                        self.recoverable = true;
                    })?;
                self.recoverable |= r.stale || !r.providers.failed.is_empty();
                self.rows.insert(id.clone(), r.data);
            }
            let rows = &self.rows[&id];
            if let Some(n) = select(rows, direction, true)? {
                return Ok(Some(n));
            }
            let Some(bridge) = select(rows, direction, false)? else {
                break;
            };
            cursor = bridge;
        }
        Ok(None)
    }
    async fn collect(&mut self, initial: Node) -> Result<Vec<Node>, ()> {
        let mut seen = HashSet::from([initial.key()]);
        let mut nodes = vec![initial];
        while nodes.len() < 12 {
            let Some(prev) = self.next(&nodes[0], "prequel").await? else {
                break;
            };
            if !seen.insert(prev.key()) {
                break;
            }
            if self
                .next(&prev, "sequel")
                .await?
                .is_none_or(|n| n.key() != nodes[0].key())
            {
                return Err(());
            }
            nodes.insert(0, prev);
        }
        while nodes.len() < 12 {
            let last = nodes.last().unwrap();
            let Ok(Some(next)) = self.next(last, "sequel").await else {
                break;
            };
            if !seen.insert(next.key())
                || !matches!(self.next(&next, "prequel").await, Ok(Some(n)) if n.key() == last.key())
            {
                break;
            }
            nodes.push(next);
        }
        Ok(nodes)
    }
}
fn offsets(nodes: &[Node], seasons: &[Value]) -> Vec<Value> {
    let mut counts: Vec<_> = seasons
        .iter()
        .filter(|s| s["number"].as_u64().unwrap_or_default() > 0)
        .collect();
    counts.sort_by_key(|s| s["number"].as_u64());
    let sizes: Option<Vec<u32>> = counts
        .iter()
        .enumerate()
        .map(|(i, s)| {
            if s["number"] != i + 1 {
                return None;
            }
            s["episodesCount"]
                .as_u64()
                .or_else(|| Some(s["episodes"].as_array()?.len() as u64))?
                .try_into()
                .ok()
        })
        .collect();
    let releases: Vec<_> = nodes.iter().map(|n| n.count).collect();
    let mapping = sizes
        .and_then(|sizes| {
            (1..=nodes.len()).rev().find_map(|len| {
                map_anime_releases_to_canonical_seasons(&releases[..len], &sizes).filter(|map| {
                    map.iter()
                        .zip(nodes)
                        .all(|(m, n)| n.declared.is_none_or(|d| d == m.canonical_season_number))
                })
            })
        })
        .unwrap_or_default();
    let (mut number, mut offset, mut absolute) = (0, 0u64, 0u64);
    let mut previous: Vec<(String, usize)> = vec![];
    let mut values = Vec::with_capacity(nodes.len());
    for (i, n) in nodes.iter().enumerate() {
        let parts: Vec<_> = n.titles.iter().map(|s| part(s)).collect();
        let continues = parts.iter().any(|(base, p)| {
            *p > 1
                && base.encode_utf16().count() > 1
                && previous
                    .iter()
                    .any(|(name, index)| name == base && *index == p - 1)
        });
        if continues {
            offset += u64::from(nodes[i - 1].count);
        } else {
            number += 1;
            offset = 0;
        }
        previous = parts;
        let verified = mapping.get(i);
        if let Some(m) = verified {
            number = m.canonical_season_number;
        }
        let season_offset = verified.map_or(offset, |m| m.canonical_season_episode_offset.into());
        let mut v = json!({
            "number": number, "releaseIndex": i, "title": n.title, "episodesCount": n.count,
            "seasonEpisodeOffset": season_offset, "absoluteEpisodeOffset": absolute,
            "canonicalMappingVerified": verified.is_some()
        });
        if let Some(y) = n.year {
            v["year"] = json!(y);
        }
        values.push(v);
        absolute += u64::from(n.count);
    }
    values
}
impl App {
    pub(super) async fn chain(
        &self,
        route: &MediaRoute,
        m: &Metadata,
        ids: ExternalIds,
    ) -> Result<Option<Value>, Problem> {
        let cached = || {
            self.seasons
                .lock()
                .unwrap()
                .get(&route.media_ref)
                .filter(|(expires, _)| *expires > Instant::now())
                .map(|(_, v)| v.clone())
        };
        let result =
            |values: &Vec<Value>| (!values.is_empty()).then(|| Value::Array(values.clone()));
        if let Some(v) = cached() {
            return Ok(result(&v));
        }
        if m.fields.anime_kind.as_deref() == Some("movie") || !playable(m.fields.status) {
            return Ok(None);
        }
        let Some(mut initial) = Node::from_details(m) else {
            return Ok(None);
        };
        if !numbered(m.fields.anime_kind.as_deref()) {
            return Ok(Some(
                json!([{"number":1,"releaseIndex":0,"mediaRef":route.media_ref,"episodesCount":initial.count,"seasonEpisodeOffset":0,"absoluteEpisodeOffset":0}]),
            ));
        }
        initial.ids.extend(ids);
        if key(&initial.ids).is_none() {
            return Ok(None);
        }
        let engine = &self.service.engine;
        let mut graph = Graph {
            engine,
            rows: HashMap::new(),
            recoverable: false,
        };
        let Ok(mut nodes) = graph.collect(initial).await else {
            return Ok(None);
        };
        let lookups = nodes.iter().map(|n| {
            engine.details(DetailsQuery {
                ids: n.ids.clone(),
                r#type: Some(MediaType::Anime),
                language: Some("ru".into()),
            })
        });
        let replies = futures_util::future::join_all(lookups).await;
        for (n, r) in nodes.iter_mut().zip(replies) {
            let Ok(r) = r else {
                graph.recoverable = true;
                continue;
            };
            if let Some(d) = r.data
                && d.item.r#type == MediaType::Anime
                && numbered(d.fields.anime_kind.as_deref())
                && key(&d.item.ids) == Some(n.key())
            {
                let i = &d.item;
                n.titles.extend(titles(
                    &i.title,
                    i.original_title.as_ref(),
                    &i.alternative_titles,
                ));
                n.count = d
                    .fields
                    .episodes_count
                    .filter(|c| *c > 0)
                    .unwrap_or(n.count);
                n.declared = declared(&i.title, i.original_title.as_deref()).or(n.declared);
            }
        }
        // The pinned anime adapters currently provide release counts only.
        // Never borrow seasons by title or infer a verified mapping from the chain.
        let mut values = offsets(&nodes, &m.fields.seasons);
        for (n, v) in nodes.iter_mut().zip(&mut values) {
            anime_ids(&mut n.ids);
            let r = registry::resolve_or_merge_verified(
                &self.pool,
                &registry::Registration {
                    r#type: registry::MediaType::Anime,
                    ids: serde_json::from_value(json!(n.ids)).unwrap(),
                    title: n.title.clone(),
                    original_title: None,
                    year: n.year.map(i32::from),
                },
            )
            .await?
            .route;
            v["mediaRef"] = json!(r.media_ref);
            v["slug"] = json!(r.slug);
        }
        let now = Instant::now();
        let expires = now
            + Duration::from_secs(if graph.recoverable || nodes.len() < 2 {
                15
            } else {
                900
            });
        let values = Arc::new(values);
        let mut cache = self.seasons.lock().unwrap();
        for v in values.iter() {
            let id = v["mediaRef"].as_str().unwrap();
            if cache
                .get(id)
                .is_some_and(|(t, known)| *t > now && known.len() > values.len())
            {
                continue;
            }
            cache.shift_remove(id);
            cache.insert(id.into(), (expires, values.clone()));
            if cache.len() > 500 {
                cache.shift_remove_index(0);
            }
        }
        Ok(result(
            cache.get(&route.media_ref).map_or(&values, |(_, v)| v),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn release(title: &str, count: u32) -> Node {
        Node {
            ids: ExternalIds::new(),
            title: title.into(),
            year: None,
            count,
            titles: vec![title.into()],
            declared: declared(title, None),
        }
    }
    #[test]
    fn verified_prefix_skips_specials_and_stops_at_gaps() {
        let nodes = [
            release("Moon", 12),
            release("Moon 2nd Cour", 10),
            release("Moon Season 2", 8),
        ];
        let seasons = [
            json!({"number":0,"episodesCount":1}),
            json!({"number":1,"episodesCount":22}),
        ];
        let rows = offsets(&nodes, &seasons);
        assert_eq!(rows[1]["seasonEpisodeOffset"], 12);
        assert_eq!(rows[1]["canonicalMappingVerified"], true);
        assert_eq!(rows[2]["canonicalMappingVerified"], false);
        assert_eq!(rows[2]["absoluteEpisodeOffset"], 22);
        for invalid in [
            json!({"number":3,"episodesCount":22}),
            json!({"number":1,"episodesCount":30}),
        ] {
            let rows = offsets(&nodes, &[invalid]);
            assert_eq!(rows[0]["canonicalMappingVerified"], false);
            assert_eq!(rows[2]["number"], 2);
        }
    }
    #[test]
    fn unrelated_titles_and_skipped_parts_start_new_seasons() {
        let rows = offsets(
            &[
                release("Moon", 4),
                release("Moon Part 3", 5),
                release("Sun Part 4", 1),
            ],
            &[],
        );
        assert_eq!(rows[2]["number"], 3);
        assert_eq!(rows[2]["seasonEpisodeOffset"], 0);
    }
}
