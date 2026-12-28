use super::*;
use axum::{
    extract::{Path, RawQuery, State},
    http::StatusCode,
    response::Response,
};
use catalog::http::{cache::data, response};
use futures_util::future::join_all;
use indexmap::IndexMap;
use std::{
    collections::HashSet,
    sync::{LazyLock, Mutex},
    time::Duration,
};
use tokio::{
    sync::OnceCell,
    time::{Instant, timeout},
};

const KIDS: Problem = Problem::Unavailable("Kids search is unavailable");
const RECS: Problem = Problem::Unavailable("Media recommendations are unavailable");

pub(super) fn text(v: &Value) -> Option<&str> {
    v.as_str().map(str::trim).filter(|s| !s.is_empty())
}
pub(super) fn list(v: &Value) -> &[Value] {
    v.as_array().map_or(&[], Vec::as_slice)
}
pub(super) fn id(item: &Value) -> Option<u64> {
    item["id"]
        .as_u64()
        .filter(|n| (1..=9_007_199_254_740_991).contains(n))
}
pub(super) fn year(date: &str) -> Option<i32> {
    date.get(..4)?.parse().ok().filter(|y| *y > 0)
}
pub(super) fn rating(score: f64) -> Option<Value> {
    (score > 0. && score <= 10.).then(|| json!({"value":(score*10.).round()/10.,"scale":10}))
}
pub(super) fn cinema(kind: &str) -> &'static str {
    if kind == "movie" { "movie" } else { "tv" }
}

impl Transport {
    pub(super) async fn tmdb(
        &self,
        path: &str,
        params: &[(&str, &str)],
        secs: u64,
    ) -> Result<Value, ()> {
        let mut url =
            Url::parse(&format!("https://api.themoviedb.org/3/{path}")).map_err(|_| ())?;
        url.query_pairs_mut()
            .extend_pairs(params)
            .append_pair("language", "ru-RU");
        self.provider_json("tmdb-official", url, None, Duration::from_secs(secs))
            .await
    }
    async fn find(&self, imdb: &str, path: &str) -> Result<Vec<Value>, ()> {
        let mut v = self
            .tmdb(
                &format!("find/{imdb}"),
                &[("external_source", "imdb_id")],
                5,
            )
            .await?;
        v.get_mut(format!("{path}_results"))
            .ok_or(())?
            .as_array_mut()
            .map(std::mem::take)
            .ok_or(())
    }
}

impl App {
    pub(super) fn tmdb_poster(&self, item: &Value) -> Option<Value> {
        let path = text(&item["poster_path"])?.strip_prefix('/')?;
        self.image(Some(&format!("https://image.tmdb.org/t/p/w500/{path}")))
    }
    // These sources supply a single alias, never evidence for a verified merge.
    pub(super) async fn register_card(
        &self,
        mut card: Value,
        namespace: &str,
        id: &str,
    ) -> Result<Value, RegistryError> {
        let input = registry::Registration {
            r#type: serde_json::from_value(card["type"].clone()).unwrap(),
            ids: [(namespace.into(), json!(id))].into_iter().collect(),
            title: card["title"].as_str().unwrap().into(),
            original_title: card["originalTitle"].as_str().map(String::from),
            year: card["year"].as_i64().map(|n| n as i32),
        };
        let work = registry::resolve_or_create(&self.pool, &input).await?;
        card["mediaRef"] = json!(work.route.media_ref);
        card["slug"] = json!(work.route.slug);
        Ok(dto::compact(card))
    }
}

fn approved(imdb: &str) -> bool {
    static MOVIES: LazyLock<HashSet<String>> = LazyLock::new(|| {
        let manifest: Value = serde_json::from_str(include_str!(
            "../../../backend/src/media/catalog/editorial-catalog.manifest.json"
        ))
        .unwrap();
        list(&manifest["kidsCollections"])
            .iter()
            .flat_map(|g| list(&g["mediaRefs"]))
            .filter_map(|s| s.as_str()?.strip_prefix("imdb:").map(String::from))
            .collect()
    });
    MOVIES.contains(imdb)
}
fn animation(i: &Value) -> bool {
    id(i).is_some()
        && list(&i["genre_ids"]).iter().any(|v| v == 16)
        && i["adult"] == false
        && i["original_language"] != "ja"
}
fn valid_imdb(imdb: &str) -> bool {
    imdb.strip_prefix("tt").is_some_and(|digits| {
        (7..=12).contains(&digits.len()) && digits.bytes().all(|b| b.is_ascii_digit())
    })
}
fn eligible(v: &Value, movie: bool) -> Option<String> {
    let imdb = v["external_ids"]["imdb_id"]
        .as_str()
        .filter(|s| valid_imdb(s))?;
    if movie && approved(imdb) {
        return Some(imdb.into());
    }
    let entries = list(
        &v[if movie {
            "release_dates"
        } else {
            "content_ratings"
        }]["results"],
    );
    for (country, allowed) in [
        ("RU", &["0+", "6+", "12+"][..]),
        (
            "US",
            &["G", "PG", "TV-Y", "TV-Y7", "TV-Y7-FV", "TV-G", "TV-PG"][..],
        ),
    ] {
        let mut found = false;
        for entry in entries.iter().filter(|e| e["iso_3166_1"] == country) {
            let ratings = if movie {
                entry["release_dates"].as_array()?.as_slice()
            } else {
                std::slice::from_ref(entry)
            };
            for r in ratings {
                let label = r[if movie { "certification" } else { "rating" }]
                    .as_str()?
                    .trim();
                if label.is_empty() {
                    continue;
                }
                if !allowed.contains(&label.to_ascii_uppercase().as_str()) {
                    return None;
                }
                found = true;
            }
        }
        if found {
            return Some(imdb.into());
        }
    }
    None
}

type Age = Arc<OnceCell<Result<Option<String>, ()>>>;
pub(super) type AgeCache = Mutex<IndexMap<String, (Instant, Age)>>;

impl App {
    async fn age(&self, path: &str, n: u64) -> Result<Option<String>, Problem> {
        let key = format!("{path}/{n}");
        let cell = {
            let mut ages = self.ages.lock().unwrap();
            if ages
                .get(&key)
                .is_some_and(|(expiry, _)| *expiry <= Instant::now())
            {
                ages.shift_remove(&key);
            }
            if ages.len() >= 500 && !ages.contains_key(&key) {
                ages.shift_remove_index(0);
            }
            ages.entry(key.clone())
                .or_insert_with(|| (Instant::now() + Duration::from_secs(900), Age::default()))
                .1
                .clone()
        };
        let result = cell
            .get_or_init(|| async {
                let append = if path == "movie" {
                    "external_ids,release_dates"
                } else {
                    "external_ids,content_ratings"
                };
                let v = self
                    .service
                    .transport
                    .tmdb(&key, &[("append_to_response", append)], 5)
                    .await?;
                Ok(eligible(&v, path == "movie"))
            })
            .await;
        if result.is_err() {
            let mut ages = self.ages.lock().unwrap();
            if ages.get(&key).is_some_and(|(_, c)| Arc::ptr_eq(c, &cell)) {
                ages.shift_remove(&key);
            }
        }
        result.clone().map_err(|_| KIDS)
    }
    async fn kid(&self, path: &str, i: &Value) -> Result<Option<Value>, Problem> {
        let Some(title) = text(&i["title"]).or_else(|| text(&i["name"])) else {
            return Ok(None);
        };
        let Some(imdb) = self.age(path, id(i).unwrap()).await? else {
            return Ok(None);
        };
        let date = text(&i["release_date"]).or_else(|| text(&i["first_air_date"]));
        let card = json!({
            "mediaRef": "", "slug": "", "type": if path=="movie" {"movie"} else {"series"},
            "title": title, "originalTitle": text(&i["original_title"]).or_else(||text(&i["original_name"])),
            "year": date.and_then(year), "genres": ["Animation"], "poster": self.tmdb_poster(i),
            "rating": i["vote_average"].as_f64().and_then(rating)
        });
        Ok(Some(self.register_card(card, "imdb", &imdb).await?))
    }
}

pub(super) async fn search(
    State(app): State<Arc<App>>,
    RawQuery(raw): RawQuery,
) -> Result<Response, Problem> {
    let raw = raw.unwrap_or_default();
    let mut values = url::form_urlencoded::parse(raw.as_bytes()).filter(|(k, _)| k == "query");
    let value = values.next().map(|(_, v)| v).unwrap_or_default();
    let title = http::trim(&value);
    if values.next().is_some() || !(2..=100).contains(&title.encode_utf16().count()) {
        return Err(Problem::Bad("Search title must have 2 to 100 characters"));
    }
    let mut items = IndexMap::new();
    let mut failed = false;
    let batches = join_all(["movie", "tv"].map(|path| {
        let app = &app;
        async move {
            let batch = app
                .service
                .transport
                .tmdb(
                    &format!("search/{path}"),
                    &[("query", title), ("include_adult", "false")],
                    5,
                )
                .await?;
            let candidates = batch["results"]
                .as_array()
                .ok_or(())?
                .iter()
                .filter(|i| animation(i))
                .take(10);
            Ok::<_, ()>(join_all(candidates.map(|i| app.kid(path, i))).await)
        }
    }))
    .await;
    for batch in batches {
        let Ok(rows) = batch else {
            failed = true;
            continue;
        };
        for row in rows {
            match row {
                Ok(Some(card)) => {
                    items.insert(card["mediaRef"].as_str().unwrap().to_owned(), card);
                }
                Ok(None) => (),
                Err(_) => failed = true,
            }
        }
    }
    if items.is_empty() && failed {
        return Err(KIDS);
    }
    Ok(response(
        StatusCode::OK,
        json!({"data":items.into_values().collect::<Vec<_>>()}),
    ))
}

pub(super) async fn details(
    State(app): State<Arc<App>>,
    Path(key): Path<String>,
) -> Result<Response, Problem> {
    let work = registry::resolve(&app.pool, &key)
        .await?
        .ok_or(Problem::Missing)?;
    let imdb = work
        .ids
        .get("imdb")
        .filter(|s| valid_imdb(s))
        .ok_or(Problem::Missing)?;
    if work.r#type == "anime" {
        return Err(Problem::Missing);
    }
    if work.r#type != "movie" || !approved(imdb) {
        let path = cinema(&work.r#type);
        let matches = app
            .service
            .transport
            .find(imdb, path)
            .await
            .map_err(|_| KIDS)?;
        let n = matches
            .iter()
            .find(|i| animation(i))
            .and_then(id)
            .ok_or(Problem::Missing)?;
        if app.age(path, n).await?.as_ref() != Some(imdb) {
            return Err(Problem::Missing);
        }
    }
    let (body, ..) = app
        .details(&work.route.media_ref, DetailView::Full)
        .await?
        .ok_or(Problem::Missing)?;
    Ok(response(StatusCode::OK, json!({"data":body})))
}

impl App {
    async fn similar(&self, work: &registry::Identity) -> Result<Vec<(String, Value)>, ()> {
        let net = &self.service.transport;
        let kind = &work.r#type;
        let anime = kind == "anime";
        let path = cinema(kind);
        let mut source = work
            .ids
            .get(if anime { "shikimori" } else { "tmdb" })
            .cloned();
        if !anime {
            if net.tmdb.is_empty() {
                return Ok(vec![]);
            }
            if source.is_none()
                && let Some(imdb) = work.ids.get("imdb")
            {
                source = net
                    .find(imdb, path)
                    .await?
                    .iter()
                    .find_map(id)
                    .map(|n| n.to_string());
            }
        }
        let Some(source) = source else {
            return Ok(vec![]);
        };
        let mut result = vec![];
        let mut seen = HashSet::new();
        for endpoint in ["recommendations", "similar"] {
            let payload = if anime {
                let url = Url::parse(&format!("https://shikimori.io/api/animes/{source}/similar"))
                    .map_err(|_| ())?;
                net.country_json("shikimori-graphql", url, None).await?
            } else {
                net.tmdb(&format!("{path}/{source}/{endpoint}"), &[], 5)
                    .await?
                    .get_mut("results")
                    .ok_or(())?
                    .take()
            };
            for item in payload.as_array().ok_or(())? {
                let Some(n) = id(item).map(|n| n.to_string()) else {
                    continue;
                };
                if n == source || (!anime && item["adult"] == true) {
                    continue;
                }
                let Some(name) = text(&item[if path == "movie" { "title" } else { "name" }]) else {
                    continue;
                };
                if !seen.insert(n.clone()) {
                    continue;
                }
                let (title, original, date, poster, score) = if anime {
                    let poster = text(&item["image"]["original"])
                        .filter(|p| p.starts_with("/system/animes/"))
                        .and_then(|p| self.image(Some(&format!("https://shikimori.io{p}"))));
                    let score = item["score"].as_f64().or_else(|| {
                        let s = text(&item["score"])?;
                        s.bytes()
                            .all(|b| b.is_ascii_digit() || b == b'.')
                            .then(|| s.parse().ok())
                            .flatten()
                    });
                    (
                        text(&item["russian"]).unwrap_or(name),
                        Some(name),
                        text(&item["aired_on"]),
                        poster,
                        score,
                    )
                } else {
                    let movie = path == "movie";
                    (
                        name,
                        text(
                            &item[if movie {
                                "original_title"
                            } else {
                                "original_name"
                            }],
                        ),
                        text(
                            &item[if movie {
                                "release_date"
                            } else {
                                "first_air_date"
                            }],
                        ),
                        self.tmdb_poster(item),
                        item["vote_average"].as_f64(),
                    )
                };
                result.push((n,json!({
                    "mediaRef": "", "slug": "", "type": kind, "title": title, "originalTitle": original,
                    "year": date.and_then(year), "poster": poster, "genres": [], "rating": score.and_then(rating)
                })));
                if result.len() == 8 {
                    break;
                }
            }
            if anime || !result.is_empty() {
                break;
            }
        }
        Ok(result)
    }
}
pub(super) async fn recommendations(
    State(app): State<Arc<App>>,
    Path(key): Path<String>,
) -> Result<Response, Problem> {
    let Some(work) = registry::resolve(&app.pool, &key).await? else {
        return Ok(data(json!([])));
    };
    let cards = timeout(Duration::from_secs(5), app.similar(&work))
        .await
        .map_err(|_| RECS)?
        .map_err(|_| RECS)?;
    let namespace = if work.r#type == "anime" {
        "shikimori"
    } else {
        "tmdb"
    };
    let mut seen = HashSet::from([work.route.media_ref]);
    let mut items = vec![];
    for (id, card) in cards {
        match app.register_card(card, namespace, &id).await {
            Ok(v) if seen.insert(v["mediaRef"].as_str().unwrap().to_owned()) => items.push(v),
            Ok(_)
            | Err(
                RegistryError::AliasConflict
                | RegistryError::TypeConflict
                | RegistryError::RouteConflict,
            ) => (),
            Err(e) => return Err(e.into()),
        }
    }
    Ok(data(Value::Array(items)))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn age_requires_all_local_ratings_and_an_exact_imdb() {
        let mut item = json!({"external_ids":{"imdb_id":"tt0000001"},"content_ratings":{"results":[
        {"iso_3166_1":"US","rating":" tv-y7-fv "},{"iso_3166_1":"RU","rating":" "},{"iso_3166_1":"RU","rating":"18+"}
        ]}});
        assert_eq!(eligible(&item, false), None);
        item["content_ratings"]["results"][2]["rating"] = json!("12+");
        assert!(eligible(&item, false).is_some());
        item["content_ratings"]["results"][1]["rating"] = json!("16+");
        assert_eq!(eligible(&item, false), None);
        item["content_ratings"]["results"][1]["rating"] = json!("");
        item["content_ratings"]["results"][2]["rating"] = json!("");
        assert!(eligible(&item, false).is_some());
        item["external_ids"]["imdb_id"] = json!("tt0000001x");
        assert_eq!(eligible(&item, false), None);
        assert_eq!(
            eligible(&json!({"external_ids":{"imdb_id":"tt0000001"}}), true),
            None
        );
        let approved = json!({"external_ids":{"imdb_id":"tt22022452"}});
        assert!(eligible(&approved, true).is_some());
        assert_eq!(eligible(&approved, false), None);
    }
}
