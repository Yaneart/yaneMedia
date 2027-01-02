use super::*;
use aws_lc_rs::hmac::{self, HMAC_SHA1_FOR_LEGACY_USE_ONLY, HMAC_SHA256, Key};
use base64::engine::general_purpose::STANDARD;

pub(in crate::media::friends) struct Turn {
    host: String,
    quota: Key,
    credential: Key,
}

impl Turn {
    pub(in crate::media::friends) fn load() -> Option<Self> {
        let host = std::env::var("TURN_HOST").unwrap_or_default();
        let file = std::env::var("TURN_CONFIG_FILE").unwrap_or_default();
        if host.is_empty() && file.is_empty() {
            return None;
        }
        assert!(
            !host.is_empty() && !file.is_empty(),
            "TURN_HOST and TURN_CONFIG_FILE must be set together"
        );
        let config = std::fs::read_to_string(file).expect("Cannot read TURN config");
        Some(Self::parse(host, &config).expect("Invalid TURN secret file"))
    }

    fn parse(host: String, config: &str) -> Option<Self> {
        let secret = http::trim(config)
            .strip_prefix("static-auth-secret=")?
            .as_bytes();
        if secret.len() != 64 || !secret.iter().all(|b| matches!(b,b'0'..=b'9'|b'a'..=b'f')) {
            return None;
        }
        Some(Self {
            host,
            quota: Key::new(HMAC_SHA256, secret),
            credential: Key::new(HMAC_SHA1_FOR_LEGACY_USE_ONLY, secret),
        })
    }

    fn issue(&self, user: &str) -> Value {
        let tag = hmac::sign(&self.quota, user.as_bytes());
        use std::fmt::Write;
        let mut id = String::with_capacity(24);
        for b in &tag.as_ref()[..12] {
            write!(&mut id, "{b:02x}").unwrap();
        }
        let username = format!("{}:{id}", now() / 1000 + 6 * 3600);
        json!({
            "urls": (["udp","tcp"].map(|t| format!("turn:{}:3478?transport={t}", self.host))),
            "username": username,
            "credential": STANDARD.encode(hmac::sign(&self.credential,username.as_bytes()).as_ref())
        })
    }
}

#[derive(Default)]
pub(super) struct Call(IndexMap<String, Participant>);

struct Participant {
    user: String,
    tab: Uuid,
    attempt: Option<String>,
}

impl Participant {
    fn describe(&self) -> Value {
        let mut info = json!({"user":self.user});
        if let Some(a) = &self.attempt {
            info["peerAttempt"] = json!(a);
        }
        info
    }

    fn frame(&self, room: &str, kind: &str) -> Value {
        let mut msg = json!({"room":room,"type":kind});
        if let Some(attempt) = &self.attempt {
            msg["attempt"] = json!(attempt);
        }
        msg
    }

    fn send(&self, hub: &Hub, room: &str, kind: &str, fields: Value) {
        let mut msg = self.frame(room, kind);
        if let Value::Object(extra) = fields {
            msg.as_object_mut().unwrap().extend(extra);
        }
        hub.signal(&self.user, self.tab, msg);
    }
}

impl Call {
    pub(super) fn end(&self, hub: &Hub, id: &str) {
        for peer in self.0.values() {
            peer.send(hub, id, "ended", Value::Null);
        }
    }

    pub(super) fn remove(
        &mut self,
        hub: &Hub,
        id: &str,
        user: &str,
        notify: bool,
    ) -> Option<Value> {
        let sender = self.0.shift_remove(user)?;
        if notify {
            sender.send(hub, id, "ended", Value::Null);
        }
        for peer in self.0.values() {
            peer.send(hub, id, "left", json!({"user":user}));
        }
        Some(sender.frame(id, "ended"))
    }
}

pub(in crate::media::friends) fn disconnect(
    hub: &Hub,
    user: &str,
    tab: Uuid,
    active: Option<String>,
) -> Option<Value> {
    let id = active?;
    let mut state = hub.rooms.lock().unwrap();
    let call = &mut state.rooms.get_mut(&id)?.call;
    if call.0.get(user)?.tab != tab {
        return None;
    }
    call.remove(hub, &id, user, false)
}

pub(in crate::media::friends) fn message(
    hub: &Hub,
    user: &str,
    tab: Uuid,
    active: &mut Option<String>,
    raw: &str,
) {
    let Ok(data) = serde_json::from_str::<Value>(raw) else {
        return;
    };
    let (Some(id), Some(kind)) = (data["room"].as_str(), data["type"].as_str()) else {
        return;
    };
    if id.encode_utf16().count() > 64 {
        return;
    }
    let attempt = match data.get("attempt") {
        None => None,
        Some(Value::String(s)) if !s.is_empty() && s.encode_utf16().count() <= 64 => {
            Some(s.clone())
        }
        _ => return,
    };
    let mut state = hub.rooms.lock().unwrap();
    if kind != "join"
        && !state
            .rooms
            .get(id)
            .and_then(|room| room.call.0.get(user))
            .is_some_and(|sender| sender.tab == tab && sender.attempt == attempt)
    {
        return;
    }
    let current = super::active(hub, &mut state.rooms, id, now());
    if kind == "join" {
        let sender = Participant {
            user: user.to_owned(),
            tab,
            attempt,
        };
        if !current.is_ok_and(|r| r.members.contains_key(user) && !r.call.0.contains_key(user)) {
            return sender.send(hub, id, "denied", Value::Null);
        }
        if let Some(old) = active.replace(id.to_owned())
            && let Some(room) = state.rooms.get_mut(&old)
            && room.call.0.get(user).is_some_and(|p| p.tab == tab)
        {
            room.call.remove(hub, &old, user, true);
        }
        let peers = &mut state.rooms[id].call.0;
        let mut ready = json!({"user":user});
        if let Some(turn) = &hub.turn {
            ready["turn"] = turn.issue(user);
        }
        sender.send(hub, id, "ready", ready);
        for peer in peers.values() {
            sender.send(hub, id, "wait", peer.describe());
            peer.send(hub, id, "offerTo", sender.describe());
        }
        peers.insert(user.to_owned(), sender);
        return;
    }
    let Ok(room) = current else {
        return;
    };
    let call = &mut room.call;
    if kind == "leave" {
        call.remove(hub, id, user, false);
        *active = None;
        return;
    }
    let (Some(to), Some(value)) = (data["to"].as_str(), data["value"].as_str()) else {
        return;
    };
    if to == user || !matches!(kind, "offer" | "answer" | "ice") {
        return;
    }
    let Some(target) = call.0.get(to) else { return };
    if attempt.is_some()
        && data.get("peerAttempt") != target.attempt.as_ref().map(|s| json!(s)).as_ref()
    {
        return;
    }
    target.send(hub, id, kind, json!({"user":user,"value":value}));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn turn_secret_is_one_lowercase_hex_assignment() {
        let parse = |text: &str| Turn::parse("relay.test".into(), text).is_some();
        let valid = format!("static-auth-secret={}", "ab".repeat(32));
        assert!(parse(&format!(" {valid}\n")));
        assert!(!parse(&valid[..valid.len() - 1]));
        assert!(!parse(&valid.replace("ab", "AB")));
        assert!(!parse(&format!("{valid}\n{valid}")));
    }
}
