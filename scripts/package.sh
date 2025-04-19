#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
mkdir -p "$stage/web" "$stage/bin"
cp -R web/dist "$stage/web/"
cp target/release/pockettransfer-server "$stage/pockettransfer-server"
cp cli/target/release/pockettransfer "$stage/bin/pockettransfer"
cp README.md "$stage/"
mkdir -p "$stage/cli" "$stage/docs"
cp cli/README.md "$stage/cli/"
cp docs/protocol.md docs/deploy.md docs/design.md "$stage/docs/"
cp -R docs/assets docs/lab "$stage/docs/"
tar czf target/pockettransfer.tar.gz -C "$stage" .
cd target
sha256sum pockettransfer.tar.gz > pockettransfer.tar.gz.sha256
