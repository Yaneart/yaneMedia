use super::{home::now, internal_error};
use axum::{
    body::{Body, Bytes, to_bytes},
    extract::{Request, State},
    http::{HeaderMap, Method, StatusCode, header::*},
    middleware::Next,
    response::{IntoResponse, Response},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use indexmap::IndexMap;
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    io,
    sync::{Arc, Mutex},
};
use time::{Duration, OffsetDateTime};
use tokio::sync::watch;

const LIMIT: usize = 64;
const MAX_BYTES: usize = 512 * 1024;

// ETags cover JSON.stringify({ data }), including field order and JS numbers.
struct Js;
impl serde_json::ser::Formatter for Js {
    fn write_f64<W: io::Write + ?Sized>(&mut self, writer: &mut W, value: f64) -> io::Result<()> {
        writer.write_all(ryu_js::Buffer::new().format_finite(value).as_bytes())
    }
}

pub(crate) fn data(value: Value) -> Response {
    #[derive(Serialize)]
    struct Envelope {
        data: Value,
    }
    let mut bytes = Vec::new();
    Envelope { data: value }
        .serialize(&mut serde_json::Serializer::with_formatter(&mut bytes, Js))
        .unwrap();
    let tag = format!("\"{}\"", URL_SAFE_NO_PAD.encode(Sha256::digest(&bytes)));
    ([(ETAG, tag.as_str()), (CONTENT_TYPE, crate::JSON)], bytes).into_response()
}

#[derive(Clone)]
struct Reply(StatusCode, HeaderMap, Bytes);

#[derive(Default)]
pub(crate) struct Cache {
    ready: IndexMap<String, (OffsetDateTime, Reply)>,
    pending: HashMap<String, watch::Receiver<Option<Reply>>>,
}

struct Pending {
    receiver: watch::Receiver<Option<Reply>>,
    loader: Option<watch::Sender<Option<Reply>>>,
}

impl Cache {
    fn subscribe(&mut self, key: &str) -> Option<Pending> {
        if let Some(rx) = self.pending.get(key) {
            return Some(Pending {
                receiver: rx.clone(),
                loader: None,
            });
        }
        if self.pending.len() >= LIMIT {
            return None;
        }
        let (tx, rx) = watch::channel(None);
        self.pending.insert(key.to_owned(), rx.clone());
        Some(Pending {
            receiver: rx,
            loader: Some(tx),
        })
    }

    fn lookup(&mut self, key: &str, at: OffsetDateTime) -> Option<Reply> {
        let (key, (expiry, reply)) = self.ready.shift_remove_entry(key)?;
        if expiry <= at {
            return None;
        }
        self.ready.insert(key, (expiry, reply.clone()));
        Some(reply)
    }

    fn remember(
        &mut self,
        key: String,
        reply: &Reply,
        rotation: Option<OffsetDateTime>,
        at: OffsetDateTime,
    ) {
        let ttl = at + Duration::minutes(1);
        let expiry = rotation.map_or(ttl, |t| t.min(ttl));
        // Nest measures data before adding the envelope.
        if reply.0 != StatusCode::OK
            || expiry <= at
            || reply.2.len() > MAX_BYTES + br#"{"data":}"#.len()
        {
            return;
        }
        if self.ready.len() >= LIMIT {
            self.ready.shift_remove_index(0);
        }
        self.ready.insert(key, (expiry, reply.clone()));
    }
}

type Shared = Arc<Mutex<Cache>>;

async fn cached(cache: Shared, req: Request, next: Next) -> Response {
    let key = req.uri().path_and_query().unwrap().to_string();
    let job = {
        let mut state = cache.lock().unwrap();
        if let Some(Reply(status, headers, body)) = state.lookup(&key, now()) {
            return (status, headers, body).into_response();
        }
        state.subscribe(&key)
    };
    let Some(Pending {
        mut receiver,
        loader,
    }) = job
    else {
        return next.run(req).await;
    };
    if let Some(tx) = loader {
        // Finish even when the first client disconnects.
        let cache = cache.clone();
        tokio::spawn(async move {
            let (parts, body) = next.run(req).await.into_parts();
            let rotation = parts.extensions.get::<OffsetDateTime>().copied();
            let reply = Reply(
                parts.status,
                parts.headers,
                to_bytes(body, usize::MAX)
                    .await
                    .expect("buffered catalog JSON"),
            );
            let mut state = cache.lock().unwrap();
            state.pending.remove(&key);
            state.remember(key, &reply, rotation, now());
            tx.send_replace(Some(reply));
        });
    }
    if receiver.changed().await.is_err() {
        // A panicked loader must not permanently occupy a slot.
        cache
            .lock()
            .unwrap()
            .pending
            .retain(|_, rx| rx.has_changed().is_ok());
        return internal_error();
    }
    let Reply(status, headers, bytes) = receiver.borrow().clone().unwrap();
    (status, headers, Body::from(bytes)).into_response()
}

pub(crate) async fn serve(State(cache): State<Shared>, req: Request, next: Next) -> Response {
    respond(Some(cache), req, next).await
}
pub(crate) async fn validate(req: Request, next: Next) -> Response {
    respond(None, req, next).await
}
async fn respond(cache: Option<Shared>, req: Request, next: Next) -> Response {
    let validators = req
        .headers()
        .get_all(IF_NONE_MATCH)
        .iter()
        .cloned()
        .collect::<Vec<_>>();
    let mut response = match (req.method().clone(), cache) {
        (Method::GET, Some(cache)) => cached(cache, req, next).await,
        (Method::GET | Method::HEAD, _) => next.run(req).await,
        _ => return next.run(req).await,
    };
    if !response.status().is_success() {
        response
            .headers_mut()
            .insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
        return response;
    }
    let headers = response.headers_mut();
    headers.insert(
        CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=60, stale-while-revalidate=86400"),
    );
    if let Some(tag) = headers.get(ETAG)
        && validators
            .iter()
            .filter_map(|v| v.to_str().ok())
            .flat_map(|v| v.split(','))
            .map(str::trim)
            .any(|v| v == "*" || v.strip_prefix("W/").unwrap_or(v) == tag)
    {
        headers.remove(CONTENT_TYPE);
        headers.remove(CONTENT_LENGTH);
        *response.status_mut() = StatusCode::NOT_MODIFIED;
        *response.body_mut() =
            Body::from_stream(tokio_util::io::ReaderStream::new(tokio::io::empty()));
    }
    response
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pending_limit_still_allows_joining_an_existing_load() {
        let mut cache = Cache::default();
        let loads: Vec<_> = (0..64)
            .map(|i| cache.subscribe(&i.to_string()).unwrap())
            .collect();
        assert!(loads.iter().all(|load| load.loader.is_some()));
        assert!(cache.subscribe("64").is_none());
        assert!(cache.subscribe("0").unwrap().loader.is_none());
    }

    #[test]
    fn size_excludes_envelope_and_expired_rotation_is_never_cached() {
        let mut cache = Cache::default();
        let at = OffsetDateTime::UNIX_EPOCH;
        for (size, rotation, accepted) in [
            (524288, None, true),
            (524289, None, false),
            (1, Some(at), false),
        ] {
            let reply = Reply(
                StatusCode::OK,
                HeaderMap::new(),
                Bytes::from(vec![0; size + 9]),
            );
            cache.remember("key".into(), &reply, rotation, at);
            assert_eq!(cache.ready.contains_key("key"), accepted);
            cache.ready.clear();
        }
    }
}
