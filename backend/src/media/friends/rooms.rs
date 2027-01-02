use super::*;
use ::uuid::Uuid;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use indexmap::IndexMap;
use std::time::Duration;

const OWNER_TIMEOUT: i64 = 180_000;
type Members = IndexMap<String, Viewer>;
mod access;
mod chat;
mod playback;
pub(super) mod voice;
pub(super) use access::revoke;
use access::{Ticket, WatchRequest};
use playback::{Clock, Viewer};

#[derive(Default)]
pub(super) struct State {
    rooms: Rooms,
    requests: IndexMap<String, WatchRequest>,
    checks: Vec<std::sync::Weak<access::Check>>,
}

type Rooms = IndexMap<String, Room>;

pub(super) struct Room {
    content: Value,
    owner: String,
    expires: i64,
    members: Members,
    chat: chat::Chat,
    call: voice::Call,
    clock: Clock,
    generation: u64,
    wait: bool,
    held_at: Option<i64>,
    waiting_for: Vec<String>,
    invites: IndexMap<String, Ticket>,
    link: Option<Ticket>,
    outcomes: serde_json::Map<String, Value>,
}

fn now() -> i64 {
    (catalog::http::now().unix_timestamp_nanos() / 1_000_000) as i64
}

impl Room {
    fn notify(&self, hub: &Hub) {
        for user in self.members.keys() {
            hub.notify(user, "rooms");
        }
    }

    fn snapshot(&self, at: i64) -> Value {
        let mut value = self.content.clone();
        value["playback"] = json!(self.clock);
        value["ownerId"] = json!(self.owner);
        value["expiresAt"] = json!(self.expires);
        value["members"] = json!(self.members.keys().collect::<Vec<_>>());
        value["serverTime"] = json!(at);
        value
    }

    fn summary(&self, user: &str, profiles: Vec<Value>, at: i64) -> Value {
        let mut value = self.content.clone();
        value["playback"] = json!(self.clock);
        if value["title"].is_null() {
            value["title"] = value["mediaRef"].clone();
        }
        value["members"] = Value::Array(profiles);
        value["owner"] = json!(user == self.owner);
        if user == self.owner {
            value["sent"] = json!(self.invites.keys().collect::<Vec<_>>());
            value["outcomes"] = Value::Object(self.outcomes.clone());
            if let Some(link) = &self.link {
                value["linkExpiresAt"] = json!(link.expires);
            }
        }
        value["generation"] = json!(self.generation);
        value["wait"] = json!(self.wait);
        value["waitingFor"] = json!(self.waiting_for);
        value["statuses"] = self
            .members
            .iter()
            .map(|(id, v)| (id.clone(), json!(v.status)))
            .collect();
        value["serverTime"] = json!(at);
        value
    }
}

fn cleanup(hub: &Hub, state: &mut State, at: i64) {
    state.checks.retain(|c| c.strong_count() > 0);
    state.requests.retain(|_, r| {
        if r.current(hub, &state.rooms, at) {
            return true;
        }
        r.notify(hub);
        false
    });
    state.rooms.retain(|_, room| {
        if room.expires <= at {
            room.closed(hub);
            return false;
        }
        if room.evaluate(at, false) {
            room.notify(hub);
        }
        room.expire(hub, at);
        true
    });
}

pub(super) fn start(hub: &Hub) {
    let hub = hub.clone();
    hub.tasks.clone().spawn(async move {
        while hub
            .stop
            .run_until_cancelled(tokio::time::sleep(Duration::from_secs(2)))
            .await
            .is_some()
        {
            cleanup(&hub, &mut hub.rooms.lock().unwrap(), now());
        }
    });
}

fn current<'a>(rooms: &'a Rooms, user: &str) -> Option<&'a Room> {
    rooms.values().find(|room| room.members.contains_key(user))
}

async fn list(hub: &Hub, user: &str) -> Result<Response, Problem> {
    // Never hold the room lock across SQL. Recheck membership before returning profiles.
    loop {
        let ids = {
            let mut state = hub.rooms.lock().unwrap();
            let at = now();
            cleanup(hub, &mut state, at);
            let ids = state.profile_ids(user);
            if ids.is_empty() {
                return Ok(data(state.list(user, &[], at)));
            }
            ids
        };
        let profiles = sqlx::query_scalar::<_, String>(
            "select json_build_object(
            'userId',id,'displayName',display_name,'handle',handle,
            'avatarUrl','/api/v1/profile-assets/avatar_'||avatar_asset_id||'.webp')::text
            from users where id=any($1::text[]::uuid[])",
        )
        .bind(&ids)
        .fetch_all(&hub.pool)
        .await?;
        let profiles = profiles
            .iter()
            .map(|row| serde_json::from_str(row))
            .collect::<Result<Vec<Value>, _>>()
            .map_err(|_| Problem::Internal)?;
        let mut state = hub.rooms.lock().unwrap();
        let at = now();
        cleanup(hub, &mut state, at);
        if state.profile_ids(user) == ids {
            return Ok(data(state.list(user, &profiles, at)));
        }
    }
}

fn validate(mut body: Value) -> Result<Value, Problem> {
    validate_binding(&body)?;
    if !matches!(body["control"].as_str(), Some("all" | "owner"))
        || !body["mediaRef"].as_str().is_some_and(http::valid_ref)
        || body.get("title").is_some_and(|v| {
            !v.as_str()
                .is_some_and(|s| (1..=300).contains(&auth::dto_length(s)))
        })
        || body.get("replaceRoomId").is_some_and(|v| {
            !v.as_str()
                .is_some_and(|s| uuid(s) && s.as_bytes()[14] == b'4')
        })
    {
        return Err(http::INVALID);
    }
    let episode = body.get_mut("episode").ok_or(http::INVALID)?;
    if !episode.is_null() {
        validate_episode(episode)?;
    }
    body.as_object_mut().unwrap().retain(|k, _| {
        matches!(
            k.as_str(),
            "control" | "mediaRef" | "title" | "binding" | "episode" | "replaceRoomId"
        )
    });
    Ok(body)
}

fn validate_binding(body: &Value) -> Result<(), Problem> {
    static BINDING: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
        r"(?-u)^(?:torrent:[a-f0-9]{40}:[1-9]\d{0,8}:[1-9]\d{0,11}|ani:[1-9]\d{0,9}:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$"
    ).unwrap()
    });
    if body
        .get("binding")
        .is_some_and(|v| !v.as_str().is_some_and(|s| BINDING.is_match(s)))
    {
        return Err(http::INVALID);
    }
    Ok(())
}

fn validate_episode(episode: &mut Value) -> Result<(), Problem> {
    let fields = episode.as_object_mut().ok_or(http::INVALID)?;
    fields.retain(|k, _| {
        matches!(
            k.as_str(),
            "episodeNumber" | "seasonNumber" | "absoluteEpisodeNumber"
        )
    });
    if episode["episodeNumber"].is_null()
        || episode
            .as_object()
            .unwrap()
            .values()
            .any(|n| !n.is_null() && !n.as_f64().is_some_and(|x| x >= 0. && x.fract() == 0.))
    {
        return Err(http::INVALID);
    }
    Ok(())
}

fn leave(hub: &Hub, rooms: &mut Rooms, id: &str, user: &str) {
    let room = &mut rooms[id];
    if user == room.owner {
        room.closed(hub);
        rooms.shift_remove(id);
    } else {
        room.notify(hub);
        room.remove_viewer(hub, user, now());
    }
}

fn create(hub: &Hub, user: &str, mut content: Value) -> Result<Response, Problem> {
    let mut state = hub.rooms.lock().unwrap();
    let at = now();
    let replace = content.as_object_mut().unwrap().remove("replaceRoomId");
    switch(
        hub,
        &mut state.rooms,
        user,
        replace.as_ref().and_then(Value::as_str),
        at,
    )?;
    let room = insert(hub, &mut state.rooms, user, content, at);
    Ok(response(S::CREATED, json!({"data":room.snapshot(at)})))
}

fn switch(
    hub: &Hub,
    rooms: &mut Rooms,
    user: &str,
    replace: Option<&str>,
    at: i64,
) -> Result<(), Problem> {
    if let Some((id, _)) = rooms
        .iter()
        .find(|(_, r)| r.expires > at && r.members.contains_key(user))
    {
        if replace != Some(id) {
            return Err(Problem::Conflict("Вы уже в другой комнате"));
        }
        let id = id.clone();
        leave(hub, rooms, &id, user);
    }
    Ok(())
}

fn insert<'a>(
    hub: &Hub,
    rooms: &'a mut Rooms,
    user: &str,
    mut content: Value,
    at: i64,
) -> &'a mut Room {
    let code = loop {
        let code = URL_SAFE_NO_PAD.encode(&Uuid::new_v4().as_bytes()[..6]);
        if rooms.values().all(|r| r.content["code"] != code) {
            break code;
        }
    };
    let id = Uuid::new_v4().to_string();
    content["id"] = json!(id);
    content["code"] = json!(code);
    let room = Room {
        clock: Clock {
            updated_at: at,
            ..Default::default()
        },
        generation: 0,
        held_at: None,
        waiting_for: vec![],
        wait: false,
        content,
        owner: user.to_owned(),
        expires: at + OWNER_TIMEOUT,
        invites: Default::default(),
        link: None,
        outcomes: Default::default(),
        chat: Default::default(),
        call: Default::default(),
        members: IndexMap::from([(user.to_owned(), Viewer::new(at))]),
    };
    room.notify(hub);
    rooms.entry(id).or_insert(room)
}

fn active<'a>(hub: &Hub, rooms: &'a mut Rooms, id: &str, at: i64) -> Result<&'a mut Room, Problem> {
    if rooms.get(id).is_some_and(|room| room.expires <= at) {
        rooms.shift_remove(id).unwrap().closed(hub);
        return Err(Problem::Missing);
    }
    rooms.get_mut(id).ok_or(Problem::Missing)
}

fn command(hub: &Hub, user: &str, op: &str, id: &str) -> Result<Response, Problem> {
    let rooms = &mut hub.rooms.lock().unwrap().rooms;
    let at = now();
    let room = active(hub, rooms, id, at)?;
    if !room.members.contains_key(user) {
        return Err(Problem::Missing);
    }
    if op == "end" && user != room.owner {
        return Ok(error(S::FORBIDDEN, "ACTION_FORBIDDEN", "Forbidden"));
    }
    if matches!(op, "leave" | "end") {
        leave(hub, rooms, id, user);
        return Ok(S::NO_CONTENT.into_response());
    }
    if op == "reconnect" && user == room.owner {
        room.expires = at + OWNER_TIMEOUT;
    }
    Ok(data(room.snapshot(at)))
}

pub(super) async fn handle(
    hub: &Hub,
    user: &str,
    op: &str,
    id: Option<&str>,
    req: Request,
) -> Result<Response, Problem> {
    if op == "rooms" {
        if req.method() != Method::POST {
            return list(hub, user).await;
        }
        return match auth::json_body(req).await {
            Ok((_, body)) => create(hub, user, validate(body)?),
            Err(r) => Ok(r),
        };
    }
    if matches!(op, "chat" | "reactions") {
        return chat::handle(hub, user, op, id.ok_or(Problem::Missing)?, req).await;
    }
    if matches!(op, "control" | "waiting" | "status" | "playback") {
        let (_, body) = match auth::json_body(req).await {
            Ok(pair) => pair,
            Err(r) => return Ok(r),
        };
        return playback::handle(hub, user, op, id.ok_or(Problem::Missing)?, body);
    }
    if !matches!(op, "state" | "reconnect" | "leave" | "end") {
        return access::handle(hub, user, op, id.unwrap_or_default(), req).await;
    }
    if req.method() == Method::POST
        && let Err(r) = check_empty_command(req).await
    {
        return Ok(r);
    }
    command(hub, user, op, id.ok_or(Problem::Missing)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hub() -> Hub {
        Hub::start(
            sqlx::postgres::PgPoolOptions::new()
                .connect_lazy("postgres://localhost/test")
                .unwrap(),
            None,
            &bot::Workers::default(),
        )
    }

    fn movie() -> Value {
        json!({"mediaRef":"tmdb:1","episode":null,"control":"all"})
    }

    #[tokio::test]
    async fn unrelated_revocation_does_not_invalidate_entry() {
        let hub = hub();
        let check = hub
            .rooms
            .lock()
            .unwrap()
            .check("guest", vec!["owner".into(), "viewer".into()]);
        revoke(&hub, "other", "stranger", "block");
        revoke(&hub, "guest", "stranger", "remove");
        assert!(!check.revoked());
        revoke(&hub, "viewer", "guest", "block");
        assert!(check.revoked());
        drop(check);
        let mut state = hub.rooms.lock().unwrap();
        cleanup(&hub, &mut state, now());
        assert!(state.checks.is_empty());
    }

    #[tokio::test]
    async fn viewer_cannot_extend_or_end_and_can_leave() {
        let hub = hub();
        assert_eq!(
            create(&hub, "owner", movie())
                .unwrap_or_else(IntoResponse::into_response)
                .status(),
            S::CREATED
        );
        let id = {
            let rooms = &mut hub.rooms.lock().unwrap().rooms;
            let (id, room) = rooms.first_mut().unwrap();
            room.members.insert("guest".into(), Viewer::new(now()));
            room.expires = now() + 5000;
            let list = room.summary("guest", vec![], now());
            assert_eq!(list["owner"], false);
            assert!(list.get("sent").is_none() && list.get("outcomes").is_none());
            id.clone()
        };
        let expires = hub.rooms.lock().unwrap().rooms[&id].expires;
        assert_eq!(
            command(&hub, "guest", "reconnect", &id)
                .unwrap_or_else(IntoResponse::into_response)
                .status(),
            S::OK
        );
        assert_eq!(hub.rooms.lock().unwrap().rooms[&id].expires, expires);
        assert_eq!(
            command(&hub, "guest", "end", &id)
                .unwrap_or_else(IntoResponse::into_response)
                .status(),
            S::FORBIDDEN
        );
        assert_eq!(
            command(&hub, "guest", "leave", &id)
                .unwrap_or_else(IntoResponse::into_response)
                .status(),
            S::NO_CONTENT
        );
        assert!(matches!(
            command(&hub, "guest", "state", &id),
            Err(Problem::Missing)
        ));
        assert_eq!(
            hub.rooms.lock().unwrap().rooms[&id].snapshot(now())["members"],
            json!(["owner"])
        );
    }

    #[tokio::test]
    async fn only_current_voice_sender_can_trigger_expiry_before_timer() {
        let hub = hub();
        let tab = Uuid::new_v4();
        let mut active = None;
        assert!(create(&hub, "owner", movie()).is_ok());
        let id = hub.rooms.lock().unwrap().rooms.first().unwrap().0.clone();
        let signal = |kind, attempt| json!({"room":id,"type":kind,"attempt":attempt}).to_string();
        voice::message(&hub, "owner", tab, &mut active, &signal("join", "new"));
        assert_eq!(active.as_ref(), Some(&id));
        hub.rooms.lock().unwrap().rooms[&id].expires = now();
        voice::message(
            &hub,
            "owner",
            Uuid::new_v4(),
            &mut None,
            &signal("ice", "new"),
        );
        voice::message(&hub, "owner", tab, &mut active, &signal("ice", "old"));
        assert!(hub.rooms.lock().unwrap().rooms.contains_key(&id));
        voice::message(&hub, "owner", tab, &mut active, &signal("ice", "new"));
        assert!(hub.rooms.lock().unwrap().rooms.is_empty());
    }

    #[tokio::test]
    async fn reads_remove_expired_rooms_before_timer() {
        let hub = hub();
        for op in ["list", "state"] {
            assert!(create(&hub, "owner", movie()).is_ok());
            let id = {
                let rooms = &mut hub.rooms.lock().unwrap().rooms;
                let (id, room) = rooms.first_mut().unwrap();
                room.expires = now();
                id.clone()
            };
            if op == "list" {
                assert!(list(&hub, "owner").await.is_ok());
            } else {
                assert!(matches!(
                    command(&hub, "owner", op, &id),
                    Err(Problem::Missing)
                ));
            }
            assert!(hub.rooms.lock().unwrap().rooms.is_empty());
        }
    }

    #[tokio::test]
    async fn head_only_lists_rooms() {
        let hub = hub();
        let req = Request::builder()
            .method(Method::HEAD)
            .header(CONTENT_TYPE, "application/json")
            .body(axum::body::Body::from(movie().to_string()))
            .unwrap();
        let result = handle(&hub, "owner", "rooms", None, req)
            .await
            .unwrap_or_else(IntoResponse::into_response);
        assert_eq!(result.status(), S::OK);
        assert!(hub.rooms.lock().unwrap().rooms.is_empty());
    }

    #[tokio::test]
    async fn concurrent_tabs_create_only_once() {
        let hub = hub();
        let result = std::thread::scope(|scope| {
            let first = scope.spawn(|| create(&hub, "owner", movie()));
            let second = create(&hub, "owner", movie());
            [first.join().unwrap(), second]
        });
        assert_eq!(result.iter().filter(|r| r.is_ok()).count(), 1);
        assert!(
            result
                .iter()
                .any(|r| matches!(r, Err(Problem::Conflict(_))))
        );
        assert_eq!(hub.rooms.lock().unwrap().rooms.len(), 1);
    }
}
