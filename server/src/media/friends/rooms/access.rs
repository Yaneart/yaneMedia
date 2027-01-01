use super::*;
use std::sync::atomic::{AtomicBool, Ordering};

const CONFLICT: Problem = Problem::Conflict("Conflict");

pub(super) struct Ticket {
    id: String,
    pub(super) expires: i64,
}

impl Ticket {
    fn new(at: i64) -> Self {
        Self {
            id: Uuid::new_v4().to_string(),
            expires: at + 600_000,
        }
    }

    fn value(&self) -> Value {
        json!({"invitationId":self.id,"expiresAt":self.expires})
    }

    fn valid(&self, id: &str, at: i64) -> bool {
        self.id == id && self.expires > at
    }
}

#[derive(Clone)]
pub(super) struct WatchRequest {
    owner: String,
    target: String,
    sender: String,
    watch: String,
    room: Option<String>,
    generation: u64,
    title: String,
    expires: i64,
}

impl WatchRequest {
    pub(super) fn current(&self, hub: &Hub, rooms: &Rooms, at: i64) -> bool {
        self.expires > at
            && hub
                .watching(&self.target)
                .is_some_and(|w| w["watchId"] == self.watch)
            && self.room.as_ref().is_none_or(|id| {
                rooms.get(id).is_some_and(|r| {
                    r.expires > at
                        && r.generation == self.generation
                        && r.members.contains_key(&self.target)
                        && !r.members.contains_key(&self.sender)
                        && !r.invites.contains_key(&self.sender)
                })
            })
    }

    pub(super) fn notify(&self, hub: &Hub) {
        hub.notify(&self.owner, "rooms");
        hub.notify(&self.sender, "rooms");
    }
}

impl Room {
    pub(super) fn closed(&self, hub: &Hub) {
        self.call.end(hub, self.content["id"].as_str().unwrap());
        self.notify(hub);
        for user in self.invites.keys() {
            hub.notify(user, "rooms");
        }
    }

    fn finish(&mut self, hub: &Hub, user: &str, outcome: &'static str) {
        if self.invites.shift_remove(user).is_some() {
            self.outcomes.insert(user.to_owned(), json!(outcome));
            hub.notify(user, "rooms");
            hub.notify(&self.owner, "rooms");
        }
    }

    pub(super) fn expire(&mut self, hub: &Hub, at: i64) {
        let expired: Vec<_> = self
            .invites
            .iter()
            .filter(|(_, t)| t.expires <= at)
            .map(|(u, _)| u.clone())
            .collect();
        for user in expired {
            self.finish(hub, &user, "expired");
        }
        if self.link.as_ref().is_some_and(|t| t.expires <= at) {
            self.link = None;
            hub.notify(&self.owner, "rooms");
        }
    }

    fn title(&self) -> &str {
        self.content["title"]
            .as_str()
            .unwrap_or_else(|| self.content["mediaRef"].as_str().unwrap())
    }

    fn invite(&mut self, hub: &Hub, user: &str, at: i64) -> Value {
        if let Some(t) = self.invites.get(user).filter(|t| t.expires > at) {
            return t.value();
        }
        let t = Ticket::new(at);
        #[cfg(feature = "contract-notifications")]
        hub.social(
            user,
            &self.owner,
            "invite",
            Some(self.title().to_owned()),
            Some(t.expires),
        );
        self.outcomes.remove(user);
        hub.notify(&self.owner, "rooms");
        hub.notify(user, "rooms");
        let result = t.value();
        self.invites.insert(user.to_owned(), t);
        result
    }
}

// Only a revocation between this guest and one of these members can invalidate SQL.
// The handler owns the check. Cancellation leaves only a weak reference until cleanup.
pub(super) struct Check {
    guest: String,
    members: Vec<String>,
    revoked: AtomicBool,
}

impl Check {
    pub(super) fn revoked(&self) -> bool {
        self.revoked.load(Ordering::Relaxed)
    }
}

impl State {
    pub(super) fn check(&mut self, guest: &str, members: Vec<String>) -> Arc<Check> {
        let check = Arc::new(Check {
            guest: guest.to_owned(),
            members,
            revoked: AtomicBool::new(false),
        });
        self.checks.push(Arc::downgrade(&check));
        check
    }

    pub(super) fn profile_ids(&self, user: &str) -> Vec<String> {
        let mut ids = indexmap::IndexSet::new();
        for r in self.requests.values().filter(|r| r.owner == user) {
            ids.insert(r.sender.clone());
        }
        for room in self.rooms.values() {
            if room.members.contains_key(user) {
                ids.extend(room.members.keys().cloned());
            }
            if room.invites.contains_key(user) {
                ids.insert(room.owner.clone());
            }
        }
        ids.into_iter().collect()
    }

    pub(super) fn list(&self, user: &str, profiles: &[Value], at: i64) -> Value {
        let profile = |id: &str| profiles.iter().find(|p| p["userId"] == id);
        let mut invitations = vec![];
        for room in self.rooms.values() {
            if let Some(ticket) = room.invites.get(user)
                && let Some(sender) = profile(&room.owner)
            {
                let mut item = ticket.value();
                for field in ["id", "code", "mediaRef", "episode", "binding"] {
                    if let Some(v) = room.content.get(field) {
                        item[field] = v.clone();
                    }
                }
                item["title"] = json!(room.title());
                item["sender"] = sender.clone();
                invitations.push(item);
            }
        }
        let rooms = current(&self.rooms, user)
            .map(|room| {
                let members = profiles
                    .iter()
                    .filter(|p| room.members.contains_key(p["userId"].as_str().unwrap()))
                    .cloned()
                    .collect();
                room.summary(user, members, at)
            })
            .into_iter()
            .collect::<Vec<_>>();
        let mut result = json!({"rooms":rooms,"invitations":invitations});
        let mut requests = vec![];
        let mut requested = vec![];
        for (id, r) in &self.requests {
            if r.sender == user {
                requested.push(&r.watch);
            }
            if r.owner == user
                && let Some(sender) = profile(&r.sender)
            {
                requests.push(json!({"id":id,"title":r.title,"existing":r.room.is_some(),"sender":sender,"expiresAt":r.expires}));
            }
        }
        if !requests.is_empty() {
            result["requests"] = json!(requests);
        }
        if !requested.is_empty() {
            result["requested"] = json!(requested);
        }
        result
    }
}

pub(in crate::media::friends) fn revoke(hub: &Hub, actor: &str, target: &str, action: &str) {
    let mut state = hub.rooms.lock().unwrap();
    for check in state.checks.iter().filter_map(|c| c.upgrade()) {
        if (check.guest == actor && check.members.iter().any(|m| m == target))
            || (check.guest == target && check.members.iter().any(|m| m == actor))
        {
            check.revoked.store(true, Ordering::Relaxed);
        }
    }
    state.requests.retain(|_, r| {
        let users = [r.owner.as_str(), &r.target, &r.sender];
        if users.contains(&actor) && users.contains(&target) {
            r.notify(hub);
            false
        } else {
            true
        }
    });
    for room in state.rooms.values_mut() {
        let a = room.members.contains_key(actor);
        let b = room.members.contains_key(target);
        if (!a && !b) || (action == "remove" && room.owner != actor && room.owner != target) {
            continue;
        }
        if a {
            room.finish(hub, target, "unavailable");
        }
        if b {
            room.finish(hub, actor, "unavailable");
        }
        room.notify(hub);
        if a && b {
            room.remove_viewer(
                hub,
                if room.owner == target { actor } else { target },
                now(),
            );
        }
    }
}

fn forbidden() -> Response {
    error(S::FORBIDDEN, "ACTION_FORBIDDEN", "Forbidden")
}

fn done() -> Response {
    S::NO_CONTENT.into_response()
}

fn v4(v: &Value) -> Result<&str, Problem> {
    v.as_str()
        .filter(|s| uuid(s) && s.as_bytes()[14] == b'4')
        .ok_or(http::INVALID)
}

fn local(hub: &Hub, user: &str, op: &str, id: &str, ticket: &str) -> Result<Response, Problem> {
    let mut state = hub.rooms.lock().unwrap();
    let at = now();
    if op == "reject" {
        pending(&state, hub, user, id, at)?;
        state.requests.shift_remove(id).unwrap().notify(hub);
        return Ok(done());
    }
    let room = active(hub, &mut state.rooms, id, at)?;
    if op == "decline" {
        if !room.invites.get(user).is_some_and(|t| t.valid(ticket, at)) {
            return Err(Problem::Missing);
        }
        room.finish(hub, user, "declined");
        return Ok(done());
    }
    if !room.members.contains_key(user) {
        return Err(Problem::Missing);
    }
    if room.owner != user {
        return Ok(forbidden());
    }
    if op == "link" {
        if room.link.as_ref().is_none_or(|t| t.expires <= at) {
            room.link = Some(Ticket::new(at));
            hub.notify(user, "rooms");
        }
        return Ok(data(room.link.as_ref().unwrap().value()));
    }
    room.link = None;
    hub.notify(user, "rooms");
    Ok(done())
}

fn pending<'a>(
    state: &'a State,
    hub: &Hub,
    user: &str,
    id: &str,
    at: i64,
) -> Result<&'a WatchRequest, Problem> {
    state
        .requests
        .get(id)
        .filter(|r| r.owner == user && r.current(hub, &state.rooms, at))
        .ok_or(Problem::Missing)
}

fn request(hub: &Hub, sender: &str, target: String, watch: &str) -> Result<WatchRequest, Problem> {
    let mut state = hub.rooms.lock().unwrap();
    let at = now();
    cleanup(hub, &mut state, at);
    let w = hub
        .watching(&target)
        .filter(|w| w["watchId"] == watch)
        .ok_or(Problem::Missing)?;
    let room = w["roomId"].as_str().filter(|s| !s.is_empty());
    let mut generation = 0;
    let mut owner = target.clone();
    let mut title = w["title"].as_str().unwrap();
    if let Some(id) = room {
        let r = state
            .rooms
            .get(id)
            .filter(|r| r.members.contains_key(&target))
            .ok_or(Problem::Missing)?;
        generation = r.generation;
        owner = r.owner.clone();
        if let Some(t) = r.content["title"].as_str() {
            title = t;
        }
    }
    Ok(WatchRequest {
        owner,
        target,
        sender: sender.to_owned(),
        watch: watch.to_owned(),
        room: room.map(str::to_owned),
        generation,
        title: title.to_owned(),
        expires: at + 120_000,
    })
}

async fn allowed(
    hub: &Hub,
    guest: &str,
    owner: &str,
    target: Option<&str>,
    members: &[String],
) -> Result<bool, Problem> {
    Ok(sqlx::query_scalar(
        "select ($3::uuid is null or exists(select from shared_watching where user_id=$3::uuid))
        and not exists (
            select from unnest(array[$2::uuid,$3::uuid]) as peer(id)
            where peer.id is not null and not exists (
                select from friendships where accepted_at is not null and
                ((requester_id=$1::uuid and recipient_id=peer.id) or (recipient_id=$1::uuid and requester_id=peer.id))))
        and not exists (select from user_blocks where
            (blocker_id=$1::uuid and blocked_id=any($4::text[]::uuid[]))
            or (blocked_id=$1::uuid and blocker_id=any($4::text[]::uuid[])))")
        .bind(guest).bind(owner).bind(target).bind(members).fetch_one(&hub.pool).await?)
}

fn decide(
    state: &mut State,
    hub: &Hub,
    req: WatchRequest,
    op: &str,
    id: &str,
    at: i64,
) -> Result<Response, Problem> {
    if !req.current(hub, &state.rooms, at) {
        return Err(CONFLICT);
    }
    if op == "requests" {
        if state
            .requests
            .values()
            .any(|r| r.owner == req.owner && r.sender == req.sender)
        {
            return Err(CONFLICT);
        }
        #[cfg(feature = "contract-notifications")]
        hub.social(
            &req.owner,
            &req.sender,
            "join",
            Some(req.title.clone()),
            Some(req.expires),
        );
        req.notify(hub);
        state.requests.insert(Uuid::new_v4().to_string(), req);
    } else {
        pending(state, hub, &req.owner, id, at)?;
        let room = if let Some(room) = &req.room {
            active(hub, &mut state.rooms, room, at)?
        } else {
            let watch = hub
                .watching(&req.owner)
                .filter(|w| w["watchId"] == req.watch)
                .ok_or(CONFLICT)?;
            let mut content: Value = watch["content"]
                .as_str()
                .and_then(|s| serde_json::from_str(s).ok())
                .ok_or(CONFLICT)?;
            let fields = content.as_object_mut().ok_or(CONFLICT)?;
            fields.remove("replaceRoomId");
            fields.insert("control".into(), json!("owner"));
            let content = validate(content).map_err(|_| CONFLICT)?;
            switch(hub, &mut state.rooms, &req.owner, None, at)?;
            insert(hub, &mut state.rooms, &req.owner, content, at)
        };
        room.invite(hub, &req.sender, at);
        state.requests.shift_remove(id);
        req.notify(hub);
    }
    Ok(done())
}

pub(super) async fn handle(
    hub: &Hub,
    user: &str,
    op: &str,
    id: &str,
    req: Request,
) -> Result<Response, Problem> {
    let body = if matches!(op, "approve" | "reject" | "link" | "revoke") {
        if let Err(r) = check_empty_command(req).await {
            return Ok(r);
        }
        Value::Null
    } else {
        match auth::json_body(req).await {
            Ok((_, body)) => body,
            Err(r) => return Ok(r),
        }
    };
    let mut ticket = "";
    if matches!(op, "join" | "decline") {
        ticket = v4(&body["invitationId"])?;
        if let Some(v) = body.get("replaceRoomId") {
            v4(v)?;
        }
    }
    if matches!(op, "reject" | "link" | "revoke" | "decline") {
        return local(hub, user, op, id, ticket);
    }
    let peer = || {
        body["userId"]
            .as_str()
            .filter(|s| uuid(s))
            .map(str::to_ascii_lowercase)
            .ok_or(http::INVALID)
    };
    let watch = match op {
        "requests" => Some(request(hub, user, peer()?, v4(&body["watchId"])?)?),
        "approve" => Some(pending(&hub.rooms.lock().unwrap(), hub, user, id, now())?.clone()),
        _ => None,
    };
    let guest = if op == "invite" {
        peer()?
    } else {
        watch
            .as_ref()
            .map_or_else(|| user.to_owned(), |r| r.sender.clone())
    };
    let room_id = match &watch {
        Some(r) => r.room.as_deref(),
        None => Some(id),
    };
    let valid = |room: &Room, at| {
        room.link.as_ref().is_some_and(|t| t.valid(ticket, at))
            || room.invites.get(user).is_some_and(|t| t.valid(ticket, at))
    };
    // Recheck after SQL. A concurrent join can introduce a blocked peer, even on the same link.
    for attempt in 0..2 {
        let (owner, check) = {
            let mut state = hub.rooms.lock().unwrap();
            let at = now();
            let (owner, members) = if let Some(key) = room_id {
                let room = active(hub, &mut state.rooms, key, at)?;
                if op == "invite" {
                    if !room.members.contains_key(user) {
                        return Err(Problem::Missing);
                    }
                    if room.owner != user {
                        return Ok(forbidden());
                    }
                    if room.members.contains_key(&guest) {
                        return Err(CONFLICT);
                    }
                }
                if op == "join" && !valid(room, at) {
                    return Err(Problem::Missing);
                }
                (
                    room.owner.clone(),
                    room.members.keys().cloned().collect::<Vec<_>>(),
                )
            } else {
                let owner = watch.as_ref().unwrap().owner.clone();
                (owner.clone(), vec![owner])
            };
            (owner, state.check(&guest, members))
        };
        if !allowed(
            hub,
            &guest,
            &owner,
            watch.as_ref().map(|r| r.target.as_str()),
            &check.members,
        )
        .await?
        {
            return Ok(forbidden());
        }
        let mut state = hub.rooms.lock().unwrap();
        let at = now();
        let changed = check.revoked()
            || match room_id {
                Some(key) => active(hub, &mut state.rooms, key, at)?
                    .members
                    .keys()
                    .ne(check.members.iter()),
                None => false,
            };
        if changed {
            if attempt == 0 {
                continue;
            }
            return Err(CONFLICT);
        }
        if let Some(r) = watch {
            return decide(&mut state, hub, r, op, id, at);
        }
        let room = active(hub, &mut state.rooms, id, at)?;
        if op == "invite" {
            return Ok(data(room.invite(hub, &guest, at)));
        }
        if !valid(room, at) {
            return Err(Problem::Missing);
        }
        if room.members.contains_key(user) {
            return Ok(data(room.snapshot(at)));
        }
        switch(
            hub,
            &mut state.rooms,
            user,
            body["replaceRoomId"].as_str(),
            at,
        )?;
        let room = &mut state.rooms[id];
        room.invites.shift_remove(user);
        room.outcomes.remove(user);
        room.members.insert(user.to_owned(), Viewer::new(at));
        room.notify(hub);
        return Ok(data(room.snapshot(at)));
    }
    Err(CONFLICT)
}
