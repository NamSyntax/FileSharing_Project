#!/usr/bin/env bash
# Linux localhost smoke test only. Build with cargo build --locked and pnpm
# --dir web build, install Playwright Chromium and pre-pull the image below.
# Both browser tabs need to reach their own TURN allocations. Never enable
# --allow-loopback-peers on a deployed relay, or copy these flags to production.
set -euo pipefail
cd "$(dirname "$0")/.."

image=docker.io/coturn/coturn:4.7.0-alpine
runtime=${CONTAINER_RUNTIME:-podman}
if ! command -v "$runtime" >/dev/null; then runtime=docker; fi
"$runtime" image inspect "$image" >/dev/null || {
  echo "Install Podman or Docker, then run: $runtime pull $image" >&2
  exit 1
}
if [[ ! -x target/debug/pockettransfer-server || ! -f web/dist/index.html || ! -x web/node_modules/.bin/playwright ]]; then
  echo 'Build the Rust server and web client before running this test.' >&2
  exit 1
fi

work=$(mktemp -d)
container=''
server=''
cleanup() {
  if [[ -n "$server" ]]; then
    kill "$server" 2>/dev/null || true
    wait "$server" 2>/dev/null || true
  fi
  if [[ -n "$container" ]]; then "$runtime" rm -fv "$container" >/dev/null || true; fi
  if [[ -f "$work/.last-run.json" ]]; then rm -- "$work/.last-run.json"; fi
  rmdir "$work" 2>/dev/null || echo "Playwright diagnostics: $work" >&2
}
trap cleanup EXIT
trap 'exit 130' INT TERM

# Use loopback for both the listener and relay sockets. Deny any peer except
# 127.0.0.1. Override the image entrypoint to avoid external IP discovery.
secret=$(node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))")
container=$(TURN_SECRET="$secret" "$runtime" run --rm -d --pull=never --network=host \
  --read-only --tmpfs /tmp:rw,noexec,nosuid,nodev,size=4m,mode=1777 \
  --cap-drop=ALL --cap-add=NET_BIND_SERVICE --security-opt=no-new-privileges \
  -e TURN_SECRET --entrypoint /bin/sh "$image" -ec '
    umask 077
    echo "static-auth-secret=$TURN_SECRET" > /tmp/turnserver.conf
    unset TURN_SECRET
    exec turnserver -c /tmp/turnserver.conf "$@"
  ' -- --use-auth-secret --fingerprint --realm=localhost \
  --listening-ip=127.0.0.1 --relay-ip=127.0.0.1 --listening-port=34789 \
  --min-port=34800 --max-port=34831 --allow-loopback-peers --no-multicast-peers \
  --allowed-peer-ip=127.0.0.1 --denied-peer-ip=0.0.0.0-255.255.255.255 \
  --denied-peer-ip=::-ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff \
  --no-tls --no-dtls --no-tcp --no-tcp-relay --no-cli --relay-threads=1 \
  --pidfile=/tmp/turn.pid --userdb=/tmp/turn.db --log-file=stdout)

base=http://127.0.0.1:5319
BIND=127.0.0.1:5319 PUBLIC_ORIGIN="$base" WEB_ROOT=web/dist TRUSTED_PROXY='' \
  STUN_URLS='' TURN_URLS='turn:127.0.0.1:34789?transport=udp' TURN_SECRET="$secret" \
  target/debug/pockettransfer-server &
server=$!
unset secret
curl --noproxy '*' --retry 5 --retry-connrefused --retry-delay 1 -fsS "$base/healthz" >/dev/null
kill -0 "$server"
"$runtime" inspect "$container" >/dev/null

cd web
TURN_TEST=1 TEST_BASE_URL="$base" ./node_modules/.bin/playwright test e2e/turn.spec.ts \
  --reporter=line --output="$work"
