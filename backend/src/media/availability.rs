use super::*;
use axum::{
    extract::{Path, RawQuery, State},
    http::StatusCode,
    response::Response,
};
use catalog::http::{number, response};
use indexmap::{IndexMap, IndexSet};
use media_engine::{ReleaseEpisode, StreamQuery};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};
mod anime;
mod sources;
mod stream;
pub(super) use sources::Cache;
pub(super) use stream::stream;

const FIELDS: [&str; 3] = ["seasonNumber", "episodeNumber", "absoluteEpisodeNumber"];
#[derive(Clone, Copy, Default, PartialEq)]
struct Episode([Option<u32>; 3]);

impl Episode {
    fn parse(raw: &str) -> Result<Self, Problem> {
        let mut fields = [None; 3];
        for (k, v) in url::form_urlencoded::parse(raw.as_bytes()) {
            let Some(i) = FIELDS.iter().position(|s| *s == k) else {
                continue;
            };
            let n = number(&v)
                .filter(|n| n.fract() == 0. && (0.0..=u32::MAX as f64).contains(n))
                .ok_or(Problem::Bad("Bad Request Exception"))?;
            if fields[i].replace(n as u32).is_some() {
                return Err(Problem::Bad("Bad Request Exception"));
            }
        }
        if fields[0].is_some() && fields[1].is_none() {
            return Err(Problem::Bad(
                "episodeNumber is required when seasonNumber is provided",
            ));
        }
        Ok(Self(fields))
    }
    fn matches(self, v: &Value) -> bool {
        let [s, e, a] = self.0;
        let [vs, ve, va] = FIELDS.map(|k| v[k].as_u64().and_then(|n| n.try_into().ok()));
        let agrees = |x: Option<u32>, y: Option<u32>| x.is_none() || y.is_none() || x == y;
        agrees(s, vs)
            && agrees(e, ve)
            && agrees(a, va)
            && (self == Self::default()
                || a.is_some() && a == va
                || e.is_some() && e == ve && (s.is_none() || s == vs))
    }
}

struct Selection {
    query: StreamQuery,
    titles: Vec<String>,
    combined: Vec<String>,
    cache_key: Option<String>,
}

impl App {
    async fn selection(&self, key: &str, episode: Episode) -> Result<Selection, Problem> {
        let Lookup {
            mut ids,
            kind,
            published,
            route,
        } = self.lookup(key).await?.ok_or(Problem::Missing)?;
        let reply = self
            .service
            .engine
            .details(DetailsQuery {
                ids: ids.clone(),
                r#type: kind.filter(|_| published.is_some() || ids.contains_key(&Namespace::Tmdb)),
                language: Some("ru".into()),
            })
            .await?;
        let m = reply.data.as_ref();
        let kind = published
            .as_ref()
            .and(kind)
            .or_else(|| m.map(|m| m.item.r#type))
            .ok_or(Problem::Missing)?;
        let year = published
            .as_ref()
            .and_then(|p| p.year)
            .and_then(|y| y.try_into().ok())
            .or_else(|| m.and_then(|m| m.item.year));
        let trusted =
            m.filter(|m| m.item.r#type == kind && m.item.year.is_none_or(|y| Some(y) == year));
        let route = match (route, trusted) {
            (None, Some(m)) => Some(self.register(m, ids.clone()).await?),
            (known, _) => known,
        };
        let (title, original) = if let Some(p) = published.as_ref() {
            (&p.title, p.original_title.as_deref())
        } else {
            let item = &m.ok_or(Problem::Missing)?.item;
            (&item.title, item.original_title.as_deref())
        };
        let title = if kind == MediaType::Movie {
            title
        } else {
            original
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(title)
        };
        let mut release = None;
        let anime = trusted.filter(|_| kind == MediaType::Anime);
        if let (Some(m), Some(route)) = (anime, route.as_ref())
            && episode != Episode::default()
        {
            let chain = self.chain(route, m, ids.clone()).await?;
            if chain.is_none()
                && m.fields.anime_kind.as_deref() != Some("movie")
                && m.fields.episodes_count.unwrap_or(0) > 0
                && seasons::playable(m.fields.status)
            {
                return Err(Problem::Unavailable(
                    "Anime episode mapping is temporarily unavailable",
                ));
            }
            release = chain.and_then(|v| anime::release(v.as_array()?, &route.media_ref, episode));
        }
        if let Some(m) = trusted {
            for (&k, v) in &m.item.ids {
                ids.entry(k).or_insert_with(|| v.clone());
            }
        }
        if kind == MediaType::Anime && ids.contains_key(&Namespace::Shikimori) {
            ids.remove(&Namespace::MyAnimeList);
        }
        let [season_number, episode_number, absolute_episode_number] = episode.0;
        let query = StreamQuery {
            r#type: kind,
            ids,
            title: Some(title.into()),
            year,
            anime_kind: anime.and_then(|m| m.fields.anime_kind.clone()),
            season_number,
            episode_number,
            absolute_episode_number,
            anime_release_episode: release,
        };
        let (titles, combined) = anime::titles(&query, anime);
        Ok(Selection {
            query,
            titles,
            combined,
            cache_key: (episode == Episode::default())
                .then(|| route.map_or_else(|| key.into(), |r| r.media_ref)),
        })
    }
}

pub(super) async fn get(
    State(app): State<Arc<App>>,
    Path(key): Path<String>,
    RawQuery(raw): RawQuery,
    headers: HeaderMap,
) -> Result<Response, Problem> {
    let episode = Episode::parse(raw.as_deref().unwrap_or_default())?;
    let data = resolve(&app, &key, episode, &headers, None).await?;
    Ok(response(StatusCode::OK, json!({"data":data})))
}

async fn resolve(
    app: &App,
    key: &str,
    episode: Episode,
    headers: &HeaderMap,
    progress: Option<&tokio::sync::mpsc::Sender<stream::Frame>>,
) -> Result<Value, Problem> {
    let agent = headers
        .get(USER_AGENT)
        .and_then(|s| s.to_str().ok())
        .unwrap_or_default();
    let Selection {
        query,
        titles,
        combined,
        cache_key,
    } = app.selection(key, episode).await?;
    let engine = &app.service.engine;
    // Retry with the original anchors, never with cinema IDs added by playback.
    let original = query.anime_release_episode.as_ref().map(|_| json!(query));
    let result = if let Some(tx) = progress {
        let mut complete = None;
        let mut overflow = false;
        let result = engine
            .progressively(query, agent, Some(&titles), |mut frame| {
                let v = frame["availability"].take();
                if frame["state"] == "complete" {
                    complete = Some(v);
                } else {
                    let data = if v.is_null() {
                        Value::Null
                    } else {
                        sources::map(&v, episode, OffsetDateTime::now_utc())
                    };
                    overflow |= tx.try_send(Ok(stream::snapshot("pending", data))).is_err();
                }
            })
            .await;
        if overflow {
            return Err(Problem::Internal);
        }
        match result {
            Ok(()) => Ok(complete.ok_or(Problem::Internal)?),
            Err(e) => Err(e),
        }
    } else {
        engine.availability(query, agent, Some(&titles)).await
    };
    let data = match result {
        Ok(mut v) => {
            if let Some(original) = original {
                let retry = anime::retry(engine, &mut v, original, agent, &combined);
                if tokio::time::timeout(std::time::Duration::from_secs(10), retry)
                    .await
                    .is_err()
                {
                    v["meta"]["warnings"] = json!([{"code":"RELEASE_LOOKUP_TIMEOUT"}]);
                }
            }
            let mut data = sources::map(&v, episode, OffsetDateTime::now_utc());
            if let Some(key) = cache_key {
                app.embeds.complete(key, &mut data, &v["meta"]);
            }
            data
        }
        Err(Error::Providers(failed)) => cache_key
            .and_then(|key| app.embeds.restore(&key, &json!(failed)))
            .ok_or(PROVIDERS)?,
        Err(e) => return Err(e.into()),
    };
    Ok(data)
}
fn rows(v: &Value) -> &[Value] {
    v.as_array().map_or(&[], Vec::as_slice)
}
