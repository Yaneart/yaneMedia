use super::*;
use std::collections::{HashMap, VecDeque};

const REACTIONS: [&str; 18] = [
    "👍",
    "❤️",
    "😂",
    "😮",
    "😢",
    "🔥",
    "🍿",
    "👏",
    "😱",
    "😡",
    "😴",
    "😎",
    "🤯",
    "😍",
    "👀",
    "🤡",
    "yane-star",
    "yane-love",
];

#[derive(Default)]
pub(super) struct Chat {
    pub(super) inbox: HashMap<String, VecDeque<Arc<Value>>>,
    // Leaving clears the inbox but must not reset the sender's limits.
    recent: HashMap<(String, bool), VecDeque<i64>>,
}

impl Chat {
    fn limit(&mut self, user: &str, reaction: bool, at: i64) -> Option<Response> {
        let (count, window) = if reaction { (10, 5000) } else { (5, 10000) };
        let recent = self.recent.entry((user.to_owned(), reaction)).or_default();
        recent.retain(|t| at - t < window);
        if recent.len() >= count {
            let seconds = (recent[0] + window - at + 999) / 1000;
            return Some(
                (
                    [(RETRY_AFTER, seconds.to_string())],
                    error(S::TOO_MANY_REQUESTS, "RATE_LIMITED", "Rate limit exceeded"),
                )
                    .into_response(),
            );
        }
        recent.push_back(at);
        None
    }
}

pub(super) async fn handle(
    hub: &Hub,
    user: &str,
    op: &str,
    id: &str,
    req: Request,
) -> Result<Response, Problem> {
    let reaction = op == "reactions";
    let body = if req.method() == Method::POST {
        match auth::json_body(req).await {
            Ok((_, body)) => Some(body),
            Err(r) => return Ok(r),
        }
    } else {
        None
    };
    let value = match &body {
        None => None,
        Some(b) if reaction => Some(
            b["emoji"]
                .as_str()
                .filter(|s| REACTIONS.contains(s))
                .ok_or(http::INVALID)?,
        ),
        Some(b) => Some(
            b["text"]
                .as_str()
                .filter(|s| auth::dto_length(s) <= 500)
                .map(http::trim)
                .filter(|s| !s.is_empty())
                .ok_or(http::INVALID)?,
        ),
    };

    let mut state = hub.rooms.lock().unwrap();
    let at = now();
    let room = active(hub, &mut state.rooms, id, at)?;
    if !room.members.contains_key(user) {
        return Err(Problem::Missing);
    }
    let Some(value) = value else {
        let messages = room
            .chat
            .inbox
            .get(user)
            .into_iter()
            .flatten()
            .map(|m| {
                let mut item = (**m).clone();
                item["mine"] = json!(m["userId"] == user);
                item
            })
            .collect();
        return Ok(data(Value::Array(messages)));
    };
    if let Some(response) = room.chat.limit(user, reaction, at) {
        return Ok(response);
    }
    let event = if reaction {
        format!("reaction:{id}:{value}")
    } else {
        let message = Arc::new(
            json!({"id":Uuid::new_v4().to_string(),"userId":user,"text":value,"sentAt":at}),
        );
        for uid in room.members.keys() {
            let inbox = room.chat.inbox.entry(uid.clone()).or_default();
            if inbox.len() == 50 {
                inbox.pop_front();
            }
            inbox.push_back(message.clone());
        }
        format!("chat:{id}")
    };
    for uid in room.members.keys() {
        hub.notify(uid, event.clone());
    }
    Ok(S::NO_CONTENT.into_response())
}
