//! Synchronous room transitions. Each command runs under one short lock.
//! No network writes or asynchronous waits occur while holding that lock.

use std::{
    collections::HashMap,
    sync::Arc,
    time::{Duration, Instant},
};

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tokio::sync::{Notify, mpsc};

use crate::config::{Ice, IceServer};

const MAX_ROOMS: usize = 256;
const INVITE_TTL: Duration = Duration::from_secs(300);
const RESUME_GRACE: Duration = Duration::from_secs(90);
const SESSION_TTL: Duration = Duration::from_secs(24 * 3600);

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum Command {
    Create {
        name: String,
    },
    Join {
        code: String,
        name: String,
    },
    Approve {},
    Reject {},
    Signal {
        #[serde(default)]
        generation: u32,
        data: Map<String, Value>,
    },
    Resume {
        token: String,
    },
    Leave {},
}

impl Command {
    pub fn admission(&self) -> bool {
        matches!(
            self,
            Self::Create { .. } | Self::Join { .. } | Self::Resume { .. }
        )
    }
}

#[derive(Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Event<'a> {
    Created {
        code: &'a str,
        expires_in: u64,
        token: &'a str,
    },
    Request {
        name: &'a str,
    },
    Pending {
        token: &'a str,
    },
    Paired {
        generation: u32,
        name: &'a str,
        ice_servers: Vec<IceServer<'a>>,
    },
    Signal {
        data: Map<String, Value>,
    },
    Away,
    Ended {
        reason: &'static str,
    },
    Error {
        code: &'static str,
    },
}

#[derive(Clone)]
pub struct Client {
    tx: mpsc::Sender<String>,
    pub overflow: Arc<Notify>,
}

impl Client {
    pub fn new() -> (Self, mpsc::Receiver<String>) {
        let (tx, rx) = mpsc::channel(32);
        (
            Self {
                tx,
                overflow: Arc::new(Notify::new()),
            },
            rx,
        )
    }

    pub fn error(&self, code: &'static str) {
        self.send(Event::Error { code });
    }

    fn send(&self, event: Event<'_>) {
        // All payloads are typed structures or previously decoded JSON objects.
        let text = serde_json::to_string(&event).expect("serializable event");
        if self.tx.try_send(text).is_err() {
            // Disconnect a stalled peer. Never block other rooms behind it.
            self.overflow.notify_one();
        }
    }
}

struct Peer {
    name: String,
    token: String,
    link: Link,
}

enum Link {
    Online(Client),
    OfflineUntil(Instant),
}

impl Peer {
    fn new(name: String, client: &Client) -> Result<Self, &'static str> {
        let name = name.trim();
        if name.is_empty() || name.chars().count() > 64 || name.contains(char::is_control) {
            return Err("invalid_name");
        }
        Ok(Self {
            name: name.to_owned(),
            token: URL_SAFE_NO_PAD.encode(rand::random::<[u8; 32]>()),
            link: Link::Online(client.clone()),
        })
    }

    fn online(&self) -> Option<&Client> {
        match &self.link {
            Link::Online(client) => Some(client),
            Link::OfflineUntil(_) => None,
        }
    }

    fn owns(&self, client: &Client) -> bool {
        self.online().is_some_and(|c| c.tx.same_channel(&client.tx))
    }

    fn send(&self, event: Event<'_>) {
        if let Some(client) = self.online() {
            client.send(event);
        }
    }
}

struct Room {
    sender: Peer,
    receiver: Option<Peer>,
    approved: bool,
    generation: u32,
    expires: Instant,
}

impl Room {
    fn member(&self, client: &Client) -> bool {
        self.sender.owns(client) || self.receiver.as_ref().is_some_and(|p| p.owns(client))
    }

    fn end(&self, reason: &'static str) {
        self.sender.send(Event::Ended { reason });
        if let Some(receiver) = &self.receiver {
            receiver.send(Event::Ended { reason });
        }
    }

    fn expired(&self, now: Instant) -> bool {
        now >= self.expires
            || std::iter::once(&self.sender)
                .chain(self.receiver.iter())
                .any(|p| matches!(p.link, Link::OfflineUntil(deadline) if now >= deadline))
    }

    fn pair(&self, ice: &Ice) {
        let Some(receiver) = &self.receiver else {
            return;
        };
        if self.sender.online().is_some() && receiver.online().is_some() {
            self.sender.send(Event::Paired {
                name: &receiver.name,
                ice_servers: ice.servers(),
                generation: self.generation,
            });
            receiver.send(Event::Paired {
                name: &self.sender.name,
                ice_servers: ice.servers(),
                generation: self.generation,
            });
        } else {
            self.sender.send(Event::Away);
            receiver.send(Event::Away);
        }
    }
}

#[derive(Default)]
pub struct Rooms(HashMap<String, Room>);

impl Rooms {
    /// In addition to the background sweep, check deadlines on every admission.
    /// The cap on rooms bounds both this sweep and token lookup.
    pub fn expire(&mut self, now: Instant) {
        self.0.retain(|_, room| {
            if room.expired(now) {
                room.end("expired");
                false
            } else {
                true
            }
        });
    }

    pub fn apply(
        &mut self,
        client: &Client,
        binding: &mut Option<String>,
        command: Command,
        ice: &Ice,
        now: Instant,
    ) -> Result<(), &'static str> {
        // The code is a lookup hint only. Check the exact channel as well to
        // prevent an old socket from acting after code reuse or a takeover.
        if command.admission() {
            self.expire(now);
            if binding
                .as_ref()
                .and_then(|code| self.0.get(code))
                .is_some_and(|room| room.member(client))
            {
                return Err("invalid_state");
            }
        }
        match command {
            Command::Create { name } => {
                let sender = Peer::new(name, client)?;
                if self.0.len() >= MAX_ROOMS {
                    return Err("busy");
                }
                let code = loop {
                    let code = format!("{:08}", rand::random_range(0..100_000_000u32));
                    if !self.0.contains_key(&code) {
                        break code;
                    }
                };
                client.send(Event::Created {
                    code: &code,
                    expires_in: INVITE_TTL.as_secs(),
                    token: &sender.token,
                });
                self.0.insert(
                    code.clone(),
                    Room {
                        sender,
                        receiver: None,
                        approved: false,
                        generation: 0,
                        expires: now + INVITE_TTL,
                    },
                );
                *binding = Some(code);
            }
            Command::Join { code, name } => {
                let code = code.replace(['-', ' '], "");
                if code.len() != 8 || !code.bytes().all(|b| b.is_ascii_digit()) {
                    return Err("invalid_code");
                }
                let room = self
                    .0
                    .get_mut(&code)
                    .filter(|r| r.receiver.is_none())
                    .ok_or("invalid_code")?;
                let receiver = Peer::new(name, client)?;
                client.send(Event::Pending {
                    token: &receiver.token,
                });
                room.sender.send(Event::Request {
                    name: &receiver.name,
                });
                room.receiver = Some(receiver);
                *binding = Some(code);
            }
            Command::Resume { token } => {
                let (code, room) = self
                    .0
                    .iter_mut()
                    .find(|(_, r)| {
                        r.approved
                            && (r.sender.token == token
                                || r.receiver.as_ref().is_some_and(|p| p.token == token))
                    })
                    .ok_or("invalid_token")?;
                let peer = if room.sender.token == token {
                    &mut room.sender
                } else {
                    room.receiver.as_mut().ok_or("invalid_token")?
                };
                // A network switch can leave a half-open TCP connection. Only
                // the new socket may act after presenting the peer's secret.
                peer.send(Event::Ended {
                    reason: "disconnected",
                });
                peer.link = Link::Online(client.clone());
                room.generation += 1;
                *binding = Some(code.clone());
                room.pair(ice);
            }
            action => {
                let code = binding.as_deref().ok_or("invalid_state")?;
                let room = self
                    .0
                    .get_mut(code)
                    .filter(|r| r.member(client))
                    .ok_or("invalid_state")?;
                let sender = room.sender.owns(client);
                let can_decide = sender && !room.approved && room.receiver.is_some();
                let reason = if room.expired(now) {
                    "expired"
                } else {
                    match action {
                        Command::Approve {} if can_decide => {
                            room.approved = true;
                            room.expires = now + SESSION_TTL;
                            room.pair(ice);
                            return Ok(());
                        }
                        Command::Signal { data, generation } if room.approved => {
                            // Both peers can resume at once. Never feed a late offer
                            // or candidate into the next round of negotiation.
                            if generation != room.generation {
                                return Ok(());
                            }
                            let recipient = if sender {
                                room.receiver.as_ref().ok_or("invalid_state")?
                            } else {
                                &room.sender
                            };
                            if let Some(target) = recipient.online() {
                                target.send(Event::Signal { data });
                            } else {
                                client.send(Event::Away);
                            }
                            return Ok(());
                        }
                        Command::Reject {} if can_decide => "rejected",
                        Command::Leave {} => "left",
                        _ => return Err("invalid_state"),
                    }
                };
                room.end(reason);
                self.0.remove(code);
                *binding = None;
            }
        }
        Ok(())
    }

    pub fn disconnect(&mut self, client: &Client, binding: Option<String>, now: Instant) {
        let Some(code) = binding else { return };
        let Some(room) = self.0.get_mut(&code).filter(|r| r.member(client)) else {
            return;
        };
        if !room.approved {
            room.end("disconnected");
            self.0.remove(&code);
        } else if let Some(receiver) = &mut room.receiver {
            let (peer, other) = if room.sender.owns(client) {
                (&mut room.sender, receiver)
            } else {
                (receiver, &mut room.sender)
            };
            peer.link = Link::OfflineUntil(now + RESUME_GRACE);
            other.send(Event::Away);
        }
    }
}
