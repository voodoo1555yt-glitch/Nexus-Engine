//! NEXUS Live: authenticated WebSocket channels, one per project, with presence.
//!
//! Protocol (JSON text frames, field `type`):
//!   client → server: auth{token} (must be first, within 5s) · subscribe{project_id}
//!                    · unsubscribe{project_id} · publish{project_id, event, data} · ping
//!   server → client: ready{user} · subscribed{project_id, presence} · unsubscribed{project_id}
//!                    · event{project_id, event, data, from} · presence{project_id, action, member}
//!                    · error{code, message} · pong
//! Server-side changes (project.updated / project.deleted) and events published
//! with a project API key are delivered on the same channels.

use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};

use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        State,
    },
    response::Response,
};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::{sync::broadcast, sync::mpsc, task::JoinHandle};
use uuid::Uuid;

use crate::{auth::resolve_session, state::AppState};

pub const MAX_FRAME_BYTES: usize = 16 * 1024;
const AUTH_TIMEOUT: Duration = Duration::from_secs(5);
const REVALIDATE_EVERY: Duration = Duration::from_secs(30);
const MSGS_PER_SECOND: f64 = 20.0;
const BURST: f64 = 40.0;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Member {
    pub connection_id: Uuid,
    pub user_id: Uuid,
    pub display_name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ServerMsg {
    Ready {
        connection_id: Uuid,
        user: Value,
    },
    Subscribed {
        project_id: Uuid,
        presence: Vec<Member>,
    },
    Unsubscribed {
        project_id: Uuid,
    },
    Event {
        project_id: Uuid,
        event: String,
        data: Value,
        from: Value,
        at: chrono::DateTime<chrono::Utc>,
    },
    Presence {
        project_id: Uuid,
        action: &'static str,
        member: Member,
    },
    Error {
        code: &'static str,
        message: String,
    },
    Pong,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum ClientMsg {
    Auth {
        token: String,
    },
    Subscribe {
        project_id: Uuid,
    },
    Unsubscribe {
        project_id: Uuid,
    },
    Publish {
        project_id: Uuid,
        event: String,
        #[serde(default)]
        data: Value,
    },
    Ping,
}

struct Channel {
    tx: broadcast::Sender<Arc<ServerMsg>>,
    members: HashMap<Uuid, Member>,
}

/// In-process pub/sub hub. A multi-instance deployment would back this with
/// PostgreSQL LISTEN/NOTIFY or Redis (see roadmap).
#[derive(Default)]
pub struct LiveHub {
    channels: Mutex<HashMap<Uuid, Channel>>,
    connections: AtomicUsize,
}

impl LiveHub {
    pub fn connection_count(&self) -> usize {
        self.connections.load(Ordering::Relaxed)
    }

    pub fn channel_count(&self) -> usize {
        self.channels.lock().unwrap().len()
    }

    /// Publish to a project channel. Returns the number of live receivers.
    pub fn publish(&self, project_id: Uuid, msg: ServerMsg) -> usize {
        let chans = self.channels.lock().unwrap();
        chans
            .get(&project_id)
            .map(|c| c.tx.send(Arc::new(msg)).unwrap_or(0))
            .unwrap_or(0)
    }

    /// Publish a system/server event (project changes, API-key events).
    pub fn publish_event(&self, project_id: Uuid, event: &str, data: Value, from: Value) -> usize {
        self.publish(
            project_id,
            ServerMsg::Event {
                project_id,
                event: event.to_string(),
                data,
                from,
                at: chrono::Utc::now(),
            },
        )
    }

    fn join(
        &self,
        project_id: Uuid,
        member: Member,
    ) -> (broadcast::Receiver<Arc<ServerMsg>>, Vec<Member>) {
        let mut chans = self.channels.lock().unwrap();
        let ch = chans.entry(project_id).or_insert_with(|| Channel {
            tx: broadcast::channel(256).0,
            members: HashMap::new(),
        });
        let rx = ch.tx.subscribe();
        ch.members.insert(member.connection_id, member.clone());
        let _ = ch.tx.send(Arc::new(ServerMsg::Presence {
            project_id,
            action: "joined",
            member,
        }));
        let mut presence: Vec<Member> = ch.members.values().cloned().collect();
        presence.sort_by(|a, b| a.display_name.cmp(&b.display_name));
        (rx, presence)
    }

    fn leave(&self, project_id: Uuid, connection_id: Uuid) {
        let mut chans = self.channels.lock().unwrap();
        if let Some(ch) = chans.get_mut(&project_id) {
            if let Some(member) = ch.members.remove(&connection_id) {
                let _ = ch.tx.send(Arc::new(ServerMsg::Presence {
                    project_id,
                    action: "left",
                    member,
                }));
            }
            if ch.members.is_empty() {
                chans.remove(&project_id);
            }
        }
    }
}

pub fn valid_event_name(s: &str) -> bool {
    (1..=64).contains(&s.len())
        && s.chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || "._:-".contains(c))
        && !s.starts_with("project.")
}

pub async fn ws_handler(State(state): State<AppState>, ws: WebSocketUpgrade) -> Response {
    ws.max_message_size(MAX_FRAME_BYTES)
        .max_frame_size(MAX_FRAME_BYTES)
        .on_upgrade(move |socket| handle(state, socket))
}

fn err(code: &'static str, message: impl Into<String>) -> ServerMsg {
    ServerMsg::Error {
        code,
        message: message.into(),
    }
}

async fn handle(state: AppState, socket: WebSocket) {
    let (mut sink, mut stream) = socket.split();

    // 1. Authenticate with the first frame.
    let first = tokio::time::timeout(AUTH_TIMEOUT, stream.next()).await;
    let token = match first {
        Ok(Some(Ok(Message::Text(t)))) => match serde_json::from_str::<ClientMsg>(&t) {
            Ok(ClientMsg::Auth { token }) => token,
            _ => String::new(),
        },
        _ => String::new(),
    };
    let user = match resolve_session(&state.db, &token).await {
        Ok(Some(u)) => u,
        _ => {
            let msg = serde_json::to_string(&err(
                "unauthorized",
                "first message must be {\"type\":\"auth\",\"token\":\"…\"} with a valid token",
            ))
            .unwrap();
            let _ = sink.send(Message::Text(msg.into())).await;
            let _ = sink.close().await;
            return;
        }
    };
    let display_name: String = sqlx::query_scalar("SELECT display_name FROM users WHERE id = $1")
        .bind(user.id)
        .fetch_one(&state.db)
        .await
        .unwrap_or_else(|_| user.email.clone());

    let hub = state.live.clone();
    hub.connections.fetch_add(1, Ordering::Relaxed);
    let connection_id = Uuid::new_v4();
    let me = Member {
        connection_id,
        user_id: user.id,
        display_name: display_name.clone(),
    };

    // 2. Single writer task; everything else sends through `out`.
    let (out, mut out_rx) = mpsc::channel::<Arc<ServerMsg>>(512);
    let writer = tokio::spawn(async move {
        while let Some(msg) = out_rx.recv().await {
            let Ok(text) = serde_json::to_string(&*msg) else {
                continue;
            };
            if sink.send(Message::Text(text.into())).await.is_err() {
                break;
            }
        }
        let _ = sink.close().await;
    });
    let send = |m: ServerMsg| {
        let out = out.clone();
        async move { out.send(Arc::new(m)).await.is_ok() }
    };
    send(ServerMsg::Ready {
        connection_id,
        user: json!({ "id": user.id, "email": user.email, "display_name": display_name, "role": user.role }),
    })
    .await;

    let mut subs: HashMap<Uuid, JoinHandle<()>> = HashMap::new();
    let mut tokens = BURST;
    let mut last_refill = Instant::now();
    let mut revalidate = tokio::time::interval(REVALIDATE_EVERY);
    revalidate.tick().await;

    loop {
        tokio::select! {
            _ = revalidate.tick() => {
                // Revoked/expired sessions are disconnected.
                if !matches!(resolve_session(&state.db, &token).await, Ok(Some(_))) {
                    send(err("unauthorized", "session expired or revoked")).await;
                    break;
                }
            }
            frame = stream.next() => {
                let text = match frame {
                    Some(Ok(Message::Text(t))) => t,
                    Some(Ok(Message::Ping(_))) | Some(Ok(Message::Pong(_))) => continue,
                    Some(Ok(Message::Binary(_))) => { send(err("bad_request", "binary frames are not supported")).await; continue; }
                    _ => break,
                };
                // Token-bucket rate limit per connection.
                let now = Instant::now();
                tokens = (tokens + now.duration_since(last_refill).as_secs_f64() * MSGS_PER_SECOND).min(BURST);
                last_refill = now;
                if tokens < 1.0 {
                    send(err("rate_limited", "slow down: max 20 messages/second")).await;
                    continue;
                }
                tokens -= 1.0;

                let msg = match serde_json::from_str::<ClientMsg>(&text) {
                    Ok(m) => m,
                    Err(e) => { send(err("bad_request", format!("invalid message: {e}"))).await; continue; }
                };
                match msg {
                    ClientMsg::Ping => { send(ServerMsg::Pong).await; }
                    ClientMsg::Auth { .. } => { send(err("bad_request", "already authenticated")).await; }
                    ClientMsg::Subscribe { project_id } => {
                        if subs.contains_key(&project_id) { continue; }
                        if subs.len() >= 50 { send(err("bad_request", "too many subscriptions (max 50)")).await; continue; }
                        let allowed: Option<Uuid> = sqlx::query_scalar("SELECT owner_id FROM projects WHERE id = $1")
                            .bind(project_id).fetch_optional(&state.db).await.ok().flatten();
                        match allowed {
                            Some(owner) if owner == user.id || user.is_admin() => {}
                            _ => { send(err("not_found", "project not found")).await; continue; }
                        }
                        let (mut rx, presence) = hub.join(project_id, me.clone());
                        let fwd = out.clone();
                        subs.insert(project_id, tokio::spawn(async move {
                            loop {
                                match rx.recv().await {
                                    Ok(m) => if fwd.send(m).await.is_err() { break },
                                    Err(broadcast::error::RecvError::Lagged(n)) => {
                                        let _ = fwd.send(Arc::new(err("lagged", format!("{n} messages dropped (client too slow)")))).await;
                                    }
                                    Err(_) => break,
                                }
                            }
                        }));
                        send(ServerMsg::Subscribed { project_id, presence }).await;
                    }
                    ClientMsg::Unsubscribe { project_id } => {
                        if let Some(h) = subs.remove(&project_id) {
                            h.abort();
                            hub.leave(project_id, connection_id);
                        }
                        send(ServerMsg::Unsubscribed { project_id }).await;
                    }
                    ClientMsg::Publish { project_id, event, data } => {
                        if !subs.contains_key(&project_id) {
                            send(err("bad_request", "subscribe to the project before publishing")).await;
                        } else if !valid_event_name(&event) {
                            send(err("validation_error", "event must be 1-64 chars of [a-z0-9._:-] and not start with 'project.'")).await;
                        } else {
                            hub.publish_event(project_id, &event, data, json!({
                                "kind": "user", "user_id": user.id, "display_name": display_name, "connection_id": connection_id
                            }));
                        }
                    }
                }
            }
        }
    }

    for (project_id, h) in subs.drain() {
        h.abort();
        hub.leave(project_id, connection_id);
    }
    drop(out);
    let _ = writer.await;
    hub.connections.fetch_sub(1, Ordering::Relaxed);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn event_names() {
        assert!(valid_event_name("player.moved"));
        assert!(valid_event_name("chat:message"));
        assert!(
            !valid_event_name("project.updated"),
            "reserved for the server"
        );
        assert!(!valid_event_name("Has Space"));
        assert!(!valid_event_name(""));
    }

    #[tokio::test]
    async fn hub_presence_and_broadcast() {
        let hub = LiveHub::default();
        let p = Uuid::new_v4();
        let a = Member {
            connection_id: Uuid::new_v4(),
            user_id: Uuid::new_v4(),
            display_name: "a".into(),
        };
        let (mut rx, presence) = hub.join(p, a.clone());
        assert_eq!(presence, vec![a.clone()]);
        assert!(matches!(
            &*rx.recv().await.unwrap(),
            ServerMsg::Presence {
                action: "joined",
                ..
            }
        ));
        assert_eq!(hub.publish_event(p, "x", json!(1), json!({})), 1);
        assert!(matches!(
            &*rx.recv().await.unwrap(),
            ServerMsg::Event { .. }
        ));
        hub.leave(p, a.connection_id);
        assert!(matches!(
            &*rx.recv().await.unwrap(),
            ServerMsg::Presence { action: "left", .. }
        ));
        drop(rx);
        assert_eq!(
            hub.publish_event(Uuid::new_v4(), "x", json!(1), json!({})),
            0
        );
    }
}
