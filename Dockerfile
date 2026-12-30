FROM docker.io/library/node:24-bookworm-slim AS client
WORKDIR /src/web
RUN npm install -g pnpm@11.25.0
COPY web/package.json web/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY web/ .
ARG VITE_RELAY_ONLY=false
RUN pnpm build

FROM docker.io/library/rust:1.101-slim-bookworm AS server
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY src/ src/
RUN cargo build --release --locked

FROM docker.io/library/debian:bookworm-slim
WORKDIR /app
COPY --from=server /src/target/release/pockettransfer-server /app/pockettransfer-server
COPY --from=client /src/web/dist /app/web/dist
ENV BIND=0.0.0.0:5000
EXPOSE 5000
USER 65532:65532
ENTRYPOINT ["/app/pockettransfer-server"]
