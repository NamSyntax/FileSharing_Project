export PATH := $(HOME)/.cargo/bin:$(PATH)
CLI := --manifest-path cli/Cargo.toml
WEB := pnpm --dir web

.PHONY: run install web server cli check test browsers e2e turn large package

run: web
	cargo run --release --locked

install:
	$(WEB) install --frozen-lockfile

web: install
	$(WEB) build

server:
	cargo build --locked

cli:
	cargo build --locked $(CLI)

check: install
	cargo fmt --all -- --check
	cargo fmt $(CLI) --all -- --check
	cargo clippy --locked --all-targets -- -D warnings
	cargo clippy --locked $(CLI) --all-targets -- -D warnings
	$(WEB) check

test: install
	cargo test --locked
	cargo test --locked $(CLI)
	$(WEB) test

browsers: install
	$(WEB) exec playwright install chromium firefox --only-shell

e2e: web server cli
	$(WEB) exec playwright test e2e/transfer.spec.ts
	TEST_BROWSER=firefox $(WEB) exec playwright test e2e/transfer.spec.ts
	node cli/interop.cjs
	TEST_BROWSER=firefox node cli/interop.cjs

turn: web server
	./scripts/test-turn.sh

large: web server
	LARGE_FILE_TEST=1 TEST_BROWSER=firefox $(WEB) exec playwright test e2e/large.spec.ts

package: web
	cargo build --release --locked
	cargo build --release --locked $(CLI)
	./scripts/package.sh
