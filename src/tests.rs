//! Exercise the public protocol through real HTTP upgrades and TCP connections.
use super::*;
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tokio::net::TcpStream;
use tokio_tungstenite::{
    MaybeTlsStream, WebSocketStream, connect_async,
    tungstenite::{Error, Message as Frame, client::IntoClientRequest},
};

const WAIT: Duration = Duration::from_secs(3);

struct TestServer {
    server: Arc<Server>,
    addr: SocketAddr,
}

impl TestServer {
    async fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = Server::new(Config {
            bind: addr,
            web_root: "web/dist".into(),
            public_origin: None,
            trusted_proxy: None,
            ice: config::Ice::new("stun:stun.example.org:3478", "", None).unwrap(),
        });
        let app = routes(&server);
        tokio::spawn(async move {
            axum::serve(
                listener,
                app.into_make_service_with_connect_info::<SocketAddr>(),
            )
            .await
            .unwrap();
        });
        Self { server, addr }
    }

    async fn connect(&self, origin: Option<&str>) -> Result<Browser, Error> {
        let mut req = format!("ws://{}/ws", self.addr)
            .into_client_request()
            .unwrap();
        if let Some(origin) = origin {
            req.headers_mut()
                .insert(header::ORIGIN, origin.parse().unwrap());
        }
        let (ws, response) = connect_async(req).await?;
        assert_eq!(response.headers()[header::X_FRAME_OPTIONS], "DENY");
        Ok(Browser(ws))
    }

    async fn open(&self) -> Browser {
        self.connect(Some(&format!("http://{}", self.addr)))
            .await
            .unwrap()
    }

    fn expire_after(&self, secs: u64) {
        self.server
            .rooms
            .lock()
            .unwrap()
            .expire(Instant::now() + Duration::from_secs(secs));
    }

    async fn request(&self) -> (Browser, Browser, Value, Value) {
        let (mut a, mut b) = (self.open().await, self.open().await);
        let created = a.create().await;
        let code = created["code"].as_str().unwrap();
        assert_eq!(code.len(), 8);
        assert_eq!(created["expiresIn"], 300);
        b.send(
            json!({"type":"join", "name":"Phone", "code":format!("{}-{}", &code[..4], &code[4..])}),
        )
        .await;
        let pending = b.recv("pending").await;
        assert_eq!(
            a.recv("request").await,
            json!({"type":"request", "name":"Phone"})
        );
        assert_ne!(created["token"], pending["token"]);
        (a, b, created, pending)
    }
}

struct Browser(WebSocketStream<MaybeTlsStream<TcpStream>>);

impl Browser {
    async fn send(&mut self, value: Value) {
        self.0
            .send(Frame::Text(value.to_string().into()))
            .await
            .unwrap();
    }

    async fn recv(&mut self, kind: &str) -> Value {
        let frame = timeout(WAIT, self.0.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let value: Value = serde_json::from_str(frame.to_text().unwrap()).unwrap();
        assert_eq!(value["type"], kind, "unexpected frame: {value}");
        value
    }

    async fn error(&mut self, value: Value, code: &str) {
        self.send(value).await;
        assert_eq!(self.recv("error").await["code"], code);
    }

    async fn create(&mut self) -> Value {
        self.send(json!({"type":"create","name":"Laptop"})).await;
        self.recv("created").await
    }
}

async fn approve(a: &mut Browser, b: &mut Browser) {
    a.send(json!({"type":"approve"})).await;
    assert_eq!(
        a.recv("paired").await,
        json!({
            "type":"paired", "name":"Phone", "generation":0,
            "iceServers":[{"urls":["stun:stun.example.org:3478"]}]
        })
    );
    assert_eq!(b.recv("paired").await["name"], "Laptop");
}

#[tokio::test]
async fn approval_required_and_only_the_approved_peer_can_signal() {
    let server = TestServer::start().await;
    let (mut a, mut b, created, pending) = server.request().await;
    let mut third = server.open().await;
    let join = json!({"type":"join","name":"third","code":created["code"]});
    third.error(join.clone(), "invalid_code").await;
    third
        .error(
            json!({"type":"resume","token":pending["token"]}),
            "invalid_token",
        )
        .await;
    let offer = json!({"type":"signal","data":{"description":{"type":"offer","sdp":"..."}}});
    a.error(offer.clone(), "invalid_state").await;
    b.error(json!({"type":"approve"}), "invalid_state").await;
    b.error(json!({"type":"reject"}), "invalid_state").await;
    approve(&mut a, &mut b).await;
    third.error(join, "invalid_code").await;
    third.error(offer.clone(), "invalid_state").await;
    a.error(
        json!({"type":"signal","uid":"third","data":{}}),
        "invalid_message",
    )
    .await;
    a.send(offer.clone()).await;
    assert_eq!(b.recv("signal").await, offer);
    let ice = json!({"type":"signal","data":{"candidate":{"candidate":"ice"}}});
    b.send(ice.clone()).await;
    assert_eq!(a.recv("signal").await, ice);
    b.send(json!({"type":"leave"})).await;
    assert_eq!(a.recv("ended").await["reason"], "left");
    assert_eq!(b.recv("ended").await["reason"], "left");
    third
        .error(
            json!({"type":"resume","token":created["token"]}),
            "invalid_token",
        )
        .await;
}

#[tokio::test]
async fn disconnected_peer_returns_and_stale_sockets_lose_authority() {
    let server = TestServer::start().await;
    let (mut a, mut b, created, pending) = server.request().await;
    approve(&mut a, &mut b).await;
    b.0.close(None).await.unwrap();
    a.recv("away").await;
    let mut new_b = server.open().await;
    new_b
        .error(json!({"type":"resume","token":"bad"}), "invalid_token")
        .await;
    new_b
        .send(json!({"type":"resume","token":pending["token"]}))
        .await;
    a.recv("paired").await;
    new_b.recv("paired").await;
    let mut new_a = server.open().await;
    new_a
        .send(json!({"type":"resume","token":created["token"]}))
        .await;
    let generation = new_a.recv("paired").await["generation"].clone();
    assert_eq!(generation, 2);
    assert_eq!(new_b.recv("paired").await["generation"], generation);
    assert_eq!(a.recv("ended").await["reason"], "disconnected");
    a.error(json!({"type":"leave"}), "invalid_state").await;
    a.0.close(None).await.unwrap();
    let signal = json!({"type":"signal","data":{"candidate":null}});
    new_a
        .send(json!({"type":"signal","generation":1,"data":{"stale":true}}))
        .await;
    new_a
        .send(json!({"type":"signal","generation":generation, "data":signal["data"]}))
        .await;
    assert_eq!(new_b.recv("signal").await, signal);
    new_a.0.close(None).await.unwrap();
    new_b.recv("away").await;
    server.expire_after(91);
    assert_eq!(new_b.recv("ended").await["reason"], "expired");
    new_b
        .error(
            json!({"type":"resume","token":pending["token"]}),
            "invalid_token",
        )
        .await;
}

#[tokio::test]
async fn rejection_expiry_and_preapproval_disconnect_release_rooms() {
    let server = TestServer::start().await;
    let (mut a, mut b, _, _) = server.request().await;
    a.send(json!({"type":"reject"})).await;
    assert_eq!(a.recv("ended").await["reason"], "rejected");
    assert_eq!(b.recv("ended").await["reason"], "rejected");
    let created = a.create().await;
    server.expire_after(301);
    assert_eq!(a.recv("ended").await["reason"], "expired");
    b.error(
        json!({"type":"join","name":"phone","code":created["code"]}),
        "invalid_code",
    )
    .await;
    let (mut a, mut b, _, _) = server.request().await;
    a.0.close(None).await.unwrap();
    assert_eq!(b.recv("ended").await["reason"], "disconnected");
}

#[tokio::test]
async fn simultaneous_join_has_only_one_winner() {
    let server = TestServer::start().await;
    let (mut a, mut first, mut second) = (
        server.open().await,
        server.open().await,
        server.open().await,
    );
    let created = a.create().await;
    let join = |name: &str| json!({"type":"join","name":name,"code":created["code"]});
    tokio::join!(first.send(join("one")), second.send(join("two")));
    let (winner, loser) = match a.recv("request").await["name"].as_str() {
        Some("one") => (&mut first, &mut second),
        Some("two") => (&mut second, &mut first),
        _ => panic!("unknown peer"),
    };
    winner.recv("pending").await;
    assert_eq!(loser.recv("error").await["code"], "invalid_code");
}

#[tokio::test]
async fn blocks_cross_origin_binary_malformed_and_oversize_frames() {
    let server = TestServer::start().await;
    for origin in [None, Some("null"), Some("https://other.test")] {
        let Err(Error::Http(response)) = server.connect(origin).await else {
            panic!("expected upgrade rejection");
        };
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
    }
    let mut ws = server.open().await;
    for frame in [Frame::Binary(vec![1, 2].into()), Frame::Text("{".into())] {
        ws.0.send(frame).await.unwrap();
        assert_eq!(ws.recv("error").await["code"], "invalid_message");
    }
    ws.error(json!({"type":"create","name":"  "}), "invalid_name")
        .await;
    ws.error(json!({"type":"signal","data":1}), "invalid_message")
        .await;
    ws.0.send(Frame::Text("x".repeat(MAX_MESSAGE + 1).into()))
        .await
        .unwrap();
    let next = timeout(WAIT, ws.0.next()).await.unwrap();
    assert!(matches!(
        next,
        None | Some(Err(_)) | Some(Ok(Frame::Close(_)))
    ));
}

#[tokio::test]
async fn join_budget_is_shared_across_connections() {
    let server = TestServer::start().await;
    let mut a = server.open().await;
    let mut b = server.open().await;
    let join = json!({"type":"join","code":"12345678","name":"Guest"});
    for _ in 0..45 {
        a.error(join.clone(), "invalid_code").await;
    }
    b.error(join, "rate_limited").await;
}
