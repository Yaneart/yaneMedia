// Country filtering is a host operation. Apply the public offset after local filtering.
use super::*;
use futures_util::future::try_join_all;
use media_engine::{Candidate, Fields, Rating};
use std::{sync::LazyLock, time::Duration};

const MOVIE: &[(&str, u32)] = &[
    ("Adventure", 12),
    ("Fantasy", 14),
    ("Animation", 16),
    ("Drama", 18),
    ("Horror", 27),
    ("Action", 28),
    ("Comedy", 35),
    ("History", 36),
    ("Western", 37),
    ("Thriller", 53),
    ("Crime", 80),
    ("Documentary", 99),
    ("Sci-Fi", 878),
    ("Mystery", 9648),
    ("Romance", 10749),
    ("Family", 10751),
    ("War", 10752),
];
const SERIES: &[(&str, u32)] = &[
    ("Animation", 16),
    ("Drama", 18),
    ("Comedy", 35),
    ("Western", 37),
    ("Crime", 80),
    ("Documentary", 99),
    ("Mystery", 9648),
    ("Family", 10751),
    ("Action", 10759),
    ("Adventure", 10759),
    ("Fantasy", 10765),
    ("Sci-Fi", 10765),
    ("Reality-TV", 10764),
    ("Talk-Show", 10767),
    ("War", 10768),
];
const KEYWORDS: &[(&str, u32)] = &[
    ("Biography", 5565),
    ("Game-Show", 4325),
    ("History", 282633),
    ("Horror", 315058),
    ("Romance", 9840),
    ("Sport", 6075),
    ("Thriller", 316362),
];
const ANI: &str = r"query ($page: Int!, $size: Int!, $country: CountryCode!, $search: String, $year: String, $genre: String, $score: Int, $ids: [Int]) {
        Page(page: $page, perPage: $size) {
          pageInfo { hasNextPage }
          media(type: ANIME, countryOfOrigin: $country, search: $search, startDate_like: $year,
            genre: $genre, averageScore_greater: $score, idMal_in: $ids, isAdult: false,
            sort: SORT) {
              id idMal countryOfOrigin title { romaji english native } startDate { year } averageScore
              genres coverImage { large } bannerImage
          }
        }
      }";
const SHIKI: &str = r"query ($search: String, $page: Int, $ids: String, $limit: Int!) {
        animes(search: $search, page: $page, ids: $ids, limit: $limit, censored: true) { id malId russian }
      }";
fn text(v: &Value) -> Option<String> {
    v.as_str().filter(|s| !s.is_empty()).map(String::from)
}
fn id(v: &Value) -> Option<String> {
    let s = if let Some(n) = v.as_u64() {
        n.to_string()
    } else {
        text(v)?
    };
    s.parse::<u64>()
        .ok()
        .filter(|n| *n > 0)
        .map(|n| n.to_string())
}
fn rating(v: &Value, max: f64, source: &'static str) -> Vec<Rating> {
    v.as_f64()
        .filter(|n| *n > 0.)
        .map(|value| Rating {
            value,
            max,
            source,
            votes: None,
        })
        .into_iter()
        .collect()
}
fn card(
    kind: MediaType,
    title: String,
    original_title: Option<String>,
    year: Option<u16>,
    ids: ExternalIds,
    fields: Fields,
) -> Metadata {
    Metadata {
        item: Candidate {
            provider: String::new(),
            id: String::new(),
            r#type: kind,
            title,
            original_title,
            year,
            ids,
            alternative_titles: vec![],
        },
        fields,
        sources: vec![],
        origins: Value::Null,
    }
}
fn list(v: &Value) -> &[Value] {
    v.as_array().map_or(&[], Vec::as_slice)
}
impl Transport {
    pub(super) async fn country_json(
        &self,
        source: &'static str,
        url: Url,
        body: Option<Value>,
    ) -> Result<Value, ()> {
        self.provider_json(source, url, body, Duration::from_secs(5))
            .await
    }
    pub(super) async fn provider_json(
        &self,
        source: &'static str,
        url: Url,
        body: Option<Value>,
        timeout: Duration,
    ) -> Result<Value, ()> {
        if source == "tmdb-official" && self.tmdb.is_empty() {
            return Err(());
        }
        let mut req = self
            .prepare(IdentityRequest {
                source,
                url: url.into(),
                body,
                user_agent: Some("yaneMedia"),
                max_bytes: 4 * 1024 * 1024,
            })
            .map_err(|_| ())?;
        req.optional = false;
        if source == "shikimori-graphql" && self.agent.is_empty() {
            req.headers
                .insert(USER_AGENT, HeaderValue::from_static("yaneMedia"));
        }
        let reply = tokio::time::timeout(timeout, self.network.fetch(req))
            .await
            .map_err(|_| ())?
            .map_err(|_| ())?;
        serde_json::from_slice(&reply.bytes).map_err(|_| ())
    }
    async fn graphql(&self, query: &str, mut vars: Value) -> Result<Value, ()> {
        vars.as_object_mut().unwrap().retain(|_, v| !v.is_null());
        let (source, url) = if query == SHIKI {
            ("shikimori-graphql", "https://shikimori.io/api/graphql")
        } else {
            ("anilist", "https://graphql.anilist.co")
        };
        let mut r = self
            .country_json(
                source,
                Url::parse(url).unwrap(),
                Some(json!({"query":query,"variables":vars})),
            )
            .await?;
        if r["data"].is_null() || !list(&r["errors"]).is_empty() {
            return Err(());
        }
        Ok(r["data"].take())
    }
    pub(super) async fn country(&self, q: SearchQuery, code: &str) -> Result<Vec<Metadata>, ()> {
        let end = q.offset + q.limit.unwrap_or(50);
        if end <= q.offset {
            return Ok(vec![]);
        }
        let kind = q.r#type.ok_or(())?;
        if kind == MediaType::Anime {
            return self.anime(&q, code, end).await;
        }
        let movie = kind == MediaType::Movie;
        let (path, genres) = if movie {
            ("movie", MOVIE)
        } else {
            ("tv", SERIES)
        };
        let find = |pairs: &[(&str, u32)]| {
            pairs
                .iter()
                .find(|(name, _)| Some(*name) == q.genre.as_deref())
                .map(|(_, n)| *n)
        };
        let genre = find(genres);
        let keyword = if genre.is_none() {
            find(KEYWORDS)
        } else {
            None
        };
        if q.genre.is_some() && genre.is_none() && keyword.is_none() {
            return Ok(vec![]);
        }
        let search = q.title.is_some();
        let action = if search { "search" } else { "discover" };
        let mut base =
            Url::parse(&format!("https://api.themoviedb.org/3/{action}/{path}")).unwrap();
        {
            let mut p = base.query_pairs_mut();
            p.append_pair("include_adult", "false")
                .append_pair("language", "ru-RU");
            if let Some(y) = q.year {
                p.append_pair(
                    if movie {
                        "primary_release_year"
                    } else {
                        "first_air_date_year"
                    },
                    &y.to_string(),
                );
            }
            if let Some(title) = &q.title {
                p.append_pair("query", title);
            } else {
                p.append_pair("with_origin_country", code)
                    .append_pair("sort_by", "popularity.desc");
                if let Some(g) = genre {
                    p.append_pair("with_genres", &g.to_string());
                }
                if let Some(k) = keyword {
                    p.append_pair("with_keywords", &k.to_string());
                }
                if let Some(n) = q.minimum_rating {
                    p.append_pair("vote_average.gte", &n.to_string());
                }
            }
        }
        let skip = if search { 0 } else { q.offset / 20 * 20 };
        let mut rows = vec![];
        for page in skip / 20 + 1..=13 {
            let mut url = base.clone();
            url.query_pairs_mut().append_pair("page", &page.to_string());
            let r = self.country_json("tmdb-official", url, None).await?;
            let items = r["results"].as_array().ok_or(())?;
            if items.len() > 20 {
                return Err(());
            }
            let checks = items.iter().map(|v| async {
                if !search {
                    return Ok::<_, ()>(true);
                }
                let origins = list(&v["origin_country"]);
                if genre.is_some_and(|n| !list(&v["genre_ids"]).contains(&json!(n)))
                    || v["vote_average"].as_f64().unwrap_or_default()
                        < q.minimum_rating.unwrap_or_default()
                    || !origins.is_empty() && !origins.contains(&json!(code))
                {
                    return Ok(false);
                }
                if !origins.is_empty() && keyword.is_none() {
                    return Ok(true);
                }
                let id = id(&v["id"]).ok_or(())?;
                let mut url = Url::parse(&format!(
                    "https://api.themoviedb.org/3/{path}/{id}?language=ru-RU"
                ))
                .unwrap();
                if keyword.is_some() {
                    url.query_pairs_mut()
                        .append_pair("append_to_response", "keywords");
                }
                let d = self.country_json("tmdb-official", url, None).await?;
                let countries = list(&d["origin_country"]);
                let matched = !origins.is_empty()
                    || if countries.is_empty() {
                        list(&d["production_countries"])
                            .iter()
                            .any(|c| c["iso_3166_1"] == code)
                    } else {
                        countries.contains(&json!(code))
                    };
                let keys = &d["keywords"];
                Ok(matched
                    && keyword.is_none_or(|k| {
                        keys["keywords"]
                            .as_array()
                            .or(keys["results"].as_array())
                            .is_some_and(|a| a.iter().any(|v| v["id"] == k))
                    }))
            });
            let matches = try_join_all(checks).await?;
            rows.extend(
                items
                    .iter()
                    .zip(matches)
                    .filter(|(_, ok)| *ok)
                    .map(|(v, _)| v.clone()),
            );
            if rows.len() >= end - skip || page as u64 >= r["total_pages"].as_u64().unwrap_or(1) {
                break;
            }
        }
        let image = |v: &Value| {
            text(v)
                .filter(|s| s.starts_with('/'))
                .map(|p| format!("https://image.tmdb.org/t/p/original{p}"))
        };
        Ok(rows
            .iter()
            .take(end - skip)
            .skip(q.offset - skip)
            .filter_map(|v| {
                let names = genres
                    .iter()
                    .filter(|(_, n)| list(&v["genre_ids"]).contains(&json!(n)))
                    .map(|(name, _)| name.to_string())
                    .chain(q.genre.clone())
                    .collect();
                let year = v[if movie {
                    "release_date"
                } else {
                    "first_air_date"
                }]
                .as_str()
                .and_then(|s| s.get(..4))
                .and_then(|s| s.parse().ok())
                .filter(|n| *n != 0);
                Some(card(
                    kind,
                    text(&v[if movie { "title" } else { "name" }])?,
                    text(
                        &v[if movie {
                            "original_title"
                        } else {
                            "original_name"
                        }],
                    ),
                    year,
                    ExternalIds::from([(Namespace::Tmdb, id(&v["id"])?)]),
                    Fields {
                        description: text(&v["overview"]),
                        genres: names,
                        poster: image(&v["poster_path"]),
                        backdrop: image(&v["backdrop_path"]),
                        ratings: rating(&v["vote_average"], 10., "tmdb"),
                        ..Default::default()
                    },
                ))
            })
            .collect())
    }
    async fn anime(&self, q: &SearchQuery, code: &str, end: usize) -> Result<Vec<Metadata>, ()> {
        static CYRILLIC: LazyLock<regex::Regex> =
            LazyLock::new(|| regex::Regex::new(r"\p{Cyrillic}").unwrap());
        let russian = q.title.as_ref().is_some_and(|s| CYRILLIC.is_match(s));
        let skip = if russian { 0 } else { q.offset / 50 * 50 };
        let mut rows = vec![];
        let mut localized = vec![];
        for page in skip / 50 + 1..=5 {
            let mut ids = None;
            if russian {
                let r = self
                    .graphql(SHIKI, json!({"search":q.title,"page":page,"limit":50}))
                    .await?;
                localized = r["animes"].as_array().ok_or(())?.clone();
                let mal: Vec<_> = localized
                    .iter()
                    .filter_map(|v| id(&v["malId"])?.parse::<i32>().ok())
                    .collect();
                if mal.is_empty() {
                    if localized.len() == 50 {
                        continue;
                    }
                    break;
                }
                ids = Some(mal);
            }
            let title = q.title.as_ref().filter(|_| !russian);
            let query = ANI.replace(
                "SORT",
                if title.is_some() {
                    "[SEARCH_MATCH, POPULARITY_DESC]"
                } else {
                    "[POPULARITY_DESC, ID]"
                },
            );
            let vars = json!({
                "page": if russian { 1 } else { page }, "size": 50, "country": code,
                "search": title, "ids": ids, "year": q.year.map(|n| format!("{n}%")),
                "genre": q.genre, "score": q.minimum_rating.map(|n| (n * 10.).ceil() as i32 - 1)
            });
            let data = self.graphql(&query, vars).await?;
            let results = data["Page"]["media"]
                .as_array()
                .ok_or(())?
                .iter()
                .filter(|v| v["countryOfOrigin"] == code);
            if russian {
                for s in &localized {
                    if let Some(mal) = id(&s["malId"])
                        && let Some(v) = results
                            .clone()
                            .find(|v| id(&v["idMal"]).as_ref() == Some(&mal))
                    {
                        rows.push((v.clone(), s.clone()));
                    }
                }
                if localized.len() != 50 {
                    break;
                }
            } else {
                rows.extend(results.map(|v| (v.clone(), Value::Null)));
                if data["Page"]["pageInfo"]["hasNextPage"] != true {
                    break;
                }
            }
            if rows.len() >= end - skip {
                break;
            }
        }
        let rows: Vec<_> = rows
            .into_iter()
            .take(end - skip)
            .skip(q.offset - skip)
            .collect();
        if !russian {
            let ids: Vec<_> = rows.iter().filter_map(|(v, _)| id(&v["idMal"])).collect();
            if !ids.is_empty()
                && let Ok(r) = self
                    .graphql(SHIKI, json!({"ids":ids.join(","),"limit":50}))
                    .await
            {
                localized = list(&r["animes"]).to_vec()
            }
        }
        Ok(rows
            .into_iter()
            .filter_map(|(v, mut s)| {
                let ani = id(&v["id"])?;
                let mut ids = ExternalIds::from([(Namespace::AniList, ani.clone())]);
                if let Some(mal) = id(&v["idMal"]) {
                    if !russian
                        && let Some(found) = localized
                            .iter()
                            .find(|s| id(&s["malId"]).as_ref() == Some(&mal))
                    {
                        s = found.clone()
                    }
                    ids.insert(Namespace::MyAnimeList, mal);
                }
                if let Some(shiki) = id(&s["id"]) {
                    ids.insert(Namespace::Shikimori, shiki);
                }
                let original = ["romaji", "english", "native"]
                    .iter()
                    .find_map(|k| text(&v["title"][*k]));
                let title = s["russian"]
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(String::from)
                    .or_else(|| original.clone())
                    .unwrap_or(ani);
                Some(card(
                    MediaType::Anime,
                    title,
                    original,
                    v["startDate"]["year"]
                        .as_u64()
                        .and_then(|n| n.try_into().ok()),
                    ids,
                    Fields {
                        poster: text(&v["coverImage"]["large"]),
                        backdrop: text(&v["bannerImage"]),
                        genres: list(&v["genres"]).iter().filter_map(text).collect(),
                        ratings: rating(&v["averageScore"], 100., "aniList"),
                        ..Default::default()
                    },
                ))
            })
            .collect())
    }
}
