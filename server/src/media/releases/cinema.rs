use super::*;
use futures_util::future::{join_all, try_join_all};
use time::{Duration as Days, Month};
use tokio::time::timeout_at;

const ANIMATION: [u64; 6] = [6513, 210024, 249004, 297442, 362680, 362683];
fn months_before(day: Date, n: i32) -> Date {
    let index = day.year() * 12 + day.month() as i32 - 1 - n;
    let month = Month::try_from((index % 12 + 1) as u8).unwrap();
    let year = index / 12;
    Date::from_calendar_date(year, month, day.day().min(month.length(year))).unwrap()
}
struct Window {
    from: String,
    through: String,
    month: String,
    band: Band,
}
impl Window {
    fn new(t: Target, day: Date, band: Band) -> Self {
        let (from, to) = match t.1 {
            "schedule" => (day, day + Days::days(30)),
            "upcoming" => (day + Days::DAY, day + Days::days(180)),
            _ if t.0 == "movie" => (months_before(day, 12), day),
            _ => (day - Days::days(90), day),
        };
        Self {
            from: from.to_string(),
            through: to.to_string(),
            month: months_before(day, 1).to_string(),
            band,
        }
    }
    fn includes(&self, date: &str) -> bool {
        date >= self.from.as_str() && date <= self.through.as_str()
    }
    fn in_band(&self, date: &str) -> bool {
        self.band == Band::All || (date >= self.month.as_str()) == (self.band == Band::Month)
    }
    fn params(&self, t: Target, day: Date, first: bool, page: usize) -> Vec<(String, String)> {
        let movie = t.0 == "movie";
        let field = if movie {
            "primary_release_date"
        } else if first {
            "first_air_date"
        } else {
            "air_date"
        };
        let mut params = Vec::new();
        let mut add = |k: &str, v: &str| params.push((k.to_owned(), v.to_owned()));
        add("page", &page.to_string());
        add("include_adult", "false");
        add(
            "sort_by",
            if t.1 == "recent" {
                "vote_average.desc"
            } else {
                "popularity.desc"
            },
        );
        add(
            &format!("{field}.gte"),
            if self.band == Band::Month {
                &self.month
            } else {
                &self.from
            },
        );
        let end = if movie && self.band == Band::Older {
            (months_before(day, 1) - Days::DAY).to_string()
        } else {
            self.through.clone()
        };
        add(&format!("{field}.lte"), &end);
        if t.1 == "recent" {
            add("vote_average.gte", "6.5");
            add("vote_count.gte", if movie { "30" } else { "50" });
        } else if t.1 == "schedule" {
            add("vote_count.gte", "20");
        }
        add(
            "without_genres",
            if movie {
                "16"
            } else {
                "16|10763|10764|10766|10767"
            },
        );
        if !movie {
            if t.1 != "upcoming" {
                add(
                    "without_keywords",
                    &ANIMATION.map(|n| n.to_string()).join("|"),
                );
            }
            if !first && t.1 != "schedule" {
                add("first_air_date.lte", &day.to_string());
            }
        }
        params
    }
    fn premiere<'a>(
        &self,
        first: Option<&'a str>,
        details: &'a Value,
        upcoming: bool,
    ) -> Option<(u64, &'a str)> {
        let mut dates = IndexMap::new();
        if let Some(d) = first.filter(|s| valid_date(s)) {
            dates.insert(1, d);
        }
        let next = &details["next_episode_to_air"];
        let episodes = [&details["last_episode_to_air"], next];
        for s in list(&details["seasons"])
            .iter()
            .chain(episodes.into_iter().filter(|e| e["episode_number"] == 1))
        {
            if let Some(n) = s["season_number"].as_u64().filter(|n| *n > 0)
                && let Some(d) = text(&s["air_date"]).filter(|d| valid_date(d))
            {
                dates.insert(n, d);
            }
        }
        dates
            .into_iter()
            .filter(|(n, d)| {
                self.includes(d)
                    || (!upcoming
                        && *d < self.from.as_str()
                        && next["season_number"] == *n
                        && text(&next["air_date"])
                            .is_some_and(|s| valid_date(s) && s >= self.through.as_str()))
            })
            .min_by(|a, b| if upcoming { a.1.cmp(b.1) } else { b.1.cmp(a.1) })
    }
    fn episode<'a>(&self, d: &'a Value) -> Option<&'a str> {
        let last = &d["last_episode_to_air"];
        let ep = if last["air_date"] == self.from {
            last
        } else {
            &d["next_episode_to_air"]
        };
        let date = text(&ep["air_date"])?;
        let count = list(&d["seasons"])
            .iter()
            .find(|s| s["season_number"] == ep["season_number"])
            .and_then(|s| s["episode_count"].as_u64())
            .unwrap_or_default();
        (valid_date(date)
            && self.includes(date)
            && count.max(ep["episode_number"].as_u64().unwrap_or_default()) <= 52)
            .then_some(date)
    }
}
#[cfg(feature = "contract-notifications")]
pub(super) fn next_premiere(d: &Value, day: Date) -> Option<(u64, &str)> {
    let mut w = Window::new(Target("series", "upcoming"), day, Band::All);
    w.from = day.to_string();
    w.through = (day + Days::days(365)).to_string();
    w.premiere(text(&d["first_air_date"]), d, true)
}
fn valid_date(s: &str) -> bool {
    s.len() == 10
        && s.bytes().enumerate().all(|(i, b)| {
            if i == 4 || i == 7 {
                b == b'-'
            } else {
                b.is_ascii_digit()
            }
        })
}
fn excluded(d: &Value, keywords: bool) -> bool {
    let genre = |n: u64| list(&d["genres"]).iter().any(|g| g["id"] == n);
    let keyword = |ids: &[u64]| {
        list(&d["keywords"]["results"])
            .iter()
            .any(|k| k["id"].as_u64().is_some_and(|n| ids.contains(&n)))
    };
    genre(16)
        || keywords && (keyword(&ANIMATION) || genre(10762) && keyword(&[6300, 165493, 303628]))
}
fn popularity(i: &Value) -> f64 {
    i["popularity"].as_f64().unwrap_or_default()
}
fn title(i: &Value) -> Option<&str> {
    text(&i["title"])
        .or_else(|| text(&i["name"]))
        .filter(|s| russian(s))
}
impl App {
    pub(super) async fn films(
        &self,
        t: Target,
        day: Date,
        band: Band,
        page: usize,
    ) -> Result<Batch, ()> {
        let window = Window::new(t, day, band);
        let movie = t.0 == "movie";
        let schedule = t.1 == "schedule";
        let upcoming = t.1 == "upcoming";
        let keywords = !movie && !upcoming;
        let path = feeds::cinema(t.0);
        let net = &self.service.transport;
        let discover = |params: Vec<(String, String)>| async move {
            let pairs: Vec<_> = params
                .iter()
                .map(|(k, v): &(String, String)| (k.as_str(), v.as_str()))
                .collect();
            net.tmdb(&format!("discover/{path}"), &pairs, 10).await
        };
        let pages = try_join_all(
            [false, true]
                .into_iter()
                .take(if upcoming && !movie { 2 } else { 1 })
                .map(|first| discover(window.params(t, day, first, page))),
        )
        .await?;
        let popular =
            |i: &Value| t.1 == "recent" || popularity(i) >= if schedule { 20. } else { 5. };
        let mut batch = Batch::default();
        let mut candidates = vec![];
        for result in &pages {
            let rows = result["results"].as_array().ok_or(())?;
            batch.more |= result["total_pages"].as_u64().unwrap_or_default() > page as u64
                && rows.last().is_some_and(popular);
            for i in rows {
                let (Some(n), Some(title)) = (id(i), title(i)) else {
                    continue;
                };
                if list(&i["genre_ids"]).iter().any(|g| g == 16)
                    || !popular(i)
                    || schedule && i["vote_count"].as_u64().unwrap_or_default() < 20
                {
                    continue;
                }
                if movie
                    && !text(&i["release_date"])
                        .is_some_and(|s| valid_date(s) && window.includes(s) && window.in_band(s))
                {
                    continue;
                }
                candidates.push((i, n, title));
            }
        }
        let deadline = Instant::now() + Duration::from_secs(12);
        let append = if keywords {
            "external_ids,keywords"
        } else {
            "external_ids"
        };
        for group in candidates.chunks(if movie && !upcoming { 3 } else { 6 }) {
            let details = join_all(group.iter().map(|(_, n, _)| async move {
                timeout_at(
                    deadline,
                    net.tmdb(
                        &format!("{path}/{n}"),
                        &[("append_to_response", append)],
                        12,
                    ),
                )
                .await
                .unwrap_or(Err(()))
            }))
            .await;
            for (&(i, n, title), result) in group.iter().zip(details) {
                batch.partial |= result.is_err();
                let d = result.unwrap_or_default();
                if excluded(&d, keywords) {
                    continue;
                }
                let date = text(&i["release_date"]).or_else(|| text(&i["first_air_date"]));
                let mut card = json!({
                    "mediaRef": "", "slug": "", "type": t.0,"title":title,
                    "originalTitle": text(&i["original_title"]).or_else(||text(&i["original_name"])),
                    "genres": [],"releaseDate":date,"year":date.and_then(year),
                    "poster": self.tmdb_poster(i),
                    "rating": i["vote_average"].as_f64().and_then(rating)
                });
                if schedule {
                    let Some(date) = window.episode(&d) else {
                        continue;
                    };
                    card["nextEpisodeAt"] = json!(date);
                } else if !movie {
                    let Some((season, date)) = window.premiere(date, &d, upcoming) else {
                        continue;
                    };
                    if !window.in_band(date) {
                        continue;
                    }
                    card["seasonNumber"] = json!(season);
                    card["releaseDate"] = json!(date);
                }
                let imdb = text(&d["imdb_id"]).or_else(|| text(&d["external_ids"]["imdb_id"]));
                let (namespace, id) =
                    imdb.map_or_else(|| ("tmdb", n.to_string()), |s| ("imdb", s.to_owned()));
                batch.items.push(Candidate {
                    card,
                    namespace,
                    id,
                    popularity: popularity(i),
                });
            }
        }
        Ok(batch)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn monthly_bands_are_disjoint_for_movies_and_include_returning_series() {
        let day = Date::from_calendar_date(2024, Month::March, 31).unwrap();
        let movie = Target("movie", "recent");
        let older = Window::new(movie, day, Band::Older);
        assert_eq!(older.month, "2024-02-29");
        assert!(
            older
                .params(movie, day, false, 1)
                .contains(&("primary_release_date.lte".into(), "2024-02-28".into()))
        );
        let tv = Window::new(Target("series", "recent"), day, Band::Older);
        let details = json!({"seasons":[{"season_number":2,"air_date":"2023-10-01"}],"next_episode_to_air":{"season_number":2,"episode_number":6,"air_date":"2024-04-01"}});
        assert_eq!(tv.premiere(None, &details, false), Some((2, "2023-10-01")));
    }
    #[test]
    fn puppets_require_kids_genre_and_season_cap_also_checks_episode() {
        let mut details = json!({"keywords":{"results":[{"id":6300}]}});
        assert!(!excluded(&details, true));
        details["genres"] = json!([{"id":10762}]);
        assert!(excluded(&details, true));
        let window = Window::new(
            Target("series", "schedule"),
            Date::from_calendar_date(2026, Month::January, 1).unwrap(),
            Band::All,
        );
        details["next_episode_to_air"] = json!({"air_date":"2026-01-31","episode_number":53});
        assert_eq!(window.episode(&details), None);
        details["next_episode_to_air"]["episode_number"] = json!(52);
        assert_eq!(window.episode(&details), Some("2026-01-31"));
    }
}
