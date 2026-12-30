mod config;
mod rooms;
#[cfg(test)]
mod tests;

use std::{
    collections::HashMap,
    net::{IpAddr, SocketAddr},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use axum::{
    Router,
    extract::{
        ConnectInfo, State, WebSocketUpgrade,
        ws::{Message, WebSocket},
    },
    http::{HeaderMap, HeaderValue, StatusCode, header},
    middleware,
    response::{IntoResponse, Response},
    routing::get,
};
use tokio::{
    net::TcpListener,
    sync::{Semaphore, watch},
    time::{interval, timeout},
};
use tower_http::services::ServeDir;

use config::Config;
use rooms::{Client, Command, Rooms};

const MAX_SOCKETS: usize = 512;
const MAX_MESSAGE: usize = 32 * 1024;
const RATE_WINDOW: Duration = Duration::from_secs(60);

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let config = Config::load()?;
    if !config.web_root.join("index.html").is_file() {
        return Err("missing WEB_ROOT/index.html, build the web app or set WEB_ROOT".into());
    }
    let listener = TcpListener::bind(config.bind).await?;
    eprintln!("PocketTransfer listening on {}", listener.local_addr()?);
    let state = Server::new(config);
    let app = routes(&state);
    let stop = state.stop.clone();
    tokio::spawn(sweep(state.clone()));
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(async move {
        shutdown().await;
        stop.send_replace(true);
    })
    .await?;
    // Upgraded WebSockets run independently of HTTP graceful shutdown.
    let _ = timeout(
        Duration::from_secs(6),
        state.slots.acquire_many(MAX_SOCKETS as u32),
    )
    .await;
    Ok(())
}

async fn shutdown() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        let mut terminate = signal(SignalKind::terminate()).expect("install SIGTERM handler");
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {},
            _ = terminate.recv() => {},
        }
    }
    #[cfg(not(unix))]
    let _ = tokio::signal::ctrl_c().await;
}

struct Server {
    config: Config,
    rooms: Mutex<Rooms>,
    limits: Mutex<HashMap<IpAddr, Quota>>,
    slots: Arc<Semaphore>,
    stop: watch::Sender<bool>,
}

impl Server {
    fn new(config: Config) -> Arc<Self> {
        Arc::new(Self {
            config,
            rooms: Mutex::default(),
            limits: Mutex::default(),
            slots: Arc::new(Semaphore::new(MAX_SOCKETS)),
            stop: watch::channel(false).0,
        })
    }

    // Opening a new socket does not reset the budget for guessing room codes.
    fn allow(&self, ip: IpAddr, kind: Request) -> bool {
        let mut limits = self.limits.lock().unwrap();
        if limits.len() >= 4096 && !limits.contains_key(&ip) {
            return false;
        }
        let quota = limits.entry(ip).or_insert_with(Quota::new);
        if quota.start.elapsed() >= RATE_WINDOW {
            *quota = Quota::new();
        }
        let remaining = match kind {
            Request::Connect => &mut quota.connect,
            Request::Admission => &mut quota.admit,
        };
        if *remaining == 0 {
            return false;
        }
        *remaining -= 1;
        true
    }
}

enum Request {
    Connect,
    Admission,
}

struct Quota {
    start: Instant,
    connect: u16,
    admit: u16,
}

impl Quota {
    fn new() -> Self {
        Self {
            start: Instant::now(),
            connect: 90,
            admit: 45,
        }
    }
}

async fn sweep(server: Arc<Server>) {
    let mut stop = server.stop.subscribe();
    let mut tick = interval(Duration::from_secs(1));
    while !*stop.borrow() {
        tokio::select! {
            _ = stop.changed() => break,
            _ = tick.tick() => {
                server.rooms.lock().unwrap().expire(Instant::now());
                server.limits.lock().unwrap().retain(|_, q| q.start.elapsed() < RATE_WINDOW);
            }
        }
    }
}

fn routes(server: &Arc<Server>) -> Router {
    Router::new()
        .route("/healthz", get(|| async { "ok\n" }))
        .route("/ws", get(upgrade))
        .fallback_service(ServeDir::new(&server.config.web_root))
        .layer(middleware::map_response(headers))
        .with_state(server.clone())
}

async fn headers(mut response: Response) -> Response {
    let h = response.headers_mut();
    h.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static(
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; worker-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    ));
    h.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    h.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    h.insert(
        "permissions-policy",
        HeaderValue::from_static("camera=(), microphone=(), geolocation=()"),
    );
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    response
}

async fn upgrade(
    State(server): State<Arc<Server>>,
    ConnectInfo(remote): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    if !server.config.same_origin(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let ip = server.config.client_ip(remote.ip(), &headers);
    if !server.allow(ip, Request::Connect) {
        return StatusCode::TOO_MANY_REQUESTS.into_response();
    }
    let Ok(permit) = server.slots.clone().try_acquire_owned() else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    ws.max_message_size(MAX_MESSAGE)
        .max_frame_size(MAX_MESSAGE)
        .read_buffer_size(8 * 1024)
        .write_buffer_size(8 * 1024)
        .on_upgrade(move |socket| async move {
            let _permit = permit;
            handle(socket, server, ip).await;
        })
}

async fn handle(mut socket: WebSocket, server: Arc<Server>, ip: IpAddr) {
    let (client, mut outbound) = Client::new();
    let mut stop = server.stop.subscribe();
    let mut binding = None;
    let mut heartbeat = interval(Duration::from_secs(20));
    heartbeat.tick().await;
    let mut last_seen = Instant::now();
    let mut window = Instant::now();
    let mut messages = 0;
    while !*stop.borrow() {
        let reply = tokio::select! {
            _ = stop.changed() => break,
            _ = client.overflow.notified() => break,
            _ = heartbeat.tick() => {
                if last_seen.elapsed() >= Duration::from_secs(60) {
                    break;
                }
                Message::Ping(Default::default())
            }
            Some(text) = outbound.recv() => Message::Text(text.into()),
            incoming = socket.recv() => {
                let Some(Ok(message)) = incoming else { break };
                last_seen = Instant::now();
                if window.elapsed() >= Duration::from_secs(10) {
                    window = last_seen;
                    messages = 0;
                }
                messages += 1;
                if messages > 120 { break; }
                match message {
                    Message::Text(text) => {
                        let result = match serde_json::from_str::<Command>(&text) {
                            Err(_) => Err("invalid_message"),
                            Ok(cmd) if cmd.admission() && !server.allow(ip, Request::Admission) => Err("rate_limited"),
                            Ok(cmd) => server.rooms.lock().unwrap().apply(
                                &client, &mut binding, cmd, &server.config.ice, Instant::now()
                            ),
                        };
                        if let Err(code) = result {
                            client.error(code);
                        }
                    }
                    Message::Binary(_) => client.error("invalid_message"),
                    Message::Close(_) => break,
                    Message::Ping(_) | Message::Pong(_) => {}
                }
                continue;
            }
        };
        if !matches!(
            timeout(Duration::from_secs(5), socket.send(reply)).await,
            Ok(Ok(()))
        ) {
            break;
        }
    }
    server
        .rooms
        .lock()
        .unwrap()
        .disconnect(&client, binding, Instant::now());
    let _ = timeout(Duration::from_secs(1), socket.send(Message::Close(None))).await;
}
