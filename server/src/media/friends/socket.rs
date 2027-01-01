use super::*;
use ::uuid::Uuid;
use axum::extract::ws::{CloseFrame, Message, Utf8Bytes, WebSocket, WebSocketUpgrade};
use futures_util::SinkExt;
use indexmap::IndexMap;
use rooms::voice;
use std::{
    collections::{HashMap, HashSet},
    sync::Mutex,
};
use tokio::{
    sync::mpsc,
    time::{Duration, Instant, sleep, timeout},
};
use tokio_tungstenite::tungstenite::Error;
use tokio_util::sync::CancellationToken;

#[derive(Clone)]
pub(in crate::media) struct Hub {
    pub(in crate::media) tasks: tokio_util::task::TaskTracker,
    pub(super) stop: CancellationToken,
    pub(in crate::media) channels: Arc<notifications::Channels>,
    pub(in crate::media) pool: PgPool,
    pub(super) rooms: Arc<Mutex<rooms::State>>,
    pub(super) turn: Option<Arc<voice::Turn>>,
    users: Arc<Mutex<HashMap<String, IndexMap<Uuid, Peer>>>>,
}

struct Peer {
    hash: String,
    revoked: CancellationToken,
    out: mpsc::Sender<Message>,
    alive: bool,
    stalled: CancellationToken,
    watching: Value,
    visibility: u8,
    receipts: HashMap<String, tokio::sync::oneshot::Sender<()>>,
}

#[derive(Clone, Copy)]
pub(super) enum Change {
    Online,
    Watching,
    Visibility,
}

impl Peer {
    fn enqueue(&self, event: Utf8Bytes) {
        if let Err(mpsc::error::TrySendError::Full(_)) = self.out.try_send(Message::Text(event)) {
            self.stalled.cancel();
        }
    }
}

impl Hub {
    pub(super) fn signal(&self, user: &str, key: Uuid, msg: Value) {
        if let Some(peer) = self
            .users
            .lock()
            .unwrap()
            .get(user)
            .and_then(|tabs| tabs.get(&key))
        {
            peer.enqueue(msg.to_string().into());
        }
    }

    pub(in crate::media) fn start(
        pool: PgPool,
        bot: Option<Arc<bot::Bot>>,
        workers: &bot::Workers,
    ) -> Self {
        let hub = Self {
            tasks: workers.pending.clone(),
            stop: workers.cancel.clone(),
            channels: Arc::new(notifications::Channels::load(bot)),
            pool,
            rooms: Default::default(),
            turn: voice::Turn::load().map(Arc::new),
            users: Default::default(),
        };
        rooms::start(&hub);
        if cfg!(feature = "contract-fixtures")
            && std::env::var("NODE_ENV").as_deref() == Ok("test")
            && std::env::var_os("TEST_MANUAL_HEARTBEAT").is_some()
        {
            #[cfg(unix)]
            {
                use tokio::signal::unix::{SignalKind, signal};
                let mut ticks = signal(SignalKind::user_defined1()).unwrap();
                let timer = hub.clone();
                hub.tasks.spawn(async move {
                    while timer
                        .stop
                        .run_until_cancelled(ticks.recv())
                        .await
                        .flatten()
                        .is_some()
                    {
                        timer.heartbeat();
                    }
                });
            }
        } else {
            let timer = hub.clone();
            hub.tasks.spawn(async move {
                while timer
                    .stop
                    .run_until_cancelled(sleep(Duration::from_secs(15)))
                    .await
                    .is_some()
                {
                    timer.heartbeat();
                }
            });
        }
        hub
    }

    pub(super) fn watching(&self, id: &str) -> Option<Value> {
        self.users
            .lock()
            .unwrap()
            .get(id)?
            .values()
            .rev()
            .find(|p| !p.watching.is_null())
            .map(|p| p.watching.clone())
    }

    pub(super) fn describe(&self, person: &mut Value, online: bool, watching: bool) {
        let users = self.users.lock().unwrap();
        let peers = users.get(person["userId"].as_str().unwrap());
        if online {
            person["online"] = json!(peers.is_some());
        }
        if watching
            && let Some(p) =
                peers.and_then(|tabs| tabs.values().rev().find(|p| !p.watching.is_null()))
        {
            person["watching"] = p.watching["title"].clone();
            if !p.watching["watchId"].is_null() {
                person["watchId"] = p.watching["watchId"].clone();
            }
        }
    }

    pub(super) fn clear(&self, id: &str) {
        if let Some(peers) = self.users.lock().unwrap().get_mut(id) {
            for p in peers.values_mut() {
                p.watching = Value::Null;
            }
        }
    }

    pub(super) fn changed(&self, id: &str, change: Change) {
        let hub = self.clone();
        let id = id.to_owned();
        self.tasks.spawn(async move {
            let rows = sqlx::query_scalar::<_,String>("select
                (case when requester_id=$1::uuid then recipient_id else requester_id end)::text
                from friendships where accepted_at is not null and $1::uuid in (requester_id,recipient_id)
                and ($2 or not exists(select from hidden_presence where user_id=$1::uuid))
                and ($3 or exists(select from shared_watching where user_id=$1::uuid))")
                .bind(id).bind(!matches!(change,Change::Online)).bind(!matches!(change,Change::Watching))
                .fetch_all(&hub.pool).await;
            let Ok(rows) = rows else {
                return eprintln!("friends presence lookup failed");
            };
            let users = hub.users.lock().unwrap();
            for user in rows {
                if let Some(peers) = users.get(&user) {
                    for p in peers.values() {
                        let _ = p.out.try_send(Message::Text("refresh".into()));
                    }
                }
            }
        });
    }

    pub(in crate::media) fn notify(&self, user: &str, event: impl Into<Utf8Bytes>) {
        let event = event.into();
        if let Some(tabs) = self.users.lock().unwrap().get(user) {
            for tab in tabs.values() {
                tab.enqueue(event.clone());
            }
        }
    }

    pub(in crate::media) async fn show(
        &self,
        user: &str,
        tag: &str,
        notice: Option<Value>,
    ) -> bool {
        let (key, rx) = {
            let mut users = self.users.lock().unwrap();
            let Some(tabs) = users.get_mut(user) else {
                return false;
            };
            // max_by_key keeps the last equal element. Prefer the first tab at equal priority.
            let Some((&key, tab)) = tabs
                .iter_mut()
                .rev()
                .filter(|(_, p)| {
                    p.visibility > 0 && !p.out.is_closed() && !p.revoked.is_cancelled()
                })
                .max_by_key(|(_, p)| p.visibility)
            else {
                return false;
            };
            let Some(notice) = notice else { return true };
            let (tx, rx) = tokio::sync::oneshot::channel();
            if tab
                .out
                .try_send(Message::Text(format!("notice:{notice}").into()))
                .is_err()
            {
                return false;
            }
            tab.receipts.insert(tag.to_owned(), tx);
            (key, rx)
        };
        if matches!(timeout(Duration::from_secs(2), rx).await, Ok(Ok(()))) {
            return true;
        }
        if let Some(tab) = self
            .users
            .lock()
            .unwrap()
            .get_mut(user)
            .and_then(|tabs| tabs.get_mut(&key))
        {
            tab.receipts.remove(tag);
        }
        false
    }

    pub(in crate::media) async fn commit_user_revocation(
        &self,
        mut tx: sqlx::Transaction<'static, sqlx::Postgres>,
        id: &str,
    ) -> Result<(), Problem> {
        let mut hashes = sqlx::query_scalar(
            "delete from sessions where user_id=$1::text::uuid returning token_hash::text",
        )
        .bind(id)
        .fetch_all(&mut *tx)
        .await?;
        // An expired session can already have been cleaned up by /auth/me.
        // Snapshot connected tabs before COMMIT so a later login is not revoked.
        if let Some(tabs) = self.users.lock().unwrap().get(&id.to_ascii_lowercase()) {
            hashes.extend(tabs.values().map(|p| p.hash.clone()));
        }
        self.commit_revocation(tx, hashes).await
    }

    // Finish the commit and local fan-out even if the HTTP client disconnects.
    pub(super) async fn commit_revocation(
        &self,
        tx: sqlx::Transaction<'static, sqlx::Postgres>,
        hashes: Vec<String>,
    ) -> Result<(), Problem> {
        let hub = self.clone();
        self.tasks
            .spawn(async move {
                tx.commit().await?;
                let hashes: HashSet<_> = hashes.into_iter().collect();
                for tabs in hub.users.lock().unwrap().values() {
                    for peer in tabs.values().filter(|p| hashes.contains(&p.hash)) {
                        peer.revoked.cancel();
                    }
                }
                Ok(())
            })
            .await
            .map_err(|_| Problem::Internal)?
    }

    fn heartbeat(&self) {
        let mut checked = HashSet::new();
        for peers in self.users.lock().unwrap().values_mut() {
            for p in peers.values_mut() {
                if p.out.is_closed() {
                    continue;
                }
                if !p.alive || p.out.try_send(Message::Ping(Default::default())).is_err() {
                    p.stalled.cancel();
                }
                p.alive = false;
                if checked.insert(p.hash.clone()) {
                    let hub = self.clone();
                    let hash = p.hash.clone();
                    self.tasks.spawn(async move {
                        if !matches!(Session::by_hash(&hub.pool, &hash, false).await, Ok(Some(_))) {
                            for peers in hub.users.lock().unwrap().values() {
                                for peer in peers.values().filter(|peer| peer.hash == hash) {
                                    peer.revoked.cancel();
                                }
                            }
                        }
                    });
                }
            }
        }
    }

    fn watch(&self, id: &str, key: Uuid, raw: &str) -> Option<()> {
        let mut fields = raw.split('\n');
        let title = http::trim(fields.next()?);
        if title.encode_utf16().count() > 300 {
            return None;
        }
        let room = fields.next();
        let content = fields.next();
        let mut users = self.users.lock().unwrap();
        let peers = users.get_mut(id)?;
        let old = &peers[&key].watching;
        if old["title"].as_str().unwrap_or_default() == title
            && old["roomId"].as_str() == room
            && old["content"].as_str() == content
        {
            return None;
        }
        let mut next = Value::Null;
        if !title.is_empty() {
            next = json!({"title":title, "roomId":room, "content":content});
            if [room, content].into_iter().flatten().any(|s| !s.is_empty()) {
                next["watchId"] = json!(Uuid::new_v4().to_string());
            }
        }
        let mut peer = peers.shift_remove(&key)?;
        peer.watching = next;
        peers.insert(key, peer);
        self.changed(id, Change::Watching);
        Some(())
    }
}

pub(super) async fn upgrade(
    Extension(hub): Extension<Hub>,
    Extension(origin): Extension<HeaderValue>,
    uri: axum::http::Uri,
    headers: HeaderMap,
    upgrade: WebSocketUpgrade,
) -> Response {
    let Some(hash) = auth::token_hash(&headers) else {
        return S::FORBIDDEN.into_response();
    };
    if uri.query().is_some() || headers.get_all(ORIGIN).iter().ne([&origin]) {
        return S::FORBIDDEN.into_response();
    }
    let Ok(Some(owner)) = Session::by_hash(&hub.pool, &hash, true).await else {
        return S::UNAUTHORIZED.into_response();
    };
    upgrade
        .max_frame_size(16384)
        .max_message_size(16384)
        .on_upgrade(move |socket| {
            hub.tasks
                .clone()
                .track_future(run(hub, owner.id, hash, socket))
        })
}

async fn send(ws: &mut WebSocket, frame: Message) -> bool {
    matches!(
        timeout(Duration::from_secs(2), ws.send(frame)).await,
        Ok(Ok(()))
    )
}

async fn run(hub: Hub, id: String, hash: String, mut ws: WebSocket) {
    let key = Uuid::new_v4();
    let revoked = CancellationToken::new();
    let stalled = CancellationToken::new();
    let (out, mut rx) = mpsc::channel(64);
    let peer = Peer {
        hash: hash.clone(),
        out,
        alive: true,
        stalled: stalled.clone(),
        watching: Value::Null,
        visibility: 0,
        receipts: Default::default(),
        revoked: revoked.clone(),
    };
    {
        let mut users = hub.users.lock().unwrap();
        let peers = users.entry(id.clone()).or_default();
        peers.insert(key, peer);
        if peers.len() == 1 {
            hub.changed(&id, Change::Online);
        }
    }
    // Cover logout between the upgrade lookup and attachment to the session signal.
    if !matches!(Session::by_hash(&hub.pool, &hash, false).await, Ok(Some(u)) if u.id == id) {
        revoked.cancel();
    }
    let mut start = Instant::now();
    let mut count = 0;
    let mut active = None;
    let code = loop {
        let frame = tokio::select! {
            biased;
            _ = hub.stop.cancelled() => break Some(1001),
            _ = revoked.cancelled() => break Some(4001),
            _ = stalled.cancelled() => break None,
            msg = rx.recv() => match msg { Some(msg) => msg, None => break None },
            msg = ws.recv() => match msg {
                Some(Ok(Message::Pong(_))) => {
                    hub.users.lock().unwrap().get_mut(&id).unwrap()[&key].alive = true;
                    continue;
                }
                Some(Ok(Message::Ping(_))) => continue,
                Some(Ok(Message::Close(_))) => {
                    // Tungstenite queues the response to a client close until the next flush.
                    let _ = timeout(Duration::from_secs(2), ws.flush()).await;
                    break None;
                }
                None => break None,
                Some(Err(e)) => break match e.into_inner().downcast_ref::<Error>() {
                    Some(Error::Capacity(_)) => Some(1009),
                    Some(Error::Utf8(_)) => Some(1007),
                    _ => None,
                },
                Some(Ok(msg)) => {
                    if start.elapsed() >= Duration::from_secs(5) { start = Instant::now(); count = 0; }
                    count += 1;
                    if count > 150 { break Some(1008); }
                    let Message::Text(text) = msg else { continue };
                    if let Some(raw) = text.strip_prefix("watching:") {
                        hub.watch(&id, key, raw);
                    } else if matches!(text.as_str(), "focused" | "visible" | "hidden") || text.starts_with("received:") {
                        let mut users=hub.users.lock().unwrap();
                        let peer=&mut users.get_mut(&id).unwrap()[&key];
                        if let Some(tag)=text.strip_prefix("received:"){
                            if let Some(tx)=peer.receipts.remove(tag){let _=tx.send(());}
                        } else {
                            peer.visibility=match text.as_str(){"focused"=>2,"visible"=>1,_=>0};
                        }
                        continue;
                    } else { voice::message(&hub,&id,key,&mut active,&text); }
                    continue;
                }
            }
        };
        if !send(&mut ws, frame).await {
            break None;
        }
    };
    let ended = voice::disconnect(&hub, &id, key, active);
    drop(rx);
    if code == Some(4001)
        && let Some(frame) = ended
    {
        send(&mut ws, Message::Text(frame.to_string().into())).await;
    }
    hub.watch(&id, key, "");
    if let Some(code) = code {
        send(
            &mut ws,
            Message::Close(Some(CloseFrame {
                code,
                reason: Default::default(),
            })),
        )
        .await;
    }
    drop(ws);
    let _ = hub
        .stop
        .run_until_cancelled(timeout(Duration::from_secs(10), revoked.cancelled()))
        .await;
    let mut users = hub.users.lock().unwrap();
    let peers = users.get_mut(&id).unwrap();
    peers.shift_remove(&key);
    if peers.is_empty() {
        users.remove(&id);
        hub.changed(&id, Change::Online);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn full_queue_forces_only_the_slow_tab_to_reread_chat() {
        let hub = Hub::start(
            sqlx::postgres::PgPoolOptions::new()
                .connect_lazy("postgres://localhost/test")
                .unwrap(),
            None,
            &bot::Workers::default(),
        );
        let attach = || {
            let (out, rx) = mpsc::channel(1);
            let stalled = CancellationToken::new();
            let peer = Peer {
                hash: "session".into(),
                out,
                alive: true,
                stalled: stalled.clone(),
                revoked: CancellationToken::new(),
                watching: Value::Null,
                visibility: 0,
                receipts: Default::default(),
            };
            hub.users
                .lock()
                .unwrap()
                .entry("a".into())
                .or_default()
                .insert(Uuid::new_v4(), peer);
            (rx, stalled)
        };
        let (_slow, reconnect) = attach();
        let (mut fast, healthy) = attach();
        hub.notify("a", "rooms");
        assert_eq!(fast.try_recv().unwrap(), Message::Text("rooms".into()));
        assert!(!reconnect.is_cancelled());
        hub.notify("a", "chat:room");
        assert_eq!(fast.try_recv().unwrap(), Message::Text("chat:room".into()));
        assert!(!healthy.is_cancelled());
        assert!(reconnect.is_cancelled());
    }
}
