# PocketTransfer protocol v1

One session transfers one file from one sender to one receiver. Both devices stay online. A WebSocket connects each device to the signaling server for pairing and WebRTC negotiation. The devices exchange file details, bytes, and receipts over a WebRTC data channel, directly or through a TURN relay.

The signaling server keeps room state in memory. It has no file upload endpoint or offline delivery queue. See [Deploy PocketTransfer](deploy.md) for network configuration and the [CLI guide](../cli/README.md) for terminal commands.

## Pairing

Open `/ws` on the application origin using `ws` or `wss`. The upgrade request must include the matching HTTP or HTTPS `Origin`. Send one JSON object per WebSocket text message. The server limits incoming frames and messages to 32 KiB.

Each message has a `type` field. The other fields sit alongside it. Keep invitation codes as strings so leading zeros survive.

```json
{"type":"join","code":"01234567","name":"Mac"}
```

| Client command | Server response |
| --- | --- |
| Sender sends `create` with `name` | The sender receives `created` with `code`, `expiresIn` in seconds, and `token`. |
| Receiver sends `join` with `name` and `code` | The receiver gets `pending` with its own `token`. The sender gets `request` with the receiver’s `name`. |
| Sender sends `approve` | Both devices receive `paired` with the other device’s `name`, an `iceServers` array, and a `generation` number. |
| Either device sends `signal` with `generation` and `data` | The other device receives `signal` with `data` for the current negotiation. The server selects the destination from the approved pair. |
| A returning device sends `resume` with its `token` | The new socket takes over that role. The server sends `paired` to both devices when both are online, or `away` to the device waiting for its peer. |
| Sender sends `reject` before approval, or either device sends `leave` | The server sends `ended` with a `reason` to connected participants and removes the room. |

An eight-digit code expires five minutes after creation. The sender must approve within that window. A pending receiver occupies the only receiver slot. A second join returns `error` with `code` set to `invalid_code`, as does an unknown or expired code. A disconnect before approval ends the room.

Approval starts a 24-hour session limit. The sender creates the SDP offer and the receiver answers. Each `signal.data` object carries either `description` or `candidate`. Queue early ICE candidates until the remote description is set.

## File transfer

The sender opens one reliable, ordered data channel labeled `pockettransfer-v1`. Leave both retransmission limits unset. Each text message is a JSON control object of at most 4 KiB. It includes `v` set to `1`, a random transfer `id` of 32 lowercase hexadecimal digits, and a `kind`. Use the same ID for the entire transfer, including reconnects.

```json
{"v":1,"id":"034aaf058de44243bcfa669038817e62","kind":"offer","name":"report.pdf","size":16385,"frame":16384}
```

| Direction | Message | Meaning |
| --- | --- | --- |
| Sender to receiver | `offer` with `name`, `size`, `frame` | Describe the file and the proposed binary message size in bytes. |
| Receiver to sender | `ready` with `offset` | The receiver accepted the file and prepared the output. Start at this byte position. |
| Sender to receiver | Binary messages | Send consecutive raw file bytes without an application header. |
| Receiver to sender | `ack` with `offset` | The receiver has processed all bytes before this position. |
| Sender to receiver | `finish` with `digest` | The sender has queued the final byte and computed SHA-256 over the entire file. |
| Receiver to sender | `verified` with `digest` | The receiver checked the byte count and matched its own SHA-256 digest against the sender’s. |
| Receiver to sender | `complete` with `saved` | The receiver reports whether it has saved the verified file to the chosen destination. |

The sender waits for `ready` before sending file bytes. In the example above, a fresh transfer starts at offset zero and sends a 16,384-byte message followed by a one-byte message. An empty file goes straight from `ready` to `finish`, with the SHA-256 digest of empty input.

### Framing and flow control

- Sizes and offsets are nonnegative integers up to `2^53 - 1`. Treat `name` as a suggested filename. Reject blank names, `.`, `..`, path separators, ASCII controls, Unicode characters in `U+202A–U+202E` or `U+2066–U+2069`, and names longer than 255 UTF-16 code units.
- The sender chooses a frame size between 1 KiB and 16 KiB. The web client uses the smaller of 16 KiB and the negotiated SCTP message limit when finite and positive. The CLI sends 16 KiB frames. Only the final frame may be shorter.
- Keep at most 1 MiB of payload ahead of the last acknowledged offset. Acknowledge after at least 128 KiB of new data and at the end of a nonempty file. The last `ack` can cross `finish` in transit. An acknowledgment records progress through the output stream. It makes no guarantee about durable storage.
- The web sender also pauses reads when the data channel’s `bufferedAmount` reaches 512 KiB. A low-buffer event at 256 KiB allows the sender to resume. These thresholds bound application work in flight. Browser and operating system buffers add their own memory costs.

### Verification and storage

Both endpoints compute SHA-256 incrementally and encode the digest as 64 lowercase hexadecimal digits. Invalid framing, an unexpected transfer ID, or a digest mismatch stops the transfer. Either peer can signal `cancel` or `error`. The sender reports success only after a matching `verified` followed by `complete`.

| Receiver | Output handling | Final receipt |
| --- | --- | --- |
| Browser with a save picker | Write to the selected destination and close the stream after verification. | `saved: true` after close succeeds |
| Browser without a picker, up to 32 MiB | Keep a bounded in-memory Blob and offer a download. | `saved: false` |
| Browser without a picker, above 32 MiB | Check the browser quota, then stream to a temporary file in the origin private file system (OPFS). This requires writable OPFS and Web Locks. | `saved: false` |
| CLI | Write to a temporary file in the destination directory, sync it, and publish the verified file without overwriting an existing path. | `saved: true` after publication |

For `saved: false`, the browser provides a local download URL. Select **Save file** and wait for the download to finish before selecting **Done** or closing the tab. The sender cannot tell whether the user completed this step. A browser that cannot provide any of the listed storage options declines to start the transfer.

Temporary browser files use random names in `pockettransfer-receive-v1`. Each file has its own exclusive Web Lock through the download step. On cancellation or dismissal, the app releases the output and attempts to remove the temporary copy. After an abrupt exit, the next visit checks only generated file names in that directory and skips entries locked by active tabs.

## Reconnection

Only browser-to-browser transfers can resume, and both original tabs must remain open. Reloading either tab loses its in-memory token, file state, and running hash. If either endpoint uses the CLI, start a new session after interruption.

1. After approval, the server sends `away` to the remaining peer when a socket disconnects. The disconnected peer has 90 seconds to reclaim its role using the private 32-byte token issued in `created` or `pending`. The browser retries with increasing delays. The token never appears in a QR code, invite URL, or local storage.
2. Each successful `resume` increments `generation`. The server drops signals for older generations. The initial generation is zero, which is also the default when a client omits the field. The CLI uses that initial generation only.
3. On a new channel, repeat the file offer with the original ID, filename, and size. The receiver finishes any write already in progress and discards queued writes that never began. Its new `ready.offset` is the length of the contiguous prefix it retained.
4. The sender starts at that offset and hashes only bytes beyond its previous hash position. The frame size may change. If the receiver already finished, it replays `verified` and `complete` without requesting more bytes.

The browser watches for 90 seconds without progress during an active transfer or verification. It pauses this check while reconnecting. The CLI allows 30 seconds for WebRTC setup and 90 seconds for a transfer response, including initial acceptance by a browser.

## Trust and privacy

WebRTC carries SCTP over DTLS, including when TURN relays the traffic. RFC 8831, section 5 describes this transport. The signaling server handles device labels, room credentials, and network negotiation details. File metadata and content travel over the data channel.

A matching digest checks the received bytes against the sender’s input. Device labels and save receipts are claims made by the other endpoint. Verify the pairing request with the intended recipient before approving it. The protocol relies on both endpoints, the served web application, and the signaling service. Keep invitation codes, tokens, SDP, and ICE candidates out of logs.

The reference implementations are in `src/rooms.rs`, `web/src/session/`, `web/src/transfer/`, `cli/src/session.rs`, and `cli/src/transfer.rs`.
