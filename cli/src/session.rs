//! Signaling and WebRTC negotiation. The sender is the sole SDP offerer.
use std::{io::Write, sync::Arc, time::Duration};

use anyhow::{Context, Result, bail, ensure};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::{
    net::TcpStream,
    sync::{mpsc, oneshot},
    time::timeout,
};
use tokio_tungstenite::{
    MaybeTlsStream, WebSocketStream, connect_async_with_config,
    tungstenite::{
        Message, client::IntoClientRequest, handshake::client::Request, protocol::WebSocketConfig,
    },
};
use url::Url;
use webrtc::{
    api::APIBuilder,
    data_channel::{RTCDataChannel, data_channel_message::DataChannelMessage},
    ice_transport::{ice_candidate::RTCIceCandidateInit, ice_server::RTCIceServer},
    peer_connection::{
        RTCPeerConnection,
        configuration::RTCConfiguration,
        sdp::{sdp_type::RTCSdpType, session_description::RTCSessionDescription},
    },
};

const CHANNEL: &str = "pockettransfer-v1";
const LABEL: &str = "PocketTransfer CLI";

pub struct Channel {
    pub dc: Arc<RTCDataChannel>,
    pub messages: mpsc::Receiver<Option<DataChannelMessage>>,
}

fn attach(dc: Arc<RTCDataChannel>, opened: mpsc::Sender<Channel>) {
    if dc.label() != CHANNEL
        || !dc.ordered()
        || dc.max_retransmits().is_some()
        || dc.max_packet_lifetime().is_some()
    {
        return;
    }
    // Install handlers before on_open: the peer can send its offer immediately.
    let (tx, messages) = mpsc::channel(32);
    let close = tx.clone();
    dc.on_close(Box::new(move || {
        let tx = close.clone();
        Box::pin(async move {
            let _ = tx.send(None).await;
        })
    }));
    dc.on_message(Box::new(move |msg| {
        let tx = tx.clone();
        Box::pin(async move {
            let _ = tx.send(Some(msg)).await;
        })
    }));
    let weak = Arc::downgrade(&dc);
    dc.on_open(Box::new(move || {
        Box::pin(async move {
            if let Some(dc) = weak.upgrade() {
                let _ = opened.try_send(Channel { dc, messages });
            }
        })
    }));
}

pub struct Socket(WebSocketStream<MaybeTlsStream<TcpStream>>);

fn request(server: &str) -> Result<Request> {
    let mut url = Url::parse(server)?;
    ensure!(
        matches!(url.scheme(), "http" | "https")
            && url.username().is_empty()
            && url.password().is_none()
            && url.path() == "/"
            && url.query().is_none()
            && url.fragment().is_none(),
        "--server must be an HTTP(S) origin without credentials or path"
    );
    let origin = url.origin().ascii_serialization();
    url.set_scheme(if url.scheme() == "https" { "wss" } else { "ws" })
        .map_err(|_| anyhow::anyhow!("Invalid server URL"))?;
    url.set_path("/ws");
    let mut req = url.as_str().into_client_request()?;
    req.headers_mut().insert("origin", origin.parse()?);
    Ok(req)
}

#[derive(Deserialize)]
struct Ice {
    urls: Vec<String>,
    #[serde(default)]
    username: String,
    #[serde(default)]
    credential: String,
}

impl Socket {
    pub async fn connect(server: &str) -> Result<Self> {
        let cfg = WebSocketConfig::default()
            .max_message_size(Some(64 * 1024))
            .max_frame_size(Some(64 * 1024));
        let (socket, _) = timeout(
            Duration::from_secs(12),
            connect_async_with_config(request(server)?, Some(cfg), true),
        )
        .await
        .context("Signaling server did not respond")??;
        Ok(Self(socket))
    }

    async fn send(&mut self, value: Value) -> Result<()> {
        self.0.send(Message::Text(value.to_string().into())).await?;
        Ok(())
    }

    async fn next(&mut self) -> Result<Value> {
        loop {
            let message = self.0.next().await.context("Signaling server closed")??;
            match message {
                Message::Text(text) => {
                    let event: Value = serde_json::from_str(&text)?;
                    match event["type"].as_str() {
                        Some("error") => bail!("Server rejected request: {}", event["code"]),
                        Some("ended") => bail!("Session ended: {}", event["reason"]),
                        Some("away") => {
                            bail!("Peer disconnected. CLI transfers cannot resume. Start over.")
                        }
                        Some(_) => return Ok(event),
                        None => bail!("Invalid server message"),
                    }
                }
                Message::Ping(_) | Message::Pong(_) => continue,
                _ => bail!("Signaling connection closed or invalid"),
            }
        }
    }

    pub async fn leave(&mut self) -> Result<()> {
        self.send(json!({"type":"leave"})).await?;
        self.0.close(None).await?;
        Ok(())
    }

    pub async fn pair(&mut self, code: Option<&str>) -> Result<RTCPeerConnection> {
        if let Some(code) = code {
            self.send(json!({"type":"join","name":LABEL,"code":code}))
                .await?;
            ensure!(
                self.next().await?["type"] == "pending",
                "Expected a pending request"
            );
            eprintln!("Waiting for sender approval…");
        } else {
            self.send(json!({"type":"create","name":LABEL})).await?;
            let created = self.next().await?;
            let code = created["code"].as_str().context("Missing code")?;
            ensure!(
                created["type"] == "created"
                    && code.len() == 8
                    && code.bytes().all(|c| c.is_ascii_digit()),
                "Invalid invitation"
            );
            println!("Code: {code}");
            std::io::stdout().flush()?;
            let request = self.next().await?;
            ensure!(request["type"] == "request", "Expected a pairing request");
            eprint!(
                "Allow {:?} to receive this file? [y/N] ",
                request["name"].as_str().context("Missing device name")?
            );
            std::io::stderr().flush()?;
            let yes = tokio::select! {
                answer = confirmation() => answer?,
                message = self.next() => { message?; bail!("Unexpected pairing message"); }
            };
            if !yes {
                self.send(json!({"type":"reject"})).await?;
                bail!("Pairing declined");
            }
            self.send(json!({"type":"approve"})).await?;
        }
        let paired = self.next().await?;
        ensure!(paired["type"] == "paired", "Expected pairing confirmation");
        let servers: Vec<Ice> = serde_json::from_value(paired["iceServers"].clone())?;
        let ice_servers = servers
            .into_iter()
            .map(|s| RTCIceServer {
                urls: s.urls,
                username: s.username,
                credential: s.credential,
            })
            .collect();
        let api = APIBuilder::new().build();
        Ok(api
            .new_peer_connection(RTCConfiguration {
                ice_servers,
                ..Default::default()
            })
            .await?)
    }

    async fn describe(
        &mut self,
        pc: &RTCPeerConnection,
        local: RTCSessionDescription,
    ) -> Result<()> {
        pc.set_local_description(local.clone()).await?;
        self.send(json!({"type":"signal","data":{"description":local}}))
            .await
    }

    pub async fn negotiate(&mut self, pc: &RTCPeerConnection, sender: bool) -> Result<Channel> {
        let (opened, mut channels) = mpsc::channel(1);
        let (tx, mut candidates) = mpsc::channel(64);
        pc.on_ice_candidate(Box::new(move |candidate| {
            let tx = tx.clone();
            Box::pin(async move {
                if let Some(candidate) = candidate
                    && let Ok(mut init) = candidate.to_json()
                {
                    // Use m-line index 0 rather than an empty mid in browsers.
                    init.sdp_mid = None;
                    let _ = tx.send(init).await;
                }
            })
        }));
        if sender {
            attach(pc.create_data_channel(CHANNEL, None).await?, opened);
            self.describe(pc, pc.create_offer(None).await?).await?;
        } else {
            pc.on_data_channel(Box::new(move |dc| {
                attach(dc, opened.clone());
                Box::pin(async {})
            }));
        }
        let mut remote_set = false;
        let mut early = Vec::new();
        loop {
            tokio::select! {
                Some(channel) = channels.recv() => return Ok(channel),
                Some(candidate) = candidates.recv() => {
                    self.send(json!({"type":"signal","data":{"candidate":candidate}})).await?;
                }
                event = self.next() => {
                    let event = event?;
                    ensure!(event["type"] == "signal", "Session changed. Start over.");
                    let data = &event["data"];
                    if let Some(description) = data.get("description") {
                        let desc: RTCSessionDescription = serde_json::from_value(description.clone())?;
                        let expected = if sender { RTCSdpType::Answer } else { RTCSdpType::Offer };
                        ensure!(!remote_set && desc.sdp_type == expected, "Unexpected remote description");
                        pc.set_remote_description(desc).await?;
                        remote_set = true;
                        if !sender {
                            self.describe(pc, pc.create_answer(None).await?).await?;
                        }
                        for candidate in early.drain(..) {
                            pc.add_ice_candidate(candidate).await?;
                        }
                    } else {
                        let candidate: RTCIceCandidateInit = serde_json::from_value(data["candidate"].clone())?;
                        if remote_set {
                            pc.add_ice_candidate(candidate).await?;
                        } else {
                            ensure!(early.len() < 64, "Too many early ICE candidates");
                            early.push(candidate);
                        }
                    }
                }
            }
        }
    }

    pub async fn monitor(&mut self, pc: &RTCPeerConnection) -> Result<()> {
        loop {
            let event = self.next().await?;
            ensure!(
                event["type"] == "signal",
                "CLI transfers cannot resume. Start over."
            );
            let candidate = serde_json::from_value(event["data"]["candidate"].clone())?;
            pc.add_ice_candidate(candidate).await?;
        }
    }
}

// Blocking terminal reads must not prevent WebSocket pongs or timeout handling.
// A detached stdin thread can be abandoned if the peer leaves at the prompt.
async fn confirmation() -> Result<bool> {
    let (tx, rx) = oneshot::channel();
    std::thread::spawn(move || {
        let mut line = String::new();
        let result = std::io::stdin()
            .read_line(&mut line)
            .map(|_| matches!(line.trim().to_ascii_lowercase().as_str(), "y" | "yes"));
        let _ = tx.send(result);
    });
    Ok(rx.await??)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_origin_for_both_websocket_schemes() {
        let req = request("https://example.org:8443/").unwrap();
        assert_eq!(req.uri(), "wss://example.org:8443/ws");
        assert_eq!(req.headers()["origin"], "https://example.org:8443");
        assert_eq!(
            request("http://[::1]:5000").unwrap().uri(),
            "ws://[::1]:5000/ws"
        );
        for bad in [
            "file:///tmp",
            "https://u:p@host/",
            "http://host/path",
            "https://host/?q=x",
        ] {
            assert!(request(bad).is_err());
        }
    }
}
