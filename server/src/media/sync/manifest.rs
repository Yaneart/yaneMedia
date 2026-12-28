use super::*;
use serde::Deserialize;
use std::collections::{HashMap, HashSet};

const EDITORIAL: &str =
    include_str!("../../../../backend/src/media/catalog/editorial-catalog.manifest.json");
const UPSTREAM: &str = "e224de82869f785889a677a1674c6ad5ffc0e4b06cea39ef8156f4b06f8846ee";
const SNAPSHOT: &str =
    include_str!("../../../../backend/src/media/catalog/anibridge-mappings.snapshot.json");

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Group {
    id: String,
    title: String,
    media_refs: Vec<String>,
    full_collection_id: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Identity {
    media_refs: Vec<String>,
    provenance: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    source: String,
    version: u64,
    catalogs: HashMap<String, Vec<Group>>,
    featured_media_refs: Vec<String>,
    home_collections: Vec<Group>,
    #[serde(default)]
    kids_collections: Vec<Group>,
    #[serde(default)]
    identities: HashMap<String, Identity>,
    #[serde(default)]
    identity_overrides: HashMap<String, Identity>,
}
pub(super) struct Item {
    pub key: String,
    pub kind: &'static str,
    pub ids: ExternalIds,
    pub aliases: Vec<Value>,
}
pub(super) struct Plan {
    pub source: String,
    pub items: Vec<Item>,
    pub collections: Vec<Value>,
}
fn valid(s: &str, max: usize) -> bool {
    !s.is_empty() && http::trim(s) == s && s.encode_utf16().count() <= max
}
fn parse_id(key: &str) -> Result<(Namespace, String)> {
    use Namespace::*;
    let (ns, id) = key.split_once(':').ok_or("invalid mediaRef")?;
    let (kind, digits) = match ns {
        "imdb" => (
            Imdb,
            id.strip_prefix("tt")
                .filter(|s| s.len() >= 7)
                .ok_or("invalid IMDb")?,
        ),
        "anilist" => (AniList, id),
        "myanimelist" => (MyAnimeList, id),
        "shikimori" => (Shikimori, id),
        "kinopoisk" => (Kinopoisk, id),
        _ => return Err("unknown namespace".into()),
    };
    if !(1..=12).contains(&digits.len()) || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return Err("invalid mediaRef".into());
    }
    Ok((kind, id.into()))
}

pub(super) fn load() -> Result<Plan> {
    #[cfg(feature = "contract-metadata")]
    if std::env::var("MEDIA_EGRESS_SOCKET").as_deref() == Ok("/fixture/providers.sock") {
        return parse(&std::fs::read_to_string("/fixture/manifest.json")?);
    }
    parse(EDITORIAL)
}

fn parse(input: &str) -> Result<Plan> {
    let mut m: Manifest = serde_json::from_str(input)?;
    if !valid(&m.source, 80) || m.version == 0 || m.home_collections.is_empty() {
        return Err("invalid manifest header".into());
    }
    let mut groups = Vec::new();
    let mut keys = indexmap::IndexMap::new();
    let mut stable = HashSet::new();
    let pattern = regex::Regex::new("^[a-z0-9]+(-[a-z0-9]+)*$")?;
    let mut add = |g: &Group, kind: Option<&str>, pos: usize| -> Result<()> {
        let id = kind.map_or_else(|| g.id.clone(), |k| format!("{k}-{}", g.id));
        if !pattern.is_match(&id)
            || id.len() > 100
            || !pattern.is_match(&g.id)
            || !stable.insert(id.clone())
            || !valid(&g.title, 200)
            || g.media_refs.is_empty()
            || g.media_refs.iter().collect::<HashSet<_>>().len() != g.media_refs.len()
        {
            return Err(format!("invalid collection {id}").into());
        }
        groups
            .push(json!({"id":id,"kind":kind,"title":g.title,"position":pos,"refs":g.media_refs}));
        Ok(())
    };
    for kind in ["movie", "series", "anime"] {
        let catalog = m
            .catalogs
            .remove(kind)
            .filter(|v| !v.is_empty())
            .ok_or("missing catalog")?;
        for (i, g) in catalog.iter().enumerate() {
            add(g, Some(kind), i + 1)?;
            for key in &g.media_refs {
                if keys.insert(key.clone(), kind).is_some() {
                    return Err("duplicate item".into());
                }
            }
        }
    }
    for g in &m.kids_collections {
        if !g.id.starts_with("kids-") {
            return Err("invalid kids collection".into());
        }
        for key in &g.media_refs {
            if !key.starts_with("imdb:") || *keys.entry(key.clone()).or_insert("movie") != "movie" {
                return Err("invalid kids movie".into());
            }
        }
    }
    let featured = Group {
        id: "featured".into(),
        title: "Главное".into(),
        media_refs: m.featured_media_refs,
        full_collection_id: None,
    };
    for (i, g) in std::iter::once(&featured)
        .chain(&m.home_collections)
        .chain(&m.kids_collections)
        .enumerate()
    {
        if g.media_refs.iter().any(|r| !keys.contains_key(r))
            || (i <= m.home_collections.len() && g.id.starts_with("kids-"))
            || !matches!(
                g.full_collection_id.as_deref(),
                None | Some("featured" | "editorial-picks")
            )
        {
            return Err("invalid home collection".into());
        }
        add(g, None, i + 1)?;
    }

    let snapshot: Value = serde_json::from_str(SNAPSHOT)?;
    let mappings = &snapshot["mappings"];
    let source = &snapshot["source"];
    if snapshot["schemaVersion"] != 1
        || source["repository"] != "anibridge/anibridge-mappings"
        || source["release"] != "v3"
        || source["asset"] != "mappings.min.json"
        || source["assetSha256"] != UPSTREAM
        || digest(mappings.to_string())
            != "590b72739eaa09200abb60766c287820c99c5f21eb7d421337c08f65658f302b"
    {
        return Err("invalid AniBridge snapshot".into());
    }
    let bridge: HashMap<_, _> = mappings
        .as_array()
        .unwrap()
        .iter()
        .map(|row| {
            (
                row["mediaRef"].as_str().unwrap(),
                row["imdbIds"].as_array().unwrap(),
            )
        })
        .collect();
    let mut items = vec![];
    let mut claimed = HashSet::new();
    for (key, kind) in keys {
        let identity = m.identities.remove(&key).unwrap_or_else(|| Identity {
            media_refs: vec![key.clone()],
            provenance: m.source.clone(),
        });
        if !identity.media_refs.contains(&key) || !valid(&identity.provenance, 200) {
            return Err("invalid identity".into());
        }
        let mut ids = ExternalIds::new();
        let mut aliases = vec![];
        for r in &identity.media_refs {
            let (ns, id) = parse_id(r)?;
            if (kind != "anime"
                && r == &key
                && !matches!(ns, Namespace::Imdb | Namespace::Kinopoisk))
                || ids.insert(ns, id).is_some()
            {
                return Err("invalid canonical identity".into());
            }
            aliases.push(json!({"key":r,"provenance":identity.provenance}));
        }
        if kind == "anime" {
            let candidates: HashSet<_> = identity
                .media_refs
                .iter()
                .filter_map(|r| bridge.get(r.as_str()))
                .flat_map(|v| v.iter().filter_map(Value::as_str))
                .collect();
            let mut mapped = std::collections::BTreeMap::new();
            if let Some(o) = m.identity_overrides.remove(&key) {
                if o.media_refs.is_empty() || !valid(&o.provenance, 200) {
                    return Err("invalid override".into());
                }
                for r in o.media_refs {
                    let (ns, _) = parse_id(&r)?;
                    if !matches!(ns, Namespace::Imdb | Namespace::Kinopoisk)
                        || mapped
                            .insert(ns, json!({"key":r,"provenance":o.provenance}))
                            .is_some()
                    {
                        return Err("invalid override provider".into());
                    }
                }
            }
            if candidates.len() == 1 {
                let imdb = candidates.iter().next().unwrap();
                mapped.entry(Namespace::Imdb).or_insert_with(|| {
                    json!({
                        "key": format!("imdb:{imdb}"),
                        "provenance": format!("anibridge:v3:sha256:{UPSTREAM}")
                    })
                });
            }
            aliases.extend(
                mapped
                    .into_iter()
                    .filter_map(|(ns, v)| (!ids.contains_key(&ns)).then_some(v)),
            );
        }
        for alias in &aliases {
            if !claimed.insert(alias["key"].clone()) {
                return Err(format!("duplicate alias {}", alias["key"]).into());
            }
        }
        items.push(Item {
            key,
            kind,
            ids,
            aliases,
        });
    }
    if !m.identities.is_empty() || !m.identity_overrides.is_empty() {
        return Err("unknown identity".into());
    }
    Ok(Plan {
        source: format!("{}@{}", m.source, m.version),
        items,
        collections: groups,
    })
}

#[test]
fn editorial() {
    let plan = parse(EDITORIAL).unwrap();
    assert!(plan.items.iter().any(|i| {
        i.aliases
            .iter()
            .any(|a| a["provenance"].as_str().unwrap().starts_with("anibridge:"))
    }));
    let mut invalid: Value = serde_json::from_str(EDITORIAL).unwrap();
    invalid["featuredMediaRefs"] = json!(["imdb:tt0000000"]);
    assert!(parse(&invalid.to_string()).is_err());
}
