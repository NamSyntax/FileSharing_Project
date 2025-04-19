# PocketTransfer design notes

PocketTransfer started as a **Computer Networks** course project in 2023. The [original app](https://github.com/NamSyntax/FileSharing_Project/tree/a87597a768738dcb90a2344de506e8ea7c2b73d0) paired two browser tabs through a Node.js server and relayed file chunks over Socket.IO. Its simplest interaction still works well. One person chooses a file and the other enters a short code.

The main design question was how to tell the sender that the other device had actually received the file.

## What changed

| Observation in the course project | Decision in PocketTransfer |
| --- | --- |
| A client supplied the destination socket ID. A later join could replace the receiver. | The signaling server owns both roles. The first request reserves the receiver slot until the sender accepts, declines or lets the code expire. |
| The receive screen opened even when the code was invalid. | The client waits for a server response and lets the user correct the code in place. |
| Selecting a second file while the first was in flight could mix the two transfers. | A session carries one transfer ID and one file. The browser rejects multi-file drops. |
| Progress advanced as data left the sender. An empty file could display `NaN%`. | The receiver acknowledges a contiguous byte count, checks the digest and sends a final receipt. An empty file goes directly to verification. |
| The sender read the whole file and repeatedly copied the remaining bytes. | It now reads by offset, caps outstanding data and waits for acknowledgments before reading more. |
| The receiver assembled the entire payload in memory. | Storage is selected before transfer. Large files stream to a chosen destination or a temporary browser file where supported. |

## Why separate signaling from file transfer?

The signaling service needs to know which two devices may connect. It handles invitations, approval, WebRTC negotiation and short-lived reconnection tokens. A single process can keep this state in memory. Restarting it ends every active session.

The endpoints need access to the file. They exchange the name, size, bytes and receipts on a reliable, ordered WebRTC data channel. A direct connection keeps the payload off the application server. When a TURN relay is needed, its operator must budget for both incoming and outgoing traffic.

A link grants access to a live invitation. Offline downloads would require a storage service, retention rules and a separate access model. The current design deliberately requires both endpoints to stay online.

## Code map

| Location | Responsibility |
| --- | --- |
| `src/main.rs` and `src/config.rs` | Static assets, WebSocket upgrades, rate limits, origin checks and ICE configuration |
| `src/rooms.rs` | Room membership, approval, expiration and reconnection |
| `web/src/main.ts` and `web/src/ui.ts` | User actions, view state, progress and receipts |
| `web/src/session/` | WebSocket lifecycle, peer negotiation and recovery |
| `web/src/transfer/` | Framing, flow control, hashing, file output and cleanup |
| `cli/src/` | Native Rust client using the same signaling and transfer protocol |
| `web/e2e/` and `cli/interop.cjs` | Browser, relay, large file and cross-client tests |

The [protocol specification](protocol.md) describes the messages and state transitions. The [deployment guide](deploy.md) covers network configuration and operational limits.

## Early transport experiments

Before the Rust rewrite, a [local test harness](lab/replay.cjs) sent a synthetic 4 MiB file between two Chromium tabs. Each run measured the interval from starting the send to assembling a Blob on the receiver. The connections were already open. Pairing, hashing and disk writes were outside the timed interval.

| Prototype | Median of 10 runs |
| --- | ---: |
| Original Socket.IO loop, waiting after each 4 KiB chunk | 1,225.2 ms |
| Socket.IO with offset reads and batches of sixteen 16 KiB chunks | 83.9 ms |
| Direct WebRTC with 16 KiB frames and a bounded send buffer | 2,572.65 ms |

The batched Socket.IO prototype was fastest on this machine. It changed the file reads, UI updates and sending cadence together, so the experiment cannot attribute the improvement to one change. WebRTC was chosen for its direct data path. These figures describe the early JavaScript prototypes only.

<details>
<summary>Measurement setup and raw timings</summary>

The two batches ran on one Linux machine using headless Chromium 151.0.7922.34, Playwright 1.62.1, Node.js 24.24.0, Express 4.18.2 and Socket.IO 4.6.1. Each batch included one warm-up per transport followed by five measured transfers per transport in rotating order. All 30 measured transfers produced the expected SHA-256 digest. The WebRTC prototype used no external STUN or TURN service.

| Prototype | First batch in ms | Second batch in ms |
| --- | --- | --- |
| Original | 1333.4, 1331.8, 1314.4, 1235.8, 1205.7 | 1202.1, 1183.5, 1160.7, 1309.6, 1214.6 |
| Batched | 90.1, 84.7, 87.3, 82.1, 81.8 | 80.9, 83.8, 83.7, 85.4, 84.0 |
| WebRTC | 4576.1, 1351.5, 2972.7, 1806.5, 2601.4 | 3016.6, 2584.6, 1775.4, 1802.5, 2560.7 |

</details>

### Reproduce a batch

From a checkout with the original Git history, Node.js and npm, extract the course project into a temporary directory. The harness verifies the original server source and starts it on an ephemeral loopback port.

```sh
work=$(mktemp -d)
git archive a87597a | tar -x -C "$work"
cp docs/lab/replay.cjs "$work/"
cd "$work"
npm ci --ignore-scripts
npm install --no-save --package-lock=false --ignore-scripts playwright@1.62.1
npx playwright install chromium
node replay.cjs
```

## What to measure next

For the current app, compare a direct LAN transfer, a Wi-Fi to cellular transfer and a forced relay transfer on physical devices. Record pairing failures, time from acceptance to verified delivery, peak memory, bytes relayed and recovery after a network change. Track browser storage behavior separately, especially on mobile devices. The [local test suite](../README.md#development) provides a repeatable baseline for those checks.
