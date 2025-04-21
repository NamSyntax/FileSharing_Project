<h1 align="center">PocketTransfer</h1>

<p align="center">
  Send a file between two devices and know when it arrives.<br>
  Browser or CLI. No account required.
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> &nbsp;·&nbsp;
  <a href="#command-line">CLI</a> &nbsp;·&nbsp;
  <a href="#architecture">Architecture</a> &nbsp;·&nbsp;
  <a href="docs/deploy.md">Deploy</a>
</p>

![PocketTransfer's desktop home screen and the verified receipt on a mobile screen](docs/assets/pockettransfer.png)

PocketTransfer is a self-hosted file transfer app. Each invitation connects one sender and one recipient for a single file. Both devices stay online during the transfer. The server keeps no copy for later download.

## Quick start

Clone the repository and start PocketTransfer with Docker Compose.

```sh
git clone https://github.com/NamSyntax/PocketTransfer.git
cd PocketTransfer
docker compose up --build
```

Or run `make run` with Rust, Node.js 24, pnpm 11 and Make installed. If you have the [Linux archive](docs/deploy.md#linux-package), run `./pockettransfer-server` from the extracted directory.

Open [http://127.0.0.1:5000](http://127.0.0.1:5000) in two tabs to try a transfer.

1. **Choose a file.** In the first tab, select **Send file**, drop a file onto the page or paste an image.
2. **Pair the tabs.** In the second tab, select **Enter code**, type the eight digits shown in the first tab and select **Connect**. The code expires after five minutes.
3. **Approve the transfer.** Check the device name and select **Allow** in the first tab. In the second, review the filename and size, then select **Receive file**.
4. **Keep both tabs open** until the sender sees **Delivery confirmed**. If the recipient sees **Save file**, select it and wait for the download to finish before selecting **Done**.

**Using a phone or another computer?** Open the same [network address](docs/deploy.md#local-network) on both devices. You can then scan the QR code or open the invitation link instead of typing the code. A link to `127.0.0.1` only works on the device that created it.

## Command line

With the server running, build the CLI and send a file from the repository root.

```sh
make cli
./cli/target/debug/pockettransfer send ./photo.jpg
```

Enter the code in a browser, or use a second terminal to receive the file. Replace the sample code with the one printed by the sender, then approve the request in the first terminal.

```sh
./cli/target/debug/pockettransfer receive 01234567 ./received.jpg
```

The CLI never overwrites an existing file. The Linux archive includes the same client at `./bin/pockettransfer`. See the [CLI guide](cli/README.md) for remote servers, size limits and error handling.

## Architecture

![Both clients use WebSocket to negotiate through a Rust server. The file and its receipt travel over WebRTC, directly or through an optional TURN relay.](docs/assets/architecture.svg)

[Editable Excalidraw diagram](docs/assets/architecture.excalidraw) · [Protocol specification](docs/protocol.md) · [Design notes](docs/design.md)

**Pairing.** The Rust server uses Axum and Tokio to manage short-lived rooms in memory. It validates the invitation and forwards connection details over WebSocket after the sender approves the request.

**Transfer.** The TypeScript web app and Rust CLI exchange file details, bytes and receipts over an encrypted WebRTC data channel. A configured TURN relay can forward encrypted packets when the devices cannot connect directly.

**Verification.** Both devices compute SHA-256 as the file moves. The sender sees **Delivery confirmed** only after the recipient verifies the contents and returns a completion receipt. **File saved** means the receiving browser also finished writing to the chosen destination.

## Practical limits

| Situation | What to expect |
| --- | --- |
| The connection drops | Two open browser tabs can resume a paired session after a short interruption. The server reserves a disconnected device’s place for 90 seconds. Reloading the page, restarting the server or using the CLI requires a new transfer. |
| A browser has no save picker | Files up to 32 MiB stay in memory until download. Larger files require browser-managed temporary storage, Web Locks and enough free space. |
| Devices are on different networks | Configure [HTTPS and WebSockets](docs/deploy.md#https-and-websockets) and [STUN and TURN](docs/deploy.md#stun-and-turn). The default setup uses no external connection services. |
| The file is sensitive | Verify the recipient through a trusted channel. Device names are self-reported, and a direct connection can reveal your IP address to the other device. |

## Development

The build uses Rust 1.101, Node.js 24 and pnpm 11.25. Run the following commands from the repository root.

| Command | Purpose |
| --- | --- |
| `make web server cli` | Build the web app, signaling server and command-line client |
| `make check test` | Run formatting, Clippy, type checks and unit tests |
| `make browsers` | Install Chromium and Firefox for Playwright |
| `make e2e` | Test browser transfers, reconnection and CLI interoperability |
| `make turn` | Exercise an [authenticated local TURN relay](docs/deploy.md#local-relay-test) on Linux |
| `make large` | Stream and verify a 1 GiB file in Firefox |
| `make package` | Create `target/pockettransfer.tar.gz` and its SHA-256 checksum on Linux |

For live UI updates, run `make web` once, then start `cargo run --locked` and `pnpm --dir web dev` in separate terminals. Open the URL printed by Vite. It forwards WebSocket traffic to the Rust server on port 5000. Leave `PUBLIC_ORIGIN` unset for local development.

## Project history

PocketTransfer began in 2023 as a university course project for **Computer Networks**. The [original implementation](https://github.com/NamSyntax/PocketTransfer/tree/a87597a768738dcb90a2344de506e8ea7c2b73d0) used Node.js and Socket.IO. The current version keeps the original two-device workflow and adds explicit approval, streaming and verified delivery.

**Author** &nbsp; [NamSyntax](https://github.com/NamSyntax) &nbsp;·&nbsp; [namsyntax@gmail.com](mailto:namsyntax@gmail.com)
