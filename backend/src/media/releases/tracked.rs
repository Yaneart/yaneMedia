use super::*;
use time::format_description::well_known::Rfc3339;

pub(in crate::media) struct Release {
    pub title: String,
    pub poster: Option<String>,
    pub date: Date,
    pub season: Option<i32>,
    pub episode: Option<i32>,
}
fn day(s: &str) -> Option<Date> {
    let d = OffsetDateTime::parse(&format!("{s}T00:00:00Z"), &Rfc3339)
        .ok()?
        .date();
    (d.year() > 0 && d.to_string() == s).then_some(d)
}
fn positive(v: &Value) -> Option<i32> {
    i32::try_from(v.as_u64()?).ok().filter(|n| *n > 0)
}
fn cut(s: &str, n: usize) -> String {
    String::from_utf16_lossy(&s.encode_utf16().take(n).collect::<Vec<_>>()).replace('\0', "")
}
fn release(
    title: &str,
    poster: Option<Value>,
    date: Date,
    season: Option<i32>,
    episode: Option<i32>,
) -> Release {
    Release {
        title: cut(title, 320),
        poster: poster.and_then(|p| text(&p["url"]).map(|s| cut(s, 2048))),
        date,
        season,
        episode,
    }
}

impl App {
    pub(in crate::media) async fn tracked_tmdb(
        &self,
        movie: bool,
        tmdb: Option<&str>,
        imdb: Option<&str>,
    ) -> Result<Option<Release>, ()> {
        let net = &self.service.transport;
        if net.tmdb.is_empty() {
            return Ok(None);
        }
        let kind = if movie { "movie" } else { "tv" };
        let id = if let Some(id) = tmdb {
            id.to_owned()
        } else if let Some(imdb) = imdb {
            let result = net
                .tmdb(
                    &format!("find/{imdb}"),
                    &[("external_source", "imdb_id")],
                    10,
                )
                .await?;
            let [item] = list(&result[format!("{kind}_results")]) else {
                return Ok(None);
            };
            let Some(n) = id(item) else { return Ok(None) };
            n.to_string()
        } else {
            return Ok(None);
        };
        if !numeric(&id) {
            return Ok(None);
        }
        let item = net.tmdb(&format!("{kind}/{id}"), &[], 10).await?;
        let Some(title) = ["title", "name", "original_title", "original_name"]
            .iter()
            .find_map(|k| text(&item[k]))
        else {
            return Ok(None);
        };
        let poster = text(&item["poster_path"])
            .and_then(|s| s.strip_prefix('/'))
            .filter(|s| {
                !s.is_empty()
                    && s.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
            })
            .and_then(|_| self.tmdb_poster(&item));
        if movie {
            return Ok(text(&item["release_date"])
                .and_then(day)
                .map(|d| release(title, poster, d, None, None)));
        }
        let next = &item["next_episode_to_air"];
        if let (Some(d), Some(s), Some(e)) = (
            text(&next["air_date"]).and_then(day),
            positive(&next["season_number"]),
            positive(&next["episode_number"]),
        ) {
            return Ok(Some(release(title, poster, d, Some(s), Some(e))));
        }
        Ok(
            cinema::next_premiere(&item, moscow(now())).and_then(|(s, d)| {
                Some(release(
                    title,
                    poster,
                    day(d)?,
                    Some(s.try_into().ok()?),
                    Some(1),
                ))
            }),
        )
    }

    pub(in crate::media) async fn tracked_anime(
        &self,
        ids: &[&str],
    ) -> Result<HashMap<String, Release>, ()> {
        let mut out = HashMap::new();
        let mut seen = HashSet::new();
        let ids = ids
            .iter()
            .copied()
            .filter(|s| numeric(s) && seen.insert(*s))
            .collect::<Vec<_>>();
        if ids.is_empty() {
            return Ok(out);
        }
        let query = format!(
            r#"query {{ animes(ids: "{}", limit: {}, censored: true) {{
 id name russian kind status airedOn {{ year month day }} episodesAired nextEpisodeAt poster {{ main2xUrl mainUrl }}
 }} }}"#,
            ids.join(","),
            ids.len()
        );
        let v = self
            .service
            .transport
            .provider_json(
                "shikimori-graphql",
                Url::parse("https://shikimori.io/api/graphql").unwrap(),
                Some(json!({"query":query})),
                Duration::from_secs(10),
            )
            .await?;
        if !list(&v["errors"]).is_empty() {
            return Err(());
        }
        for item in v["data"]["animes"].as_array().ok_or(())? {
            if let (Some(id), Some(r)) = (text(&item["id"]), self.anime_release(item)) {
                out.insert(id.to_owned(), r);
            }
        }
        Ok(out)
    }
    fn anime_release(&self, item: &Value) -> Option<Release> {
        let title = text(&item["russian"]).or_else(|| text(&item["name"]))?;
        let poster = self
            .image(text(&item["poster"]["main2xUrl"]).or_else(|| text(&item["poster"]["mainUrl"])));
        let aired = || day(&anime::date(&item["airedOn"])?);
        if item["kind"] == "movie" {
            return Some(release(title, poster, aired()?, None, None));
        }
        let announced = item["status"] == "anons";
        if announced || item["status"] == "ongoing" {
            if let (Some(at), Some(e)) = (
                text(&item["nextEpisodeAt"]).and_then(|s| OffsetDateTime::parse(s, &Rfc3339).ok()),
                item["episodesAired"].as_u64(),
            ) {
                return Some(release(
                    title,
                    poster,
                    moscow(at),
                    None,
                    Some(i32::try_from(e).ok()?.checked_add(1)?),
                ));
            }
            if announced {
                return Some(release(title, poster, aired()?, None, Some(1)));
            }
        }
        None
    }
}
fn numeric(s: &str) -> bool {
    !s.is_empty() && !s.starts_with('0') && s.bytes().all(|b| b.is_ascii_digit())
}
