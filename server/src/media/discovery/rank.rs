use super::*;
use regex::Regex;
use std::sync::LazyLock;

macro_rules! re {
    ($s:literal) => {{
        static R: LazyLock<Regex> = LazyLock::new(|| Regex::new(concat!("(?i)", $s)).unwrap());
        &*R
    }};
}
fn words(s: &str) -> String {
    re!(r"[^\pL\pN]+")
        .replace_all(&normalize(s).to_lowercase(), " ")
        .trim()
        .into()
}
fn tokens(s: &str) -> impl Iterator<Item = &str> {
    s.split_whitespace()
        .filter(|w| w.encode_utf16().count() > 1)
}

pub(super) struct Identity<'a> {
    pub titles: Vec<&'a str>,
    pub year: Option<u64>,
    pub kind: &'a str,
    pub season: Option<u64>,
    pub episode: Option<u64>,
}
pub(super) fn rank(r: &Release, id: &Identity, names: &[Regex]) -> Value {
    let s = &r.title;
    let title = words(s);
    let set = tokens(&title).collect::<std::collections::HashSet<_>>();
    let similarity = id
        .titles
        .iter()
        .map(|name| {
            let wanted = words(name);
            tokens(&wanted).filter(|w| set.contains(w)).count() as f64
                / tokens(&wanted).count().max(1) as f64
        })
        .fold(0., f64::max);
    let mut score = (similarity * 70.).round() as i32;
    let mut reasons = vec![];
    if similarity >= 0.8 {
        reasons.push("title_match")
    }
    if similarity < 0.6 {
        score -= 75;
        reasons.push("title_mismatch")
    }
    let years = re!(r"(?-u:\b(?:19|20)\d{2}\b)");
    let mut found: Vec<u64> = years
        .find_iter(s)
        .filter(|y| {
            !id.titles
                .iter()
                .any(|n| years.find_iter(n).any(|v| v.as_str() == y.as_str()))
        })
        .map(|y| y.as_str().parse().unwrap())
        .collect();
    if let Some(y) = r.year {
        found = vec![y]
    }
    if let Some(y) = id.year
        && !found.is_empty()
    {
        if found.contains(&y) {
            score += 18;
            reasons.push("year_match")
        } else if id.kind == "movie" {
            score -= 25;
            reasons.push("year_mismatch")
        }
    }
    let pair=re!(r"(?-u:\b)S([0-9]{1,2})\s*E([0-9]{1,3})(?:\s*[-–]\s*(?:(?:S([0-9]{1,2})\s*)?E)?([0-9]{1,3}))?(?-u:\b)").captures(s);
    let series = re!(r"(?-u:\b)(?:S|season\s*)([0-9]{1,2})(?:\s*[-–]\s*S?([0-9]{1,2}))?(?-u:\b)")
        .captures(s)
        .or_else(|| {
            re!(r"сезон(?:ы)?\s*[:-]?\s*([0-9]{1,2})(?:\s*[-–]\s*([0-9]{1,2}))?").captures(s)
        })
        .or_else(|| re!(r"(?-u:\b)([0-9]{1,2})(?:\s*[-–]\s*([0-9]{1,2}))?\s*сезон").captures(s));
    let num = |c: &Option<regex::Captures<'_>>, i| c.as_ref()?.get(i)?.as_str().parse::<u64>().ok();
    let season = num(&pair, 1)
        .or(num(&series, 1))
        .or_else(|| (r.seasons.len() == 1).then(|| r.seasons[0]));
    let episode = num(&pair, 2);
    if id.kind == "movie" && (season.is_some() || r.kind == Some("tv"))
        || id.kind == "tv" && r.kind == Some("movie")
    {
        score -= 35;
        reasons.push("type_mismatch")
    }
    if let Some(target) = id.season
        && (season.is_some() || !r.seasons.is_empty())
    {
        let hit = if r.seasons.is_empty() {
            season.is_some_and(|n| (n..=num(&series, 2).unwrap_or(n).max(n)).contains(&target))
        } else {
            r.seasons.contains(&target)
        };
        if hit {
            score += 14;
            reasons.push("season_match")
        } else {
            score -= 60;
            reasons.push("season_mismatch")
        }
    }
    if let (Some(target), Some(n)) = (id.episode, episode) {
        let end = num(&pair, 4)
            .filter(|_| num(&pair, 3).or(season) == season)
            .unwrap_or(n);
        if (n..=end.max(n)).contains(&target) {
            score += 12;
            reasons.push("episode_match")
        } else {
            score -= 45;
            reasons.push("episode_mismatch")
        }
    }
    let height = r.height.or_else(|| {
        let m = re!(r"(?-u:\b(?:(4320|2160|1440|1080|720|576|480|360)[pi]|8k|4k|uhd|fhd)\b)")
            .captures(s)?;
        Some(match m[0].to_ascii_lowercase().as_str() {
            "8k" => 4320,
            "4k" | "uhd" => 2160,
            "fhd" => 1080,
            _ => m[1].parse().ok()?,
        })
    });
    let mut technical = s.clone();
    for name in names {
        technical = name.replace_all(&technical, " ").into_owned()
    }
    let low = re!(r"(?-u:\b(HDCAM|CAMRip|CAM|HDTS|TELESYNC|TS|TELECINE|TC|WORKPRINT)\b)")
        .find(&technical);
    let sources = re!(
        r"(?-u:\b(BD[- .]?Remux|BDRip|Blu[- ]?Ray|Remux|HDRip|WEB[- .]?DL(?:Rip)?|WEBRip|HDTV|DVD[- .]?Rip)\b)"
    );
    let quality = low.or_else(|| sources.find(&technical)).map(|m| {
        let q = m.as_str().to_uppercase().replace([' ', '.', '-'], "");
        if q == "WEBDL" { "WEB-DL".into() } else { q }
    });
    if low.is_some() {
        score -= 100;
        reasons.push("low_quality")
    } else {
        score += match quality.as_deref().unwrap_or("") {
            "BDREMUX" | "REMUX" | "BLURAY" => 20,
            "WEB-DL" => 18,
            "BDRIP" => 16,
            "WEBRIP" => 10,
            "WEBDLRIP" => 7,
            "HDTV" => 5,
            "HDRIP" => 2,
            _ => 0,
        };
        score += match height.unwrap_or(0) {
            2160.. => 20,
            1440.. => 23,
            1080.. => 25,
            720.. => 5,
            0 => -5,
            _ => -25,
        };
        if quality.is_some() || height.is_some() {
            reasons.push("quality_label")
        }
    }
    let tags = format!("{s} {}", r.voices);
    let voice =
        re!(r"(?:^|[^\pL\pN])(DUB|MVO|DVO|AVO|VO|МВО|ДВО|АВО|Лицензия|Дубляж)(?:$|[^\pL\pN])")
            .captures(&tags)
            .map(|c| {
                if c[1].to_lowercase() == "лицензия" {
                    "Лицензия".into()
                } else {
                    c[1].to_uppercase()
                }
            });
    let studios = re!(
        r"(?:^|[^\pL\pN])(Кубик в Кубе|LostFilm|NewStudio|HDRezka(?: Studio)?|AniLibria|AniDub|Red Head Sound|Bravo Records Georgia|Kubik|RuDub|Jaskier|NewComers|TVShows|WinMedia|Ю(?:рий|\.) Сербин)(?:$|[^\pL\pN])"
    );
    let studio = studios.captures(&tags).map(|c| c[1].to_owned());
    let subs = re!(r"rus(?:sian)?[ ._-]?sub|рус(?:ские)?[ ._-]?субтитры").is_match(s);
    if voice.is_some() {
        score += 8;
        reasons.push("russian_voice_claim")
    }
    if studio.is_some() {
        score += 3;
        reasons.push("studio_claim")
    }
    if subs {
        reasons.push("russian_subtitles_claim")
    }
    if let Some(n) = r.seeders {
        score += (((n + 1) as f64).log2() * 2.).round().min(24.) as i32;
        reasons.push("seeders")
    }
    if id.kind == "movie" && r.size > 15 << 30 {
        score -= ((r.size as f64 / (15u64 << 30) as f64).log2() * 8.)
            .round()
            .min(18.) as i32;
        reasons.push("large_size")
    }
    let age = r
        .published
        .map(|p| time::OffsetDateTime::now_utc() - p)
        .filter(|d| !d.is_negative())
        .map(|d| d.whole_days());
    if age.is_some_and(|a| a < 30) {
        score += 3;
        reasons.push("recent")
    }
    if re!(r"(?-u:\b(password|sample|trailer|fake)\b)").is_match(&title) {
        score -= 50;
        reasons.push("suspicious_title")
    }
    json!({
        "score":score, "reasons":reasons, "quality":quality,
        "resolution":height.map(|h|format!("{h}p")), "voice":voice, "studio":studio,
        "russianSubtitles":subs, "season":season, "episode":episode, "ageDays":age
    })
}
