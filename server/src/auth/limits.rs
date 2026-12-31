use super::*;
use std::{
    collections::HashMap,
    net::IpAddr,
    sync::Mutex,
    time::{Duration, Instant},
};

const MINUTE: Duration = Duration::from_secs(60);

#[derive(Default)]
struct Window {
    hits: Vec<Instant>,
    blocked_since: Option<Instant>,
}

#[derive(Default)]
struct Windows {
    entries: HashMap<(String, &'static str, Duration), Window>,
    swept: Option<Instant>,
}

pub(crate) struct Limits {
    key: Option<HeaderValue>,
    windows: Mutex<Windows>,
}

impl Limits {
    pub fn new() -> Self {
        let key = std::env::var("AUTH_PROXY_KEY")
            .ok()
            .filter(|k| k.len() >= 32)
            .and_then(|k| k.parse().ok());
        Self {
            key,
            windows: Mutex::default(),
        }
    }

    pub(crate) fn client(&self, peer: IpAddr, h: &HeaderMap) -> IpAddr {
        if peer.is_loopback()
            && self
                .key
                .as_ref()
                .is_some_and(|key| h.get_all("x-yanemedia-proxy").iter().eq([key]))
        {
            let mut forwarded = h.get_all("x-forwarded-for").iter();
            if let Some(ip) = forwarded.next().and_then(|v| v.to_str().ok()?.parse().ok())
                && forwarded.next().is_none()
            {
                return ip;
            }
        }
        peer
    }

    pub fn check(
        &self,
        peer: IpAddr,
        h: &HeaderMap,
        path: &'static str,
        limit: usize,
    ) -> Result<HeaderMap, u64> {
        self.window(self.client(peer, h).to_string(), path, limit, 60)
    }

    pub fn window(
        &self,
        owner: String,
        path: &'static str,
        limit: usize,
        seconds: u64,
    ) -> Result<HeaderMap, u64> {
        self.apply(owner, path, limit, seconds, false)
    }

    pub fn check_with_block(
        &self,
        peer: IpAddr,
        h: &HeaderMap,
        path: &'static str,
        limit: usize,
    ) -> Result<HeaderMap, u64> {
        self.apply(self.client(peer, h).to_string(), path, limit, 60, true)
    }

    fn apply(
        &self,
        owner: String,
        path: &'static str,
        limit: usize,
        seconds: u64,
        block_on_excess: bool,
    ) -> Result<HeaderMap, u64> {
        let ttl = Duration::from_secs(seconds);
        let key = (owner, path, ttl);
        let mut windows = self.windows.lock().unwrap();
        let now = Instant::now();
        if windows
            .swept
            .is_none_or(|last| now.duration_since(last) >= MINUTE)
        {
            windows.entries.retain(|(_, _, ttl), window| {
                window
                    .blocked_since
                    .or_else(|| window.hits.last().copied())
                    .is_some_and(|last| now.duration_since(last) < *ttl)
            });
            windows.swept = Some(now);
        }
        let window = windows.entries.entry(key).or_default();
        if let Some(start) = window.blocked_since {
            let elapsed = now.duration_since(start);
            if elapsed < ttl {
                return Err(seconds - elapsed.as_secs());
            }
            window.blocked_since = None;
        }
        let hits = &mut window.hits;
        hits.retain(|t| now.duration_since(*t) < ttl);
        if hits.len() >= limit {
            if block_on_excess {
                window.blocked_since = Some(now);
                hits.clear();
                return Err(seconds);
            }
            return Err(seconds - now.duration_since(hits[0]).as_secs());
        }
        hits.push(now);
        let mut headers = HeaderMap::new();
        headers.insert("x-ratelimit-limit", limit.into());
        headers.insert("x-ratelimit-remaining", (limit - hits.len()).into());
        headers.insert(
            "x-ratelimit-reset",
            (seconds - now.duration_since(hits[0]).as_secs()).into(),
        );
        Ok(headers)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_opted_in_routes_block_for_a_full_window_without_extending_on_retries() {
        let limits = Limits::new();
        let ip = "192.0.2.1".parse().unwrap();
        let h = HeaderMap::new();
        let event = || limits.check_with_block(ip, &h, "ad_event", 1);
        let upload = || limits.check(ip, &h, "ad_video", 1);
        event().unwrap();
        upload().unwrap();
        for window in limits.windows.lock().unwrap().entries.values_mut() {
            window.hits[0] -= Duration::from_secs(50);
        }
        assert_eq!(event().unwrap_err(), 60);
        assert!(upload().unwrap_err() <= 10);
        let key = (ip.to_string(), "ad_event", MINUTE);
        let age_block = |age| {
            let mut windows = limits.windows.lock().unwrap();
            windows.entries.get_mut(&key).unwrap().blocked_since = Some(Instant::now() - age);
            windows.swept = None;
        };
        age_block(Duration::from_secs(30));
        assert!(event().unwrap_err() <= 30);
        assert!(event().unwrap_err() <= 30);
        age_block(MINUTE);
        assert_eq!(event().unwrap()["x-ratelimit-remaining"], "0");
    }

    #[test]
    fn forwarded_ip_requires_local_authenticated_proxy_and_one_address() {
        let key = HeaderValue::from_static("test-key");
        let limits = Limits {
            key: Some(key.clone()),
            windows: Mutex::default(),
        };
        let peer = "127.0.0.1".parse().unwrap();
        let remote = "192.0.2.2".parse().unwrap();
        let mut headers = HeaderMap::new();
        headers.insert("x-forwarded-for", HeaderValue::from_static("192.0.2.1"));
        assert_eq!(limits.client(peer, &headers), peer);
        headers.insert("x-yanemedia-proxy", HeaderValue::from_static("wrong"));
        assert_eq!(limits.client(peer, &headers), peer);
        headers.insert("x-yanemedia-proxy", key);
        assert_eq!(limits.client(remote, &headers), remote);
        assert_eq!(limits.client(peer, &headers).to_string(), "192.0.2.1");
        headers.append("x-forwarded-for", HeaderValue::from_static("192.0.2.2"));
        assert_eq!(limits.client(peer, &headers), peer);
    }
}
