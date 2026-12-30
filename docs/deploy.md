# Deploy PocketTransfer

PocketTransfer runs as one Rust process serving the web app and its WebSocket endpoint. Both devices must reach the same process. The server stores rooms and reconnect tokens in memory, so restarting it ends active sessions.

Use the [local network setup](#local-network) for a trusted LAN. For an internet deployment, configure [HTTPS and WebSockets](#https-and-websockets) and [a TURN relay](#stun-and-turn). The relay is a separate service.

## Linux package

From a source checkout, `make package` builds the archive at `target/pockettransfer.tar.gz` and writes `target/pockettransfer.tar.gz.sha256`. If you downloaded a build, put both files in the same directory. The packaged server and CLI run without Rust or Node.js installed.

Run these commands from the directory containing the archive and checksum. For a local build, enter `target/` first.

```sh
sha256sum -c pockettransfer.tar.gz.sha256 &&
  mkdir pockettransfer &&
  tar -xzf pockettransfer.tar.gz -C pockettransfer &&
  cd pockettransfer &&
  ./pockettransfer-server
```

The server listens on `127.0.0.1:5000` by default. Open `http://127.0.0.1:5000` in two tabs and send a small test file. Keep `web/dist` in the extracted directory and start the server from that directory so it can find the web assets.

To try a terminal client, open another terminal in the extracted directory and run `./bin/pockettransfer --help`. The [CLI guide](../cli/README.md) describes sending, receiving, and setting a file size limit. Substitute `./bin/pockettransfer` for the development binary in its examples.

## Local network

Use the server machine’s LAN address on **both devices**. Each device interprets `localhost` as itself. Opening the sender page at the LAN address also puts the correct host in the invite link and QR code.

For a server at `192.168.1.20`, stop any previous local instance and run the packaged binary with its LAN address.

```sh
BIND=192.168.1.20:5000 ./pockettransfer-server
```

From the repository root, choose either the native build or Compose.

```sh
BIND=192.168.1.20:5000 make run
```

```sh
LISTEN_IP=192.168.1.20 docker compose up --build
```

Open `http://192.168.1.20:5000` on both devices. If the page is unreachable, check the host firewall and Wi-Fi client isolation. If the page opens but the devices cannot connect, check whether the network permits direct peer traffic.

Once built, the app can work without internet access on a LAN that permits direct connections. Plain HTTP leaves pairing traffic unprotected. Use sample data for HTTP tests on a trusted network. Browsers may restrict the save picker, temporary storage, clipboard access, and installation outside HTTPS or loopback.

## HTTPS and WebSockets

Serve PocketTransfer at the root of a dedicated HTTPS origin. Terminate TLS at a reverse proxy, forward requests to the Rust server, and preserve WebSocket upgrades on `/ws`. Set `PUBLIC_ORIGIN` to the exact origin that clients open, including a nondefault port if needed. The app selects `wss` automatically on HTTPS pages.

This example assumes Caddy and the Rust process run on the same host, with Caddy directly facing clients. Point your DNS record at the host and replace `share.example.org` in both places. Caddy’s `reverse_proxy` handles the WebSocket upgrade.

```caddyfile
share.example.org {
    reverse_proxy 127.0.0.1:5000 {
        header_up X-Real-IP {remote_host}
    }
}
```

Start the packaged server behind the proxy.

```sh
PUBLIC_ORIGIN=https://share.example.org \
TRUSTED_PROXY=127.0.0.1 \
./pockettransfer-server
```

**Use the proxy address the Rust process actually sees.** The server accepts `X-Real-IP` only from the single IP set in `TRUSTED_PROXY`. The proxy must overwrite the header on every request. If you cannot ensure that all requests from that IP pass through your proxy, leave the setting empty. Clients behind the same proxy may then share a rate limit.

For Compose, copy `.env.example` to `.env` in the checkout, edit the values, and run `docker compose up -d --build`. Keep the published port on loopback when a host proxy provides public access. Container networking can make the proxy appear as a bridge gateway. Verify the source IP before trusting it.

## Configuration

The Rust process reads environment variables at startup. Compose reads its own settings from the shell or `.env`. Keep secrets outside the source tree and the public web directory.

| Setting | Default and behavior |
| --- | --- |
| `BIND` | The native server listens on `127.0.0.1:5000`. The container listens on `0.0.0.0:5000` inside its network namespace. |
| `WEB_ROOT` | Defaults to `web/dist` relative to the working directory. Point it only at public assets. Startup requires an `index.html` file. |
| `LISTEN_IP`, `PORT` | Compose publishes the container port on `127.0.0.1:5000` by default. These settings control the host side of that mapping. |
| `PUBLIC_ORIGIN` | An HTTP or HTTPS origin without a path, query, or credentials. When unset, the server expects an HTTP origin matching the request’s `Host`. |
| `TRUSTED_PROXY` | One IP address. The default is empty, so the server uses the connecting client’s address. |
| `STUN_URLS` | Comma-separated `stun:` URLs. Empty by default. |
| `TURN_URLS`, `TURN_SECRET` | Configure both or leave both empty. URLs are comma-separated and use `turn:` or `turns:`. Only the server and relay need the shared secret. |
| `VITE_RELAY_ONLY` | Set to `true` when building the web client to require a relay. The default allows direct and relayed connections. This setting has no effect on the CLI or an existing bundle. |

## STUN and TURN

PocketTransfer has no external ICE servers configured by default. STUN helps peers find a direct route across networks. When a direct route fails, TURN forwards the encrypted traffic. Allow for the bandwidth of the full transfer in both directions at the relay.

A typical deployment advertises a UDP listener and a TLS listener. Replace these example addresses and supply `TURN_SECRET` separately through your server’s environment.

```dotenv
STUN_URLS=stun:turn.example.org:3478
TURN_URLS=turn:turn.example.org:3478?transport=udp,turns:turn.example.org:5349?transport=tcp
```

- Configure coturn with `use-auth-secret`, a dedicated `realm`, and a long random `static-auth-secret` matching `TURN_SECRET`. Keep the server and relay clocks synchronized. PocketTransfer issues credentials with a one-hour expiry at pairing. Test relay refresh behavior for transfers that may run longer.
- Use an authenticated relay on a separate host. Restrict allocations and bandwidth. Block peer access to private networks, loopback, multicast, and infrastructure metadata endpoints. Expose only the intended listener ports and configured UDP relay range.
- For TURN over TLS, install a certificate valid for the TURN hostname. The HTTPS proxy handles the application and signaling traffic. TURN clients connect to the relay separately.

To force relay use in a source build, run `VITE_RELAY_ONLY=true make run` with working TURN settings. For Compose, set `VITE_RELAY_ONLY=true` in `.env` and rebuild the image. Restore the default and rebuild after testing.

## Operational checks

Run `curl -fsS http://127.0.0.1:5000/healthz` against a default local server. An `ok` response confirms the HTTP process is serving requests. Test signaling, WebRTC, and file delivery separately.

1. Open the public origin in two clients. Create an invitation, join it, and approve the intended receiver. A WebSocket upgrade rejected with HTTP 403 usually indicates an origin mismatch.
2. Transfer a known file on the same LAN, then between Wi-Fi and a mobile network. Open **Connection details** during transfer to check for **Direct** or **Via relay**. Some browsers omit route information.
3. Save the received file and compare it with the original. Track pairing success, time from acceptance to receipt, memory use, and relay bandwidth. Keep filenames, invitation codes, resume tokens, SDP, and ICE candidates out of logs.

| Limit | Scope |
| --- | --- |
| 256 rooms and 512 WebSocket connections | Per server process |
| 90 connection attempts | Per client IP per 60-second window |
| 45 combined create, join, and resume requests | Per client IP per 60-second window |
| 120 incoming messages per 10-second window | Per WebSocket |

The server sends a WebSocket ping every 20 seconds and disconnects peers after 60 seconds without incoming traffic. Allow long-lived WebSocket connections at the proxy. For public hosts, add proxy limits suited to your traffic and consider how many users share a public IP.

## Local relay test

From a Linux checkout with the build tools and Playwright Chromium installed, pre-pull the pinned coturn image. Run the test with a local Docker engine that supports host networking.

```sh
docker pull docker.io/coturn/coturn:4.7.0-alpine
CONTAINER_RUNTIME=docker make turn
```

For Podman, use `podman pull` and `CONTAINER_RUNTIME=podman make turn`. The test uses TCP port 5319 and UDP ports 34789 and 34800–34831 on loopback. It forces both browsers through coturn, inspects the selected ICE candidate pairs, and compares the downloaded bytes with the input. The script removes the temporary container on exit.

**The loopback permissions in this test are for local testing only.** Do not copy them to a public relay. A successful local test still leaves public DNS, certificates, NAT behavior, and firewall rules to verify.

## Build and release checks

The GitHub Actions workflow in `.github/workflows/check.yml` checks Rust and TypeScript, exercises browser transfers and CLI interoperability, and runs TURN and Compose smoke tests on pushes and pull requests. Manual runs and pushes of tags beginning with `v` also run the 1 GiB stream test and upload a Linux x86-64 archive and checksum as build artifacts. Publishing and deployment remain manual.

See the [protocol reference](protocol.md) for pairing deadlines, resumable transfers, and the distinction between delivery and a confirmed save.
