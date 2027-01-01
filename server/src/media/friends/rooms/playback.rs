use super::*;
use serde::Serialize;

const CONFLICT: Problem = Problem::Conflict("Conflict");

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Clock {
    pub(super) updated_at: i64,
    pub(super) version: u64,
    pub(super) playing: bool,
    pub(super) position_seconds: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) timeline: Option<Timeline>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Timeline {
    provider: String,
    edition: String,
    duration_seconds: f64,
}

pub(super) struct Viewer {
    pub(super) status: &'static str,
    seen: i64,
    since: i64,
    skipped: bool,
}

impl Viewer {
    pub(super) fn new(at: i64) -> Self {
        Self {
            status: "selecting",
            seen: at,
            since: at,
            skipped: false,
        }
    }

    fn ready(&self) -> bool {
        matches!(self.status, "ready" | "watching")
    }

    fn update(&mut self, status: &'static str, at: i64) -> bool {
        let ready = self.ready();
        let changed = self.status != status;
        self.status = status;
        if ready != self.ready() {
            self.since = at;
        }
        changed
    }
}

impl Room {
    pub(super) fn remove_viewer(&mut self, hub: &Hub, user: &str, at: i64) {
        self.call
            .remove(hub, self.content["id"].as_str().unwrap(), user, true);
        self.members.shift_remove(user);
        self.chat.inbox.remove(user);
        if self.evaluate(at, false) {
            self.notify(hub);
        }
    }

    // Only a hold initiated by the server can resume automatically.
    pub(super) fn evaluate(&mut self, at: i64, start: bool) -> bool {
        let clock = &mut self.clock;
        let held = self.held_at.is_some();
        let mut blockers = Vec::new();
        let mut changed = false;
        for (id, viewer) in &mut self.members {
            if at - viewer.seen >= 10_000 {
                changed |= viewer.update("offline", at);
            }
            let stable = viewer.ready() && at - viewer.since >= 2_000;
            if stable {
                viewer.skipped = false;
            }
            if !self.wait || viewer.skipped || !(held || clock.playing) {
                continue;
            }
            if viewer.ready() {
                if stable || !self.waiting_for.contains(id) {
                    continue;
                }
            } else if !start && !held && at - viewer.since < 4_000 {
                continue;
            }
            if self.held_at.is_some_and(|t| at - t >= 30_000) {
                viewer.skipped = true;
            } else {
                blockers.push(id.clone());
            }
        }
        if self.waiting_for != blockers {
            self.waiting_for = blockers;
            changed = true;
        }
        let should_hold = !self.waiting_for.is_empty();
        if held == should_hold {
            return changed;
        }
        if held {
            self.held_at = None;
        } else {
            self.held_at = Some(at);
            clock.position_seconds += (at - clock.updated_at).max(0) as f64 / 1000.;
            if let Some(t) = &clock.timeline {
                clock.position_seconds = clock.position_seconds.min(t.duration_seconds);
            }
        }
        clock.playing = held;
        clock.updated_at = at;
        clock.version += 1;
        true
    }

    fn waiting(&mut self, action: &str) -> Result<(), Problem> {
        match action {
            "pause" | "skip" if self.held_at.is_none() => return Err(CONFLICT),
            "pause" => {
                self.held_at = None;
                self.waiting_for.clear();
                self.clock.version += 1;
            }
            "skip" => {
                for id in &self.waiting_for {
                    self.members[id].skipped = true;
                }
            }
            _ => self.wait = action == "wait",
        }
        Ok(())
    }

    fn episode(&mut self, episode: Value, binding: Value, at: i64) -> Result<(), Problem> {
        if self.content["episode"].is_null()
            || episode["episodeNumber"].as_f64().is_none_or(|n| n < 1.)
        {
            return Err(CONFLICT);
        }
        match (self.content["binding"].as_str(), binding.as_str()) {
            (None, None) => (),
            (Some(old), Some(new)) => {
                let mut a = old.split(':');
                let mut b = new.split(':');
                if a.next() != b.next() || a.next() != b.next() || a.next() == b.next() {
                    return Err(CONFLICT);
                }
                self.content["binding"] = binding;
            }
            _ => return Err(CONFLICT),
        }
        self.content["episode"] = episode;
        self.generation += 1;
        self.held_at = self.held_at.map(|_| at);
        for viewer in self.members.values_mut() {
            *viewer = Viewer::new(at);
        }
        self.clock.timeline = None;
        self.clock.position_seconds = 0.;
        self.clock.updated_at = at;
        Ok(())
    }

    fn stream(
        &mut self,
        action: &str,
        t: Timeline,
        position: f64,
        owner: bool,
        at: i64,
    ) -> Result<(), Problem> {
        let clock = &mut self.clock;
        if let Some(binding) = self.content["binding"].as_str() {
            let provider = if binding.starts_with("torrent:") {
                "torrent"
            } else {
                "aniliberty-streaming"
            };
            if t.provider != provider
                || t.edition != binding
                || (!owner && clock.timeline.is_none())
            {
                return Err(CONFLICT);
            }
        } else if matches!(t.provider.as_str(), "torrent" | "aniliberty-streaming") {
            return Err(CONFLICT);
        }
        if action == "timeline" {
            if !owner || clock.version == 0 || clock.timeline.is_some() {
                return Err(CONFLICT);
            }
            // Loading the stream must preserve the episode's time anchor.
            clock.timeline = Some(t);
            return Ok(());
        }
        if position > t.duration_seconds
            || clock.timeline.as_ref().is_some_and(|old| {
                old.provider != t.provider
                    || old.edition != t.edition
                    || (old.duration_seconds - t.duration_seconds).abs() > 1.
            })
        {
            return Err(CONFLICT);
        }
        clock.timeline.get_or_insert(t);
        clock.position_seconds = position;
        clock.updated_at = at;
        if action == "pause" {
            self.held_at = None;
            self.waiting_for.clear();
        }
        if action != "seek" {
            clock.playing = action == "play" && self.held_at.is_none();
        }
        Ok(())
    }
}

fn timeline(body: &Value) -> Result<Timeline, Problem> {
    let provider = body["provider"]
        .as_str()
        .filter(|p| {
            (1..=64).contains(&p.len())
                && p.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
        })
        .ok_or(http::INVALID)?;
    let edition = body["edition"]
        .as_str()
        .filter(|s| (1..=300).contains(&auth::dto_length(s)))
        .ok_or(http::INVALID)?;
    let duration_seconds = body["durationSeconds"]
        .as_f64()
        .filter(|d| (0.01..=604800.).contains(d))
        .ok_or(http::INVALID)?;
    Ok(Timeline {
        provider: provider.into(),
        edition: edition.into(),
        duration_seconds,
    })
}

enum Command {
    Control(Value),
    Status(&'static str),
    Waiting(String),
    Episode(Value, Value),
    Stream(String, Timeline, f64),
}

fn parse(op: &str, mut body: Value) -> Result<Command, Problem> {
    let action = body["action"].as_str().unwrap_or_default();
    match op {
        "control" if matches!(body["control"].as_str(), Some("owner" | "all")) => {
            Ok(Command::Control(body["control"].take()))
        }
        "status" => ["selecting", "loading", "ad", "ready", "watching", "error"]
            .into_iter()
            .find(|s| body["status"] == *s)
            .map(Command::Status)
            .ok_or(http::INVALID),
        "waiting" if matches!(action, "continue" | "wait" | "skip" | "pause") => {
            Ok(Command::Waiting(action.into()))
        }
        "playback" => {
            validate_binding(&body)?;
            match action {
                "episode" => {
                    validate_episode(body.get_mut("episode").ok_or(http::INVALID)?)?;
                    Ok(Command::Episode(
                        body["episode"].take(),
                        body["binding"].take(),
                    ))
                }
                "timeline" => Ok(Command::Stream(action.into(), timeline(&body)?, 0.)),
                "play" | "pause" | "seek" => {
                    let position = body["positionSeconds"]
                        .as_f64()
                        .filter(|x| *x >= 0.)
                        .ok_or(http::INVALID)?;
                    Ok(Command::Stream(action.into(), timeline(&body)?, position))
                }
                _ => Err(http::INVALID),
            }
        }
        _ => Err(http::INVALID),
    }
}

pub(super) fn handle(
    hub: &Hub,
    user: &str,
    op: &str,
    id: &str,
    body: Value,
) -> Result<Response, Problem> {
    let version = if op == "control" {
        None
    } else {
        let field = if op == "status" {
            "generation"
        } else {
            "version"
        };
        Some(
            body[field]
                .as_f64()
                .filter(|v| *v >= 0. && v.fract() == 0.)
                .ok_or(http::INVALID)?,
        )
    };
    let command = parse(op, body)?;
    let mut state = hub.rooms.lock().unwrap();
    let at = now();
    let room = active(hub, &mut state.rooms, id, at)?;
    if !room.members.contains_key(user) {
        return Err(Problem::Missing);
    }
    let owner = room.owner == user;
    let shared = room.content["control"] == "all";
    let allowed = match &command {
        Command::Control(_) => owner,
        Command::Status(_) => true,
        Command::Waiting(action) => owner || (shared && action == "pause"),
        _ => owner || shared,
    };
    if !allowed {
        return Ok(error(S::FORBIDDEN, "ACTION_FORBIDDEN", "Forbidden"));
    }
    let expected = if op == "status" {
        room.generation
    } else {
        room.clock.version
    };
    if version.is_some_and(|v| v != expected as f64) {
        return Err(CONFLICT);
    }
    match command {
        Command::Control(control) => room.content["control"] = control,
        Command::Status(status) => {
            let viewer = &mut room.members[user];
            viewer.seen = at;
            let changed = viewer.update(status, at);
            if room.evaluate(at, false) || changed {
                room.notify(hub);
            }
            return Ok(S::NO_CONTENT.into_response());
        }
        Command::Waiting(action) => {
            room.waiting(&action)?;
            room.evaluate(at, false);
        }
        Command::Episode(episode, binding) => {
            room.episode(episode, binding, at)?;
            room.clock.version += 1;
            room.evaluate(at, true);
        }
        Command::Stream(action, t, position) => {
            room.stream(&action, t, position, owner, at)?;
            room.clock.version += 1;
            room.evaluate(at, action == "play");
        }
    }
    room.notify(hub);
    if op == "waiting" {
        Ok(S::NO_CONTENT.into_response())
    } else {
        Ok(data(room.snapshot(at)))
    }
}
