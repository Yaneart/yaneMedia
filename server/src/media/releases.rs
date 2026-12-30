mod anime;
mod cinema;
#[cfg(feature = "contract-notifications")]
pub(super) mod tracked;

use super::*;
use axum::{
    extract::{RawQuery, State},
    response::Response,
};
use catalog::http::{cache::data, now, number};
use feeds::{id, list, rating, text, year};
use indexmap::IndexMap;
use std::{
    collections::{HashMap, HashSet},
    sync::{Mutex, Weak},
    time::Duration,
};
use time::{Date, OffsetDateTime, UtcOffset};
use tokio::{
    sync::{Mutex as AsyncMutex, OnceCell},
    time::{Instant, MissedTickBehavior, interval},
};

const SIZE: usize = 24;
const RETRY: time::Duration = time::Duration::seconds(30);
const FRESH: time::Duration = time::Duration::minutes(5);
const MAX_AGE: time::Duration = time::Duration::hours(1);
const DOWN: Problem = Problem::Unavailable("Releases are temporarily unavailable");
const INVALID: Problem = Problem::Bad("Bad Request Exception");
const TARGETS: [Target; 8] = [
    Target("series", "upcoming"),
    Target("series", "schedule"),
    Target("series", "recent"),
    Target("movie", "recent"),
    Target("movie", "upcoming"),
    Target("anime", "recent"),
    Target("anime", "upcoming"),
    Target("anime", "schedule"),
];

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
struct Target(&'static str, &'static str);

fn parse(raw: &str) -> Result<(Target, usize), Problem> {
    let mut kind = "movie".to_string();
    let mut period = "recent".to_string();
    let mut page = 1;
    let mut seen = HashSet::new();
    for (k, v) in url::form_urlencoded::parse(raw.as_bytes()) {
        match k.as_ref() {
            "type" => kind = v.into_owned(),
            "period" => period = v.into_owned(),
            "page" => {
                page = number(&v)
                    .filter(|n| (1.0..=50.).contains(n))
                    .ok_or(INVALID)? as usize
            }
            _ => continue,
        }
        if !seen.insert(k) {
            return Err(INVALID);
        }
    }
    if kind == "movie" && period == "schedule" {
        return Err(Problem::Bad(
            "Episode schedules are available for series and anime",
        ));
    }
    let target = TARGETS
        .into_iter()
        .find(|t| t.0 == kind && t.1 == period)
        .ok_or(INVALID)?;
    Ok((target, page))
}
pub(super) fn moscow(at: OffsetDateTime) -> Date {
    at.to_offset(UtcOffset::from_hms(3, 0, 0).unwrap()).date()
}
fn russian(s: &str) -> bool {
    s.chars().any(|c| matches!(c,'а'..='я'|'А'..='Я'|'ё'|'Ё'))
}

struct Candidate {
    card: Value,
    namespace: &'static str,
    id: String,
    popularity: f64,
}
#[derive(Default)]
struct Batch {
    items: Vec<Candidate>,
    more: bool,
    partial: bool,
}
#[derive(Clone, Copy, PartialEq)]
enum Band {
    Month,
    Older,
    All,
}

struct Collection {
    items: IndexMap<String, (Value, f64)>,
    // Recent pages only depend on batches needed to fill their own lookahead.
    partial_from: Option<usize>,
    next: Option<(Band, usize)>,
}

impl Collection {
    async fn extend(
        &mut self,
        app: &App,
        target: Target,
        day: Date,
        end: usize,
    ) -> Result<(), Problem> {
        let start = Instant::now();
        while let Some((band, page)) = self.next {
            if band != Band::All && self.items.len() > end {
                break;
            }
            if start.elapsed() > Duration::from_secs(30) {
                return Err(DOWN);
            }
            let batch = if target.0 == "anime" {
                app.anime(target, day, page).await
            } else {
                app.films(target, day, band, page).await
            }
            .map_err(|_| DOWN)?;
            let boundary = if band == Band::All {
                0
            } else {
                self.items.len()
            };
            let mut partial = batch.partial;
            for c in batch.items {
                match app.register_card(c.card, c.namespace, &c.id).await {
                    Ok(v) => {
                        self.items
                            .entry(v["mediaRef"].as_str().unwrap().to_owned())
                            .or_insert((v, c.popularity));
                    }
                    Err(
                        RegistryError::AliasConflict
                        | RegistryError::TypeConflict
                        | RegistryError::RouteConflict,
                    ) => partial = true,
                    Err(_) => return Err(DOWN),
                }
            }
            if partial {
                self.partial_from.get_or_insert(boundary);
            }
            self.next = if batch.more && page < 50 {
                Some((band, page + 1))
            } else if band == Band::Month {
                Some((Band::Older, 1))
            } else {
                None
            };
        }
        Ok(())
    }
    async fn load(app: &App, t: Target, day: Date) -> Result<Self, Problem> {
        let lazy = t.0 != "anime" && t.1 == "recent";
        let mut result = Self {
            items: IndexMap::new(),
            partial_from: None,
            next: Some((if lazy { Band::Month } else { Band::All }, 1)),
        };
        result.extend(app, t, day, SIZE).await?;
        if !lazy {
            result.items.sort_by(|_, (a, x), _, (b, y)| {
                if t.0 == "anime" {
                    return anime::compare(t.1, a, b);
                }
                fn date(i: &Value) -> &str {
                    text(&i["nextEpisodeAt"])
                        .or_else(|| text(&i["releaseDate"]))
                        .unwrap_or_default()
                }
                date(a).cmp(date(b)).then_with(|| y.total_cmp(x))
            });
        }
        Ok(result)
    }
}
// A later page can require more provider reads. Keep the first response
// immutable and available while that continuation is being loaded.
struct Pages {
    day: Date,
    first: Value,
    collection: AsyncMutex<Collection>,
}
type Saved = Arc<Pages>;
impl Collection {
    fn page(&self, end: usize) -> Value {
        let items: Vec<_> = self
            .items
            .values()
            .skip(end - SIZE)
            .take(SIZE)
            .map(|(v, _)| v)
            .collect();
        let partial = self.partial_from.is_some_and(|offset| offset <= end);
        json!({"hasMore": self.items.len() > end, "partial": partial, "items": items})
    }
}
struct Snapshot {
    saved: OffsetDateTime,
    refresh: OffsetDateTime,
    complete: bool,
    value: Saved,
}
impl Snapshot {
    fn valid(&self, at: OffsetDateTime) -> bool {
        moscow(self.saved) == moscow(at) && at - self.saved < MAX_AGE
    }
}
type Load = OnceCell<Option<Saved>>;
#[derive(Default)]
struct Slot {
    current: Option<Snapshot>,
    pending: Option<(Date, Weak<Load>)>,
}
#[derive(Default)]
pub(super) struct Cache(Mutex<HashMap<Target, Slot>>);
impl App {
    async fn refresh(&self, t: Target, day: Date) -> Result<Saved, Problem> {
        let result = Collection::load(self, t, day).await;
        let saved = now();
        let mut slots = self.releases.0.lock().unwrap();
        let current = &mut slots.entry(t).or_default().current;
        if let Some(old) = current.as_mut()
            && old.valid(saved)
            && moscow(saved) == day
        {
            if result.is_err() {
                old.refresh = saved + RETRY
            }
            if old.complete && result.as_ref().is_ok_and(|v| v.partial_from.is_some()) {
                old.refresh = saved + RETRY;
                return Ok(old.value.clone());
            }
        }
        let result = result?;
        let complete = result.partial_from.is_none();
        let value = Arc::new(Pages {
            day,
            first: result.page(SIZE),
            collection: AsyncMutex::new(result),
        });
        if moscow(saved) == day {
            *current = Some(Snapshot {
                saved,
                refresh: saved + if complete { FRESH } else { RETRY },
                complete,
                value: value.clone(),
            });
        }
        Ok(value)
    }
    async fn snapshot(self: &Arc<Self>, t: Target, warming: bool) -> Result<Saved, Problem> {
        let at = now();
        let day = moscow(at);
        let load = {
            let mut slots = self.releases.0.lock().unwrap();
            let slot = slots.entry(t).or_default();
            let previous = slot.current.as_ref().filter(|s| s.valid(at));
            if let Some(s) = previous
                && s.refresh > at
            {
                return Ok(s.value.clone());
            }
            // Share cold failures too. A cancelled last waiter releases the load.
            let pending = slot
                .pending
                .as_ref()
                .filter(|(d, _)| *d == day)
                .and_then(|(_, w)| w.upgrade());
            let owner = pending.is_none();
            let load = pending.unwrap_or_else(|| Arc::new(Load::new()));
            slot.pending = Some((day, Arc::downgrade(&load)));
            if !warming && let Some(s) = previous {
                if owner {
                    let app = self.clone();
                    tokio::spawn(async move {
                        load.get_or_init(|| async { app.refresh(t, day).await.ok() })
                            .await;
                    });
                }
                return Ok(s.value.clone());
            }
            load
        };
        load.get_or_init(|| async { self.refresh(t, day).await.ok() })
            .await
            .clone()
            .ok_or(DOWN)
    }
    pub(super) async fn warm(self: Arc<Self>) {
        let mut timer = interval(Duration::from_secs(30));
        timer.set_missed_tick_behavior(MissedTickBehavior::Skip);
        loop {
            timer.tick().await;
            for target in TARGETS {
                if target.0 != "anime" && self.service.transport.tmdb.is_empty() {
                    continue;
                }
                let _ = self.snapshot(target, true).await;
            }
        }
    }
}

pub(super) async fn links(app: &Arc<App>, schedule: bool) -> Result<Value, Problem> {
    let target = if schedule {
        Target("series", "schedule")
    } else {
        Target("movie", "recent")
    };
    Ok(app.snapshot(target, false).await?.first["items"].clone())
}

pub(super) async fn page(
    State(app): State<Arc<App>>,
    RawQuery(raw): RawQuery,
) -> Result<Response, Problem> {
    let (target, page) = parse(raw.as_deref().unwrap_or_default())?;
    let end = page * SIZE;
    let saved = app.snapshot(target, false).await?;
    if page == 1 {
        return Ok(data(saved.first.clone()));
    }
    let mut collection = saved.collection.lock().await;
    collection.extend(&app, target, saved.day, end).await?;
    Ok(data(collection.page(end)))
}
