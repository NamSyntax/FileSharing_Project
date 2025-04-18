#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
mkdir -p "$stage/web" "$stage/bin"
cp -R web/dist "$stage/web/"
cp target/release/toitay "$stage/toitay-server"
cp cli/target/release/toitay "$stage/bin/toitay"
cp README.md "$stage/"
mkdir -p "$stage/cli" "$stage/docs"
cp cli/README.md "$stage/cli/"
cp docs/protocol.md docs/deploy.md docs/dinh-huong-v2.md "$stage/docs/"
tar czf target/toitay.tar.gz -C "$stage" .
cd target
sha256sum toitay.tar.gz > toitay.tar.gz.sha256
