use super::*;
use std::{
    collections::HashMap,
    net::IpAddr,
    sync::Mutex,
    time::{Duration, Instant},
};

const MINUTE: Duration = Duration::from_secs(60);

#[derive(Default)]
struct Windows {
    hits: HashMap<(String, &'static str, Duration), Vec<Instant>>,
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
        let ttl = Duration::from_secs(seconds);
        let key = (owner, path, ttl);
        let mut windows = self.windows.lock().unwrap();
        let now = Instant::now();
        if windows
            .swept
            .is_none_or(|last| now.duration_since(last) >= MINUTE)
        {
            windows.hits.retain(|(_, _, ttl), hits| {
                hits.last()
                    .is_some_and(|last| now.duration_since(*last) < *ttl)
            });
            windows.swept = Some(now);
        }
        let hits = windows.hits.entry(key).or_default();
        hits.retain(|t| now.duration_since(*t) < ttl);
        if hits.len() >= limit {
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
