use super::*;
use std::collections::{HashMap, HashSet};
const MINUTE: Duration = Duration::from_secs(60);
pub(super) fn allowed(h: &HeaderMap, origin: &HeaderValue) -> bool {
    let referer = h.get_all(REFERER);
    let site = h.get_all("sec-fetch-site");
    h.get_all(ORIGIN).iter().count() <= 1
        && h.get_all(ORIGIN).iter().all(|o| o == origin)
        && referer.iter().count() <= 1
        && referer.iter().all(|r| {
            r.to_str()
                .ok()
                .and_then(|s| Url::parse(s).ok())
                .is_some_and(|u| u.origin().ascii_serialization() == *origin)
        })
        && site.iter().all(|s| {
            s != "cross-site"
                && (s != "same-site" || h.contains_key(ORIGIN) || h.contains_key(REFERER))
        })
}
#[derive(Default)]
struct Windows {
    rates: HashMap<String, (Instant, usize)>,
    searches: HashMap<String, Vec<Instant>>,
    active: [HashSet<String>; 2],
}
#[derive(Default)]
pub(super) struct Budgets(Mutex<Windows>);
fn limited(delay: Duration) -> Response {
    let seconds = (delay.as_secs_f64().ceil() as u64).max(1);
    (
        [(RETRY_AFTER, seconds.to_string())],
        failure(S::TOO_MANY_REQUESTS, "RATE_LIMITED"),
    )
        .into_response()
}
impl Windows {
    fn rate(&mut self, keys: [(String, usize); 2]) -> Result<(), Response> {
        let now = Instant::now();
        if self.rates.len() > 1000 {
            self.rates.retain(|_, v| v.0 > now)
        }
        for (key, max) in &keys {
            if let Some((until, count)) = self.rates.get(key)
                && *until > now
                && count >= max
            {
                return Err(limited(*until - now));
            }
            if !self.rates.contains_key(key) && self.rates.len() >= 10000 {
                return Err(limited(MINUTE));
            }
        }
        for (key, _) in keys {
            let v = self.rates.entry(key).or_insert((now + MINUTE, 0));
            if v.0 <= now {
                *v = (now + MINUTE, 0)
            }
            v.1 += 1;
        }
        Ok(())
    }
}
pub(super) struct Slot<'a>(&'a Budgets, usize, &'a str);
impl Drop for Slot<'_> {
    fn drop(&mut self) {
        self.0.0.lock().unwrap().active[self.1].remove(self.2);
    }
}
impl Budgets {
    pub fn ip(&self, ip: std::net::IpAddr) -> Result<(), Response> {
        self.0
            .lock()
            .unwrap()
            .rate([(format!("ip:{ip}"), 600), ("all".into(), 6000)])
    }
    pub fn acquire<'a>(&'a self, owner: &'a str, resolve: bool) -> Result<Slot<'a>, Response> {
        let mut w = self.0.lock().unwrap();
        let (user, total, max) = if resolve { (20, 20, 2) } else { (6, 30, 4) };
        w.rate([
            (format!("{resolve}:{owner}"), user),
            (resolve.to_string(), total),
        ])?;
        let i = resolve as usize;
        let slots = &mut w.active[i];
        if slots.len() >= max || !slots.insert(owner.into()) {
            return Err(limited(Duration::from_secs(1)));
        }
        Ok(Slot(self, i, owner))
    }
    pub fn admit(&self, owner: &str) -> Result<(), Response> {
        let mut w = self.0.lock().unwrap();
        let now = Instant::now();
        w.searches
            .retain(|_, v| v.last().is_some_and(|t| now - *t < MINUTE));
        let v = w.searches.entry(owner.into()).or_default();
        v.retain(|t| now - *t < MINUTE);
        if v.len() >= 6 {
            return Err(limited(v[0] + MINUTE - now));
        }
        v.push(now);
        Ok(())
    }
}
