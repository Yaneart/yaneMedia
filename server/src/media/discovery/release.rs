use super::{trackers::TRACKERS, *};
use time::{OffsetDateTime, UtcOffset, format_description::well_known::Rfc3339};
use url::form_urlencoded::Serializer;

pub(super) struct Release {
    pub title: String,
    pub tracker: String,
    pub catalog: &'static str,
    pub size: u64,
    pub seeders: Option<u64>,
    pub published: Option<OffsetDateTime>,
    pub magnet: String,
    pub hash: String,
    pub height: Option<u64>,
    pub year: Option<u64>,
    pub seasons: Vec<u64>,
    pub voices: String,
    pub kind: Option<&'static str>,
}
pub(super) fn iso(t: OffsetDateTime) -> String {
    let t = t.to_offset(UtcOffset::UTC);
    format!(
        "{}.{:03}Z",
        t.replace_nanosecond(0)
            .unwrap()
            .format(&Rfc3339)
            .unwrap()
            .trim_end_matches('Z'),
        t.millisecond()
    )
}
fn date(s: &str) -> Option<OffsetDateTime> {
    let mut s = s.replace(' ', "T");
    if s.len() == 10 {
        s.push_str("T00:00:00")
    }
    if !s.ends_with('Z') && !s.get(10..)?.contains(['+', '-']) {
        s.push('Z')
    }
    let t = OffsetDateTime::parse(&s, &Rfc3339)
        .ok()?
        .checked_to_offset(UtcOffset::UTC)?;
    (0..=9999).contains(&t.year()).then_some(t)
}
fn slug(s: &str) -> &str {
    if s == "thepiratebay" { "piratebay" } else { s }
}
fn topic(claim: &str, s: &str) -> Option<&'static str> {
    let u = Url::parse(s).ok()?;
    if !matches!(u.scheme(), "http" | "https")
        || u.port().is_some()
        || !u.username().is_empty()
        || u.password().is_some()
    {
        return None;
    }
    let host = u.host_str()?;
    let (id, name, _) = TRACKERS
        .iter()
        .find(|(_, _, hosts)| hosts.contains(&host))?;
    if !claim
        .to_lowercase()
        .split(',')
        .any(|x| matches!(slug(x.trim()), "knaben") || slug(x.trim()) == *id)
    {
        return None;
    }
    if u.path() == "/" && !(*id == "knaben" && u.query_pairs().any(|(k, _)| k == "id")) {
        return None;
    }
    if matches!(*id, "kinozal" | "rutracker" | "nnmclub") {
        let (path, key) = if *id == "kinozal" {
            ("/details.php", "id")
        } else {
            ("/forum/viewtopic.php", "t")
        };
        let mut pairs = u.query_pairs();
        let (k, v) = pairs.next()?;
        if u.path() != path
            || k != key
            || v.len() > 10
            || v.is_empty()
            || !v.bytes().all(|b| b.is_ascii_digit())
            || pairs.next().is_some()
            || u.fragment().is_some()
        {
            return None;
        }
    }
    Some(name)
}
fn anonymous(raw: &str) -> bool {
    let Ok(u) = Url::parse(raw) else { return false };
    let Some(host) = u.host_str() else {
        return false;
    };
    let host = host.trim_end_matches('.').to_lowercase();
    if raw.contains(char::is_whitespace)
        || raw.contains(['%', '\\'])
        || raw.contains("/..")
        || !u.username().is_empty()
        || u.password().is_some()
        || u.fragment().is_some()
        || host == "localhost"
        || host.ends_with(".localhost")
        || host.ends_with(".local")
        || !matches!(url::Host::parse(&host), Ok(url::Host::Domain(_)))
    {
        return false;
    }
    if matches!(u.scheme(), "http" | "https")
        && matches!(
            host.as_str(),
            "bt.t-ru.org" | "bt1.t-ru.org" | "bt2.t-ru.org" | "bt3.t-ru.org" | "bt4.t-ru.org"
        )
        && u.path() == "/ann"
        && u.query() == Some("magnet")
    {
        return true;
    }
    matches!(u.scheme(), "http" | "https" | "udp")
        && u.query().is_none()
        && (matches!(
            u.path().strip_suffix('/').unwrap_or(u.path()),
            "/announce" | "/announce.php" | "/ann" | "/tracker/announce" | "/tracker/announce.php"
        ) || u.scheme() == "udp" && matches!(u.path(), "" | "/"))
}
// Only the canonical public locator survives ingestion. Topic URLs are never fetched.
fn locator(raw: &str) -> Option<(String, String)> {
    if raw.len() > 4096 || !raw.starts_with("magnet:?") || raw.contains('#') {
        return None;
    }
    let u = Url::parse(raw).ok()?;
    let mut xt = None;
    let mut trackers = vec![];
    for (i, (k, v)) in u.query_pairs().enumerate() {
        if i >= 32 || v.is_empty() {
            return None;
        }
        match k.as_ref() {
            "xt" if xt.is_none() => xt = Some(v),
            "tr" if trackers.len() < 20 && anonymous(&v) => trackers.push(v),
            "dn" | "xl" => (),
            _ => return None,
        }
    }
    let xt = xt?;
    let hash = xt.strip_prefix("urn:btih:")?;
    if hash.len() != 40 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let mut out = Serializer::new(String::new())
        .append_pair("xt", &xt)
        .finish();
    for t in &trackers {
        Serializer::new(&mut out).append_pair("tr", t).finish();
    }
    if out.len() + 8 > 4096 {
        return None;
    }
    for t in [
        "udp://tracker.opentrackr.org:1337/announce",
        "udp://open.demonii.com:1337/announce",
    ] {
        if trackers.len() >= 20 {
            break;
        }
        if trackers.iter().any(|v| v == t) {
            continue;
        }
        let len = out.len();
        Serializer::new(&mut out).append_pair("tr", t).finish();
        if out.len() + 8 > 4096 {
            out.truncate(len);
            break;
        }
        trackers.push(t.into());
    }
    Some((hash.to_ascii_lowercase(), format!("magnet:?{out}")))
}
fn number(v: &Value) -> Option<u64> {
    v.as_u64().filter(|n| *n <= 9007199254740991)
}
fn label(s: &str) -> bool {
    !s.is_empty() && s.encode_utf16().count() <= 80 && !s.chars().any(|c| c.is_ascii_control())
}
pub(super) fn parse(x: &Value, jac: bool) -> Option<Release> {
    let text = |k: &str, n| x[k].as_str().filter(|s| s.encode_utf16().count() <= n);
    let title = text("title", 1024)?.trim();
    static LOCATOR: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r"(?i)magnet:|urn:btih:|[a-f0-9]{40}").unwrap()
    });
    if title.is_empty() || LOCATOR.is_match(title) {
        return None;
    }
    let tracker = if jac {
        topic(text("tracker", 256)?, text("url", 2048)?)?
    } else {
        let name = text("tracker", 80)?;
        let id = text("trackerId", 64)?;
        if !label(name)
            || LOCATOR.is_match(name)
            || name.trim().is_empty()
            || id.is_empty()
            || !id
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'_' | b'-'))
        {
            return None;
        }
        TRACKERS
            .iter()
            .find(|v| v.0 == slug(id))
            .map_or(name.trim(), |v| v.1)
    };
    let (hash, magnet) = locator(x[if jac { "magnet" } else { "magnetUrl" }].as_str()?)?;
    if !jac && !x["hash"].as_str()?.eq_ignore_ascii_case(&hash) {
        return None;
    }
    let size = number(&x[if jac { "size" } else { "bytes" }])?;
    if size == 0 {
        return None;
    }
    let sid = &x[if jac { "sid" } else { "seeders" }];
    let seeders = if sid.is_null() {
        None
    } else {
        Some(number(sid)?)
    };
    let published = x[if jac { "createTime" } else { "date" }]
        .as_str()
        .and_then(date);
    let meta = if jac { x } else { &Value::Null };
    let year = number(if meta["relased"].is_null() {
        &meta["year"]
    } else {
        &meta["relased"]
    })
    .filter(|y| (1900..=2199).contains(y));
    let height = number(&meta["quality"])
        .filter(|n| matches!(n, 360 | 480 | 576 | 720 | 1080 | 1440 | 2160 | 4320));
    let seasons = meta["seasons"]
        .as_array()
        .filter(|a| a.len() <= 100)
        .and_then(|a| {
            a.iter()
                .map(|v| number(v).filter(|n| *n < 100))
                .collect::<Option<std::collections::BTreeSet<_>>>()
        })
        .unwrap_or_default()
        .into_iter()
        .collect();
    let voices = meta["voices"]
        .as_array()
        .into_iter()
        .flatten()
        .take(20)
        .filter_map(Value::as_str)
        .filter(|v| label(v))
        .collect::<Vec<_>>()
        .join(" ");
    let has = |s: &str| {
        meta["types"]
            .as_array()
            .is_some_and(|a| a.iter().any(|v| v == s))
    };
    let kind = match (has("movie"), has("serial")) {
        (true, false) => Some("movie"),
        (false, true) => Some("tv"),
        _ => None,
    };
    Some(Release {
        title: cut(title, 512),
        tracker: tracker.into(),
        catalog: if jac { "JacRed" } else { "Knaben" },
        size,
        seeders,
        published,
        magnet,
        hash,
        height,
        year,
        seasons,
        voices,
        kind,
    })
}
