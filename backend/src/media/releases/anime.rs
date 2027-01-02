use super::*;
use std::cmp::Ordering;
use time::format_description::well_known::Rfc3339;

fn season(day: Date) -> String {
    let d = day + time::Duration::days(9);
    let name = ["winter", "spring", "summer", "fall"][(d.month() as usize - 1) / 3];
    format!("{name}_{}", d.year())
}
pub(super) fn date(value: &Value) -> Option<String> {
    let mut result = value["year"].as_u64()?.to_string();
    for k in ["month", "day"] {
        let Some(n) = value[k].as_u64().filter(|n| *n > 0) else {
            break;
        };
        result.push_str(&format!("-{n:02}"));
    }
    Some(result)
}
fn schedule(item: &Value) -> Option<(String, i64)> {
    if let Some(s) = text(&item["nextEpisodeAt"]) {
        let at = OffsetDateTime::parse(s, &Rfc3339).ok()?;
        Some((moscow(at).to_string(), at.unix_timestamp()))
    } else {
        Some((
            text(&item["releaseDate"]).filter(|d| d.len() == 10)?.into(),
            0,
        ))
    }
}
pub(super) fn compare(period: &str, a: &Value, b: &Value) -> Ordering {
    let x = text(&a["releaseDate"]).unwrap_or_default();
    let y = text(&b["releaseDate"]).unwrap_or_default();
    let score = |v: &Value| v["rating"]["value"].as_f64().unwrap_or_default();
    match period {
        "recent" => score(b).total_cmp(&score(a)).then_with(|| y.cmp(x)),
        "schedule" => schedule(a).cmp(&schedule(b)),
        _ if x.starts_with(y) || y.starts_with(x) => y.len().cmp(&x.len()),
        _ => x.cmp(y),
    }
}
fn query(period: &str, day: Date, page: usize) -> String {
    let y = day.year();
    let paging = format!("page: {page}, limit: 50, censored: true");
    let formats = r#"order: popularity, kind: "tv,movie""#;
    let args = format!("{paging}, {formats}");
    let fields =
        "id name russian score kind status airedOn { year month day } poster { main2xUrl mainUrl }";
    match period {
        "upcoming" => format!(
            r#"query {{ animes({args}, status: "anons", season: "{y}_{}") {{ {fields} }} }}"#,
            y + 1
        ),
        "recent" => format!(
            r#"query {{
 animes({args}, status: "released", score: 6, season: "{y}") {{ {fields} }}
 ongoing: animes({args}, status: "ongoing", score: 6, season: "{y}") {{ {fields} }} }}"#
        ),
        _ => {
            let first = season(day - time::Duration::days(30));
            let last = season(day + time::Duration::days(30));
            let seasons = if first == last {
                first
            } else {
                format!("{first},{last}")
            };
            let args = format!(r#"{paging}, season: "{seasons}""#);
            format!(
                r#"query {{
 animes({args}, {formats}, status: "ongoing") {{ {fields} nextEpisodeAt }}
 premieres: animes({args}, {formats}, status: "anons") {{ {fields} nextEpisodeAt }}
 movies: animes({args}, order: aired_on, kind: "movie", status: "released") {{ {fields} nextEpisodeAt }} }}"#
            )
        }
    }
}
impl App {
    pub(super) async fn anime(&self, t: Target, day: Date, page: usize) -> Result<Batch, ()> {
        let url = Url::parse("https://shikimori.io/api/graphql").unwrap();
        let v = self
            .service
            .transport
            .provider_json(
                "shikimori-graphql",
                url,
                Some(json!({"query":query(t.1,day,page)})),
                Duration::from_secs(10),
            )
            .await?;
        if !list(&v["errors"]).is_empty() || !v["data"]["animes"].is_array() {
            return Err(());
        }
        let mut batch = Batch::default();
        let mut unique = IndexMap::new();
        for key in ["ongoing", "animes", "premieres", "movies"] {
            let group = list(&v["data"][key]);
            batch.more |= group.len() == 50;
            for row in group {
                if let Some(id) = text(&row["id"]).filter(|s| s.parse::<u64>().is_ok_and(|n| n > 0))
                {
                    unique.insert(id, row);
                }
            }
        }
        let today = day.to_string();
        let end = (day + time::Duration::days(30)).to_string();
        let since = (day - time::Duration::days(90)).to_string();
        for (id, i) in unique {
            let Some(title) = text(&i["russian"]).filter(|s| russian(s)) else {
                continue;
            };
            if i["kind"] != "tv" && i["kind"] != "movie" {
                continue;
            }
            let ongoing = i["status"] == "ongoing";
            let episode = t.1 == "schedule" && ongoing && i["kind"] == "tv";
            let next = episode.then(|| text(&i["nextEpisodeAt"])).flatten();
            if episode && next.is_none() {
                continue;
            }
            let release = date(&i["airedOn"]);
            let d = release.as_deref().unwrap_or_default();
            let score = i["score"]
                .as_f64()
                .or_else(|| text(&i["score"])?.parse().ok())
                .unwrap_or_default();
            if t.1 == "recent"
                && (score < 6.5
                    || i["airedOn"]["year"] != day.year()
                    || d.is_empty()
                    || d > today.as_str()
                    || (!ongoing && d < since.as_str()))
            {
                continue;
            }
            if t.1 == "upcoming" && d < today.get(..d.len()).unwrap_or(&today) {
                continue;
            }
            let poster = text(&i["poster"]["main2xUrl"]).or_else(|| text(&i["poster"]["mainUrl"]));
            let card = json!({
                "mediaRef": "", "slug": "", "type": "anime","title":title,
                "originalTitle": text(&i["name"]),
                "genres": [],"year":i["airedOn"]["year"].as_u64(),"releaseDate":release,"nextEpisodeAt":next,
                "poster": self.image(poster),
                "rating": (score>0.&&score<=10.).then(||json!({"value":score,"scale":10}))
            });
            if t.1 == "schedule"
                && !schedule(&card).is_some_and(|(date, _)| date >= today && date <= end)
            {
                continue;
            }
            batch.items.push(Candidate {
                card,
                namespace: "shikimori",
                id: id.into(),
                popularity: 0.,
            });
        }
        Ok(batch)
    }
}
