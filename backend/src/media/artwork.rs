mod disk;
use super::*;
use axum::{
    body::Bytes,
    extract::State,
    http::StatusCode as S,
    response::{IntoResponse, Response},
};
use disk::{Action, Disk};
use futures_util::{
    FutureExt,
    future::{BoxFuture, WeakShared},
};
use indexmap::IndexMap;
use std::{collections::HashMap, path::PathBuf, sync::Mutex, time::Duration};
use tokio::{sync::Semaphore, task::spawn_blocking, time::Instant};

pub(super) const MAX: usize = 10 * 1024 * 1024;
pub(super) fn supported(mime: &str) -> bool {
    matches!(
        mime,
        "image/jpeg" | "image/png" | "image/webp" | "image/gif" | "image/avif"
    )
}
#[derive(Clone)]
struct Image {
    bytes: Bytes,
    mime: String,
}
#[derive(Clone, Copy)]
pub(super) enum Failure {
    Missing,
    Down,
    Limited,
    Full,
    Timeout,
    Busy(&'static str),
    Conversion(&'static str),
}
use self::Failure::*;
impl IntoResponse for Failure {
    fn into_response(self) -> Response {
        let (status, message) = match self {
            Missing => return Problem::Missing.into_response(),
            Down => (S::BAD_GATEWAY, "External artwork unavailable"),
            Limited => (S::SERVICE_UNAVAILABLE, "Artwork provider rate limited"),
            Timeout => (S::SERVICE_UNAVAILABLE, "Artwork queue timeout"),
            Full => (S::SERVICE_UNAVAILABLE, "Artwork queue full"),
            Busy(s) => (S::SERVICE_UNAVAILABLE, s),
            Conversion(s) => (S::BAD_GATEWAY, s),
        };
        catalog::http::error(status, "UPSTREAM_UNAVAILABLE", message)
    }
}
type Load = BoxFuture<'static, Result<Image, Failure>>;
#[derive(Default)]
struct Entries {
    ready: IndexMap<String, (Instant, Image)>,
    pending: HashMap<String, WeakShared<Load>>,
    bytes: usize,
}
impl Entries {
    fn remove(&mut self, key: &str) -> Option<(Instant, Image)> {
        let entry = self.ready.shift_remove(key)?;
        self.bytes -= entry.1.bytes.len();
        Some(entry)
    }
    fn store(&mut self, key: String, image: Image, variant: bool) {
        let size = image.bytes.len();
        if !variant && size > 1024 * 1024 {
            return;
        }
        self.remove(&key);
        while self.ready.len() >= if variant { 64 } else { 256 }
            || self.bytes + size > 64 * 1024 * 1024
        {
            self.bytes -= self.ready.shift_remove_index(0).unwrap().1.1.bytes.len()
        }
        self.bytes += size;
        self.ready.insert(key, (Instant::now(), image));
    }
}
pub(super) struct Cache {
    originals: Mutex<Entries>,
    variants: Mutex<Entries>,
    downloads: Semaphore,
    encoders: Arc<Semaphore>,
    disk: Disk,
}
impl Cache {
    pub(super) fn new(root: PathBuf) -> Self {
        Self {
            originals: Default::default(),
            variants: Default::default(),
            downloads: Semaphore::new(6),
            encoders: Arc::new(Semaphore::new(4)),
            disk: Disk::new(root),
        }
    }
    async fn get(
        &self,
        url: &Url,
        variant: Option<(&str, i32)>,
        load: Load,
    ) -> Result<Image, Failure> {
        let (cache, key, limit, busy) = match variant {
            None => (&self.originals, url.to_string(), 54, Full),
            Some((kind, w)) => (
                &self.variants,
                format!("{kind}:{w}:{url}"),
                4,
                Busy(if kind == "poster" {
                    "External poster conversion is busy"
                } else {
                    "External backdrop conversion is busy"
                }),
            ),
        };
        // Keep lookup and registration atomic. A weak reference lets the last
        // disconnected reader cancel an outstanding network future.
        enum Request {
            Hit(Image),
            Pending(futures_util::future::Shared<Load>),
        }
        let request = {
            let mut entries = cache.lock().unwrap();
            if let Some((_, image)) = entries
                .ready
                .get(&key)
                .filter(|(time, _)| time.elapsed() < Duration::from_secs(3600))
            {
                let image = image.clone();
                if variant.is_none() {
                    let entry = entries.ready.shift_remove(&key).unwrap();
                    entries.ready.insert(key, entry);
                }
                Request::Hit(image)
            } else {
                entries.pending.retain(|_, w| w.upgrade().is_some());
                if let Some(shared) = entries.pending.get(&key).and_then(WeakShared::upgrade) {
                    Request::Pending(shared)
                } else {
                    if entries.pending.len() >= limit {
                        return Err(busy);
                    }
                    let shared = load.shared();
                    entries.pending.insert(key, shared.downgrade().unwrap());
                    Request::Pending(shared)
                }
            }
        };
        match request {
            Request::Hit(image) => {
                self.disk.run(url.as_str(), Action::Touch).await;
                Ok(image)
            }
            Request::Pending(pending) => pending.await,
        }
    }
}
impl App {
    async fn original(self: &Arc<Self>, url: Url) -> Result<Image, Failure> {
        self.artwork
            .get(&url, None, self.clone().load_original(url.clone()).boxed())
            .await
    }

    async fn load_original(self: Arc<Self>, source: Url) -> Result<Image, Failure> {
        let cache = &self.artwork;
        let key = source.as_str();
        let deadline = Instant::now() + Duration::from_secs(15);
        let stored = tokio::time::timeout_at(deadline, cache.disk.run(key, Action::Get))
            .await
            .map_err(|_| Timeout)?;
        let fresh = stored.is_none();
        let _permit;
        let image = if let Some(image) = stored {
            image
        } else {
            _permit = tokio::time::timeout_at(deadline, cache.downloads.acquire())
                .await
                .map_err(|_| Timeout)?
                .unwrap();
            let (bytes, mime) = tokio::time::timeout_at(
                deadline,
                self.service.transport.network.artwork(source.clone()),
            )
            .await
            .map_err(|_| Down)??;
            Image { bytes, mime }
        };
        let bytes = image.bytes.clone();
        if !spawn_blocking(move || valid_image(&bytes))
            .await
            .map_err(|_| Down)?
        {
            if !fresh {
                cache.disk.run(key, Action::Delete).await;
            }
            return Err(Down);
        }
        if fresh {
            cache.disk.run(key, Action::Put(image.clone())).await;
        }
        cache
            .originals
            .lock()
            .unwrap()
            .store(key.into(), image.clone(), false);
        Ok(image)
    }

    async fn variant(
        self: Arc<Self>,
        url: Url,
        kind: String,
        width: i32,
    ) -> Result<Image, Failure> {
        let poster = kind == "poster";
        let original = self.original(url.clone()).await?;
        // A running native conversion cannot be cancelled by dropping the HTTP request.
        let permit = self.artwork.encoders.clone().acquire_owned().await.unwrap();
        let result = spawn_blocking(move || {
            let _permit = permit;
            let bytes = &original.bytes;
            if crate::assets::pixels(bytes).ok()? > if poster { 8_000_000 } else { 10_000_000 } {
                return None;
            }
            let bytes = crate::assets::external(bytes, width).ok()?;
            (bytes.len() <= if poster { 256 * 1024 } else { 768 * 1024 }).then_some(bytes)
        })
        .await
        .map_err(|_| Down)?;
        let Some(bytes) = result else {
            self.artwork.originals.lock().unwrap().remove(url.as_str());
            self.artwork.disk.run(url.as_str(), Action::Delete).await;
            return Err(Conversion(if poster {
                "External poster unavailable"
            } else {
                "External backdrop unavailable"
            }));
        };
        let image = Image {
            bytes: bytes.into(),
            mime: "image/webp".into(),
        };
        self.artwork.variants.lock().unwrap().store(
            format!("{kind}:{width}:{url}"),
            image.clone(),
            true,
        );
        Ok(image)
    }
}
fn valid_image(b: &[u8]) -> bool {
    (b.starts_with(b"\xff\xd8\xff")
        || b.starts_with(b"\x89PNG\r\n\x1a\n")
        || b.starts_with(b"GIF87a")
        || b.starts_with(b"GIF89a")
        || (b.starts_with(b"RIFF") && b.get(8..12) == Some(b"WEBP"))
        || matches!(b.get(4..12), Some(b"ftypavif" | b"ftypavis")))
        && crate::assets::pixels(b).is_ok_and(|v| (1..=268402689).contains(&v))
}
pub(super) async fn serve(
    State(app): State<Arc<App>>,
    uri: axum::http::Uri,
) -> Result<Response, Failure> {
    if !app.service.transport.network.proxy_enabled() {
        return Err(Missing);
    }
    let kind = uri.path().rsplit('/').next().unwrap();
    let mut src = None;
    let mut width = None;
    for (k, v) in url::form_urlencoded::parse(uri.query().unwrap_or_default().as_bytes()) {
        match k.as_ref() {
            "url" if src.replace(v.clone()).is_some() => return Err(Missing),
            "width" if kind != "external" && width.replace(v).is_some() => return Err(Missing),
            _ => (),
        }
    }
    let url = src
        .filter(|s| s.encode_utf16().count() <= 2048)
        .and_then(|s| Url::parse(&s).ok())
        .filter(dto::allowed)
        .ok_or(Missing)?;
    let image = if kind == "external" {
        app.original(url).await?
    } else {
        let width = match (kind, width.as_deref()) {
            ("poster", Some(w @ ("96" | "192" | "384" | "512")))
            | ("backdrop", Some(w @ ("640" | "1280" | "1920" | "2560"))) => w.parse().unwrap(),
            _ => return Err(Missing),
        };
        app.artwork
            .get(
                &url,
                Some((kind, width)),
                app.clone().variant(url.clone(), kind.into(), width).boxed(),
            )
            .await?
    };
    Ok((
        [
            (CONTENT_TYPE, image.mime.as_str()),
            (CACHE_CONTROL, "public, max-age=3600"),
            (X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        image.bytes,
    )
        .into_response())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test(start_paused = true)]
    async fn memory_bounds_and_expiry() {
        let root = std::env::temp_dir().join(format!("images-{:x}", getrandom::u64().unwrap()));
        let cache = Cache::new(root.clone());
        let url = Url::parse("https://image.tmdb.org/t/p/last").unwrap();
        let image = Image {
            bytes: Bytes::from(vec![0; 1024 * 1024]),
            mime: "image/jpeg".into(),
        };
        {
            let mut entries = cache.originals.lock().unwrap();
            for i in 0..65 {
                entries.store(i.to_string(), image.clone(), false)
            }
            assert_eq!(entries.ready.len(), 64);
            assert!(!entries.ready.contains_key("0"));
            entries.store(url.to_string(), image, false);
        }
        let miss = || async { Err(Down) }.boxed();
        tokio::time::advance(Duration::from_secs(3599)).await;
        assert!(cache.get(&url, None, miss()).await.is_ok());
        tokio::time::advance(Duration::from_secs(1)).await;
        assert!(matches!(cache.get(&url, None, miss()).await, Err(Down)));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn variants_share_slots_and_recover_after_cancellation() {
        let cache = Cache::new(PathBuf::new());
        let urls: Vec<_> = (0..5)
            .map(|id| Url::parse(&format!("https://image.tmdb.org/t/p/{id}")).unwrap())
            .collect();
        let load = |i: usize| {
            cache.get(
                &urls[i],
                Some(("poster", 96)),
                std::future::pending().boxed(),
            )
        };
        let mut held = Vec::new();
        for i in [0, 0, 1, 2, 3] {
            let mut future = Box::pin(load(i));
            assert!(future.as_mut().now_or_never().is_none());
            held.push(future)
        }
        assert!(matches!(load(4).await, Err(Busy(_))));
        drop(held);
        assert!(load(4).now_or_never().is_none());
    }
}
