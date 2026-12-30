use std::{
    env,
    net::{IpAddr, SocketAddr},
    path::PathBuf,
    time::{SystemTime, UNIX_EPOCH},
};

use axum::http::{HeaderMap, Uri, header};
use base64::{Engine, engine::general_purpose::STANDARD};
use hmac::{Hmac, Mac};
use serde::Serialize;
use sha1::Sha1;

pub struct Config {
    pub bind: SocketAddr,
    pub web_root: PathBuf,
    pub public_origin: Option<String>,
    pub trusted_proxy: Option<IpAddr>,
    pub ice: Ice,
}

fn setting(key: &str) -> Result<Option<String>, String> {
    match env::var(key) {
        Ok(value) => Ok(Some(value).filter(|s| !s.trim().is_empty())),
        Err(env::VarError::NotPresent) => Ok(None),
        Err(_) => Err(format!("{key} must be valid UTF-8")),
    }
}

impl Config {
    pub fn load() -> Result<Self, String> {
        Ok(Self {
            bind: setting("BIND")?
                .as_deref()
                .unwrap_or("127.0.0.1:5000")
                .parse()
                .map_err(|_| "BIND must be an IP address and port")?,
            web_root: setting("WEB_ROOT")?
                .unwrap_or_else(|| "web/dist".into())
                .into(),
            public_origin: setting("PUBLIC_ORIGIN")?
                .map(|s| parse_origin(&s))
                .transpose()?,
            trusted_proxy: setting("TRUSTED_PROXY")?
                .map(|s| {
                    s.parse()
                        .map_err(|_| "TRUSTED_PROXY must be one IP address")
                })
                .transpose()?,
            ice: Ice::new(
                setting("STUN_URLS")?.as_deref().unwrap_or(""),
                setting("TURN_URLS")?.as_deref().unwrap_or(""),
                setting("TURN_SECRET")?,
            )?,
        })
    }

    pub fn same_origin(&self, headers: &HeaderMap) -> bool {
        if headers.get_all(header::ORIGIN).iter().count() != 1 {
            return false;
        }
        let Some(origin) = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()) else {
            return false;
        };
        if let Some(public) = &self.public_origin {
            return origin == public;
        }
        // Direct connections use plain HTTP. Terminating TLS at a reverse
        // proxy requires pinning PUBLIC_ORIGIN to the external HTTPS origin.
        headers
            .get(header::HOST)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|host| origin.strip_prefix("http://") == Some(host))
    }

    pub fn client_ip(&self, remote: IpAddr, headers: &HeaderMap) -> IpAddr {
        // Never trust forwarding headers from other clients. Configure the
        // proxy to replace (not append to) X-Real-IP on every request.
        if self.trusted_proxy == Some(remote)
            && let Some(ip) = headers
                .get("x-real-ip")
                .and_then(|v| v.to_str().ok())
                .and_then(|s| s.parse::<IpAddr>().ok())
        {
            return ip.to_canonical();
        }
        remote.to_canonical()
    }
}

fn parse_origin(value: &str) -> Result<String, &'static str> {
    const ERROR: &str =
        "PUBLIC_ORIGIN must be an http(s) origin with no path, credentials or query";
    let origin = value.strip_suffix('/').unwrap_or(value);
    let uri = origin.parse::<Uri>().map_err(|_| ERROR)?;
    let scheme = uri.scheme_str().ok_or(ERROR)?;
    let host = uri.authority().ok_or(ERROR)?;
    if !matches!(scheme, "http" | "https")
        || host.as_str().contains('@')
        || host.host().is_empty()
        || format!("{scheme}://{host}") != origin
    {
        return Err(ERROR);
    }
    Ok(origin.to_ascii_lowercase())
}

pub struct Ice {
    stun: Vec<String>,
    turn: Vec<String>,
    secret: Option<String>,
}

#[derive(Serialize)]
pub struct IceServer<'a> {
    urls: &'a [String],
    #[serde(skip_serializing_if = "Option::is_none")]
    username: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    credential: Option<String>,
}

impl Ice {
    pub fn new(stun: &str, turn: &str, secret: Option<String>) -> Result<Self, &'static str> {
        let parse = |list: &str| {
            list.split(',')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from)
                .collect::<Vec<_>>()
        };
        let stun = parse(stun);
        let turn = parse(turn);
        for url in &stun {
            if !valid_ice_url(url, false) {
                return Err("STUN_URLS must contain comma-separated stun:host[:port] URLs");
            }
        }
        for url in &turn {
            if !valid_ice_url(url, true) {
                return Err("TURN_URLS must contain comma-separated turn: or turns: URLs");
            }
        }
        if turn.is_empty() != secret.is_none() {
            return Err("set TURN_URLS and TURN_SECRET together");
        }
        Ok(Self { stun, turn, secret })
    }

    pub fn servers(&self) -> Vec<IceServer<'_>> {
        let mut servers = Vec::new();
        if !self.stun.is_empty() {
            servers.push(IceServer {
                urls: &self.stun,
                username: None,
                credential: None,
            });
        }
        if let Some(secret) = &self.secret {
            // coturn's TURN REST API expects base64(HMAC-SHA1(secret, username)).
            // The random suffix identifies this allocation, never the device or room.
            let now = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default();
            let username = format!("{}:{:016x}", now.as_secs() + 3600, rand::random::<u64>());
            let mut mac =
                Hmac::<Sha1>::new_from_slice(secret.as_bytes()).expect("HMAC accepts any key size");
            mac.update(username.as_bytes());
            servers.push(IceServer {
                urls: &self.turn,
                username: Some(username),
                credential: Some(STANDARD.encode(mac.finalize().into_bytes())),
            });
        }
        servers
    }
}

fn valid_ice_url(url: &str, turn: bool) -> bool {
    let Some((scheme, rest)) = url.split_once(':') else {
        return false;
    };
    if !(if turn {
        matches!(scheme, "turn" | "turns")
    } else {
        scheme == "stun"
    }) {
        return false;
    }
    let host = match rest.split_once('?') {
        Some((host, "transport=tcp" | "transport=udp")) if turn => host,
        Some(_) => return false,
        None => rest,
    };
    !host.contains('@')
        && host.parse::<axum::http::uri::Authority>().is_ok_and(|a| {
            !a.host().is_empty() && (a.as_str() == a.host() || a.port_u16().is_some())
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_non_origin_configuration() {
        for bad in [
            "null",
            "file://host",
            "https://foo@site.test",
            "https://x/y",
            "http://x?q=1",
        ] {
            assert!(parse_origin(bad).is_err());
        }
        assert_eq!(
            parse_origin("https://SITE.test/").unwrap(),
            "https://site.test"
        );
    }

    #[test]
    fn ice_credentials_are_scoped_to_a_short_lived_random_username() {
        assert!(Ice::new("", "turn:x", None).is_err());
        assert!(Ice::new("https://bad", "", None).is_err());
        assert!(Ice::new("", "turn:user@host", Some("secret".into())).is_err());
        let ice = Ice::new(
            "stun:example.org:3478",
            "turn:[::1]:3478, turns:relay.test:443?transport=tcp",
            Some("secret".into()),
        )
        .unwrap();
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs();
        let servers = ice.servers();
        assert!(servers[0].credential.is_none());
        let username = servers[1].username.as_ref().unwrap();
        assert_ne!(ice.servers()[1].username.as_ref().unwrap(), username);
        let expiry: u64 = username.split_once(':').unwrap().0.parse().unwrap();
        assert!((now + 3600..=now + 3602).contains(&expiry));
        let mut mac = Hmac::<Sha1>::new_from_slice(b"secret").unwrap();
        mac.update(username.as_bytes());
        mac.verify_slice(
            &STANDARD
                .decode(servers[1].credential.as_ref().unwrap())
                .unwrap(),
        )
        .unwrap();
    }
}
