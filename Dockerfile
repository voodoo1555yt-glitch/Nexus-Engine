# syntax=docker/dockerfile:1
# --- Studio (React) ---
FROM node:22-alpine AS studio
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/sdk packages/sdk
COPY packages/cli/package.json packages/cli/package.json
COPY apps/studio apps/studio
RUN npm ci --no-audit --no-fund && npm run build -w @nexus-engine/sdk && npm run build -w @nexus-engine/studio

# --- NEXUS Core (Rust) ---
FROM rust:1-slim-bookworm AS core
WORKDIR /app
COPY Cargo.toml Cargo.lock ./
COPY crates crates
COPY docs docs
RUN cargo build --release -p nexus-server

# --- Runtime ---
FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl && rm -rf /var/lib/apt/lists/* \
    && useradd --system --uid 10001 nexus
COPY --from=core /app/target/release/nexus-server /usr/local/bin/nexus-server
COPY --from=studio /app/apps/studio/dist /srv/studio
ENV NEXUS_BIND=0.0.0.0:8080 NEXUS_STUDIO_DIR=/srv/studio RUST_LOG=info
USER nexus
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --retries=3 CMD curl -fsS http://127.0.0.1:8080/health || exit 1
CMD ["nexus-server"]
