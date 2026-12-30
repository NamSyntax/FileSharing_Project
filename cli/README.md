# PocketTransfer CLI

Send a file between a terminal and a browser, or between two terminals. The CLI and web app share the same signaling server and the `pockettransfer-v1` WebRTC data channel.

## Try it locally

Start the [PocketTransfer server](../README.md#quick-start) at `http://127.0.0.1:5000`. With Rust installed, open a second terminal at the repository root. Build the client and send the project README.

```sh
cargo build --locked --manifest-path cli/Cargo.toml
./cli/target/debug/pockettransfer send README.md
```

Give the eight-digit code to the recipient. The sender sees an approval prompt when a device joins. Check with the recipient before typing `y` or `yes`. Anyone can choose a device name. Press Enter to decline.

The recipient can enter the code in the web app. To receive the file in a terminal, open a POSIX shell at the repository root. Paste the sender’s code when prompted, then approve the request in the sending terminal.

```sh
printf 'Invitation code > ' && read -r code &&
  ./cli/target/debug/pockettransfer receive "$code" ./received.md --max-bytes 52428800
```

The receiver prints the destination and SHA-256 digest. Run `cmp README.md received.md` to compare the two files. If they match, `cmp` exits silently.

**Running `receive` accepts the file.** The CLI starts writing after the sender approves. Choose an existing directory and a new filename. The optional `--max-bytes` flag limits the example above to 50 MiB. Without the flag, the only size limit is the web protocol’s maximum safe integer. Check available disk space before accepting a large file.

## Connect two devices

Point both devices at the same server. Replace the example domain with your deployment’s address. Run the first command on the sender, then replace `01234567` with the printed code and run the second on the receiver.

```sh
./cli/target/debug/pockettransfer --server https://share.example.org send README.md
./cli/target/debug/pockettransfer --server https://share.example.org receive 01234567 ./received.md
```

`--server` takes an HTTP or HTTPS origin. The CLI connects to `/ws` over WS or WSS with the matching Origin header. Use HTTPS with a trusted certificate for internet deployments. Configure STUN and TURN on the server to support peers on different networks.

## Transfer behavior

- Invitation codes expire after five minutes. Each session carries one file and both devices must stay online. The CLI cannot resume an interrupted transfer. Start again with a new code.
- The CLI sends 16 KiB frames with up to 1 MiB awaiting acknowledgement. The receiver acknowledges every 128 KiB and at the end of the file. WebRTC setup times out after 30 seconds. The CLI allows 90 seconds for a transfer response, including the initial acceptance in a browser.
- Both endpoints compute SHA-256 incrementally. The receiving CLI writes to a temporary file named `.pockettransfer-*` in the destination directory. After verification it syncs the file to disk and calls `persist_noclobber` to prevent overwrites. The sender’s filename is for display only. Errors and Ctrl+C trigger cleanup. A power loss or forced termination can leave a temporary file behind.
- The sender reports success after both `verified` and `complete` arrive. A browser returns `saved: false` when a verified file is ready to download but saving remains unconfirmed. If the final receipt is lost, check the destination before sending again.

## Tests

Run the Rust checks from the repository root.

```sh
cargo test --locked --manifest-path cli/Cargo.toml
cargo clippy --locked --manifest-path cli/Cargo.toml --all-targets -- -D warnings
```

The browser test starts a local server on an available port. It sends 2 MiB plus 17 bytes under a UTF-8 filename in each direction and compares every byte. The test expects Cargo’s default `target` directories for the server and CLI.

```sh
pnpm --dir web install --frozen-lockfile
pnpm --dir web build
pnpm --dir web exec playwright install chromium firefox
cargo build --locked
cargo build --locked --manifest-path cli/Cargo.toml
node cli/interop.cjs
TEST_BROWSER=firefox node cli/interop.cjs
```
