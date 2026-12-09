# NEXUS

**An open-source developer infrastructure platform for modern applications and multiplayer games.**

NEXUS gives you one self-hostable stack for the parts every backend needs before the interesting work starts: a database-backed API, user accounts and permissions, a typed client SDK, a CLI, and a dashboard for checking what's running.

> **Status: v0.2.0.** The pieces listed under [What works today](#what-works-today) are real, tested, and wired together. NEXUS is **not production-ready yet**. See [Roadmap](#roadmap) and [SECURITY.md](SECURITY.md).

---

## The problem

Teams building online apps and games keep rebuilding the same infrastructure: auth with safe password storage and revocable sessions, per-user resource isolation, CRUD APIs with consistent errors, health checks that tell the truth, an admin view, and client libraries that match the server. That code tends to be scattered across services and SaaS products that don't share a model of the system.

NEXUS puts these pieces in a single repository, built around one PostgreSQL database and one REST contract, so the server, SDK, CLI and dashboard always agree.

## What works today

| Component | Tech | What it does (v0.1) |
|---|---|---|
| **NEXUS Core** (`crates/nexus-server`) | Rust · axum · sqlx | REST API, env-based config, embedded migrations, structured JSON errors, security headers, body-size limit, CORS allow-list, graceful shutdown |
| **NEXUS Database** | PostgreSQL 16 | Schema migrations run at startup; live DB status endpoint (version, size, pool, row counts, migrations) |
| **NEXUS Auth** | Argon2id · opaque tokens | Register/login/logout/logout-all, change password; tokens are 256-bit random, stored only as SHA-256 hashes, expire, and can be revoked |
| **NEXUS Protect** | — | Roles (`admin`/`member`) with admin user management, owner-only project access (404 for other users' resources), per-IP auth rate limiting (proxy-aware with `NEXUS_TRUST_PROXY`), strict CSP, request IDs, audit log |
| **NEXUS API** | — | Project CRUD with validation, search and pagination; project-scoped API keys (`nxk_…`, hashed, shown once, revocable); activity feed; OpenAPI 3.1 document at `/api/v1/openapi.json` |
| **NEXUS Live** | WebSockets | Authenticated per-project channels with presence; client publish; server events on project changes; backends publish with an API key ([docs/live.md](docs/live.md)) |
| **NEXUS Bench** | SDK · CLI · Studio | Load generator with throughput and p50/p90/p95/p99 latency: `nexus bench`, and a Bench page in Studio |
| **NEXUS SDK** (`packages/sdk`) | TypeScript, zero deps | Typed client, `NexusError` with code/status/field details, timeouts, token-change hook |
| **NEXUS CLI** (`packages/cli`) | TypeScript (Node ≥ 20) | `init`, `dev`, `doctor`, `status`, `register`, `login`, `logout`, `projects …`, `keys …`, `users …`, `live …`, `bench`, `test` |
| **NEXUS Studio** (`apps/studio`) | React · Vite | Dark-themed dashboard: Overview, API Status, Projects, Live (real WebSocket console), API Keys, Database, Authentication (with admin user management), Activity, Bench, Settings. Every number comes from the live API. |
| **Observability** | Prometheus | `/metrics` (request counts by status class, latency histogram, Live connections, DB pool); `X-Request-Id` on every response |

Not built yet: **NEXUS Cloud** (hosted NEXUS) and a multi-instance Live backplane. Both are on the [roadmap](#roadmap); there is no stub code pretending otherwise.

## Architecture

```
 ┌──────────────┐  ┌──────────────┐  ┌──────────────┐
 │ NEXUS Studio │  │  NEXUS CLI   │  │  your app /  │
 │ React (SPA)  │  │  nexus …     │  │  game server │
 └──────┬───────┘  └──────┬───────┘  └──────┬───────┘
        └───────── @nexus-engine/sdk (TypeScript) ──┘
                          │  REST/JSON + Bearer token · WebSocket (Live)
                 ┌────────▼─────────┐
                 │   NEXUS Core     │  Rust · axum · tokio
                 │  auth · protect  │
                 │  projects · keys │
                 │  live hub · sys  │
                 └────────┬─────────┘
                          │ sqlx (pooled)
                 ┌────────▼─────────┐
                 │   PostgreSQL     │  users · sessions · projects · api keys · activity
                 └──────────────────┘
```

More detail: [docs/architecture.md](docs/architecture.md) · API reference: [docs/api.md](docs/api.md) · OpenAPI: [docs/openapi.json](docs/openapi.json) · Live protocol: [docs/live.md](docs/live.md)

## Installation

**Prerequisites:** Rust (stable, via [rustup](https://rustup.rs)), Node.js ≥ 20, PostgreSQL ≥ 13 (uses the built-in `gen_random_uuid()`).

```bash
git clone https://github.com/voodoo1555yt-glitch/Nexus-Engine.git
cd Nexus-Engine
npm install                      # SDK, CLI, Studio dependencies
npm run build                    # builds SDK, CLI and Studio
cargo build -p nexus-server      # builds NEXUS Core
(cd packages/cli && npm link)    # optional: puts `nexus` on your PATH
```

### Database

```bash
node packages/cli/dist/bin.js init       # writes nexus.config.json and a private .env with a random DB password
# then create the role and databases using the password from .env:
sudo -u postgres psql -c "CREATE ROLE nexus LOGIN CREATEDB PASSWORD '<password from .env>';"
sudo -u postgres createdb -O nexus nexus_dev
sudo -u postgres createdb -O nexus nexus_test
```

### Docker

```bash
export NEXUS_DB_PASSWORD="$(openssl rand -base64 24)"
docker compose up --build          # Studio + API at http://localhost:8080
```

## Quick start

```bash
nexus dev            # runs NEXUS Core with .env loaded (migrations run automatically)
nexus doctor         # checks toolchain, config, API and database
```

Open Studio:

* **Served by Core:** build Studio (`npm run build -w @nexus-engine/studio`), set `NEXUS_STUDIO_DIR=apps/studio/dist`, and open http://127.0.0.1:8080
* **Dev server with hot reload:** `npm run dev -w @nexus-engine/studio`, then open http://localhost:5173. It proxies `/api` and `/health` to Core.

Create an account. The **first account on a server becomes its admin**.

```bash
nexus register --email you@example.com      # prompts for a password (hidden)
nexus projects create "Arena Shooter" --description "5v5 realtime"
nexus projects
nexus status

nexus keys <project-id> create "game server"       # prints an nxk_… key once
nexus live <project-id>                             # tail realtime events
nexus bench --requests 5000 --concurrency 64        # NEXUS Bench
```

## Examples

### TypeScript SDK

```ts
import { NexusClient, NexusError } from "@nexus-engine/sdk";

const nexus = new NexusClient({ baseUrl: "http://127.0.0.1:8080" });
await nexus.auth.login({ email: "you@example.com", password: process.env.NEXUS_PASSWORD! });

const project = await nexus.projects.create({ name: "Arena Shooter" });
const { data, total } = await nexus.projects.list({ q: "arena", limit: 10 });

try {
  await nexus.projects.create({ name: "" });
} catch (e) {
  if (e instanceof NexusError && e.isValidation) console.log(e.details); // { name: "must be 1-100 characters" }
}
```

### Realtime (NEXUS Live)

```ts
const live = await nexus.live.connect();
await live.subscribe(project.id);
live.onEvent((e) => console.log(e.event, e.data), project.id);
live.publish(project.id, "chat:message", { text: "gg" });
```

A game server can broadcast with a project API key, without a user account:

```ts
const server = new NexusClient({ baseUrl, token: process.env.NEXUS_API_KEY }); // nxk_…
await server.keys.publish("match.started", { map: "arena-01" });
```

Runnable examples, all verified against a live server:

* [`examples/sdk-quickstart.mjs`](examples/sdk-quickstart.mjs): SDK end to end
* [`examples/game-server.mjs`](examples/game-server.mjs): a game server streaming match events over NEXUS Live with an API key
* [`examples/curl.sh`](examples/curl.sh): the raw REST API with curl + jq

### Error format

Every error has the same shape:

```json
{ "error": { "code": "validation_error", "message": "validation failed",
             "details": { "slug": "must be 2-63 lowercase letters, digits or single hyphens" } } }
```

## Configuration

All configuration comes from environment variables. See [`.env.example`](.env.example).

| Variable | Default | Purpose |
|---|---|---|
| `DATABASE_URL` | *(required)* | PostgreSQL connection string |
| `NEXUS_BIND` | `127.0.0.1:8080` | Listen address |
| `NEXUS_TOKEN_TTL_HOURS` | `24` | Session lifetime (1–2160) |
| `NEXUS_ALLOW_REGISTRATION` | `true` | Allow self sign-up |
| `NEXUS_AUTH_RATE_LIMIT` | `20` | Auth requests per minute per IP |
| `NEXUS_CORS_ORIGINS` | *(none)* | Comma-separated browser origins |
| `NEXUS_STUDIO_DIR` | *(unset)* | Serve a built Studio at `/` |
| `NEXUS_DB_MAX_CONNECTIONS` | `10` | Pool size |
| `NEXUS_TRUST_PROXY` | `false` | Use the right-most `X-Forwarded-For` entry as the client IP |
| `NEXUS_METRICS` | `true` | Serve Prometheus metrics at `/metrics` |

## Testing

```bash
export TEST_DATABASE_URL=postgres://nexus:<password>@localhost/nexus_test   # role needs CREATEDB
cargo test                 # 10 unit + 18 integration tests (each gets its own throwaway database; Live tests use real sockets)
npm test                   # SDK (13) + CLI (9) tests
nexus dev & node tests/e2e.mjs        # 9-step end-to-end run against a live server (REST, Live, API keys, CLI)
node tests/studio.e2e.mjs             # 7-step Chromium test of Studio (needs `playwright`; server with NEXUS_STUDIO_DIR)
nexus test --e2e           # all of the above
```

CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs rustfmt, clippy (`-D warnings`), all Rust tests against a Postgres service, SDK/CLI tests, the Studio build, the end-to-end and browser tests against a live server, a bench smoke test, and a Docker image build.

## Roadmap

Done in v0.2: project API keys, NEXUS Live, NEXUS Bench, admin user management, OpenAPI, Prometheus metrics, request IDs, CSP, trusted-proxy support.

* **Next:** refresh tokens, email verification and password reset (these need an email provider), and an OpenAPI spec generated from code
* **NEXUS Live:** multi-instance backplane (PostgreSQL `LISTEN/NOTIFY` or Redis), per-channel history
* **NEXUS Database:** per-project schemas, a migration runner exposed via CLI, backups
* **NEXUS Protect:** org/team membership, fine-grained project roles and key scopes, a shared rate-limit store, audit log export
* **NEXUS Bench:** saved runs and regression comparison in Studio
* **NEXUS Cloud:** hosted, managed NEXUS (long-term)

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Security issues: [SECURITY.md](SECURITY.md). Changes: [CHANGELOG.md](CHANGELOG.md).

## Maintainer

Created and maintained by [voodoo1555yt-glitch](https://github.com/voodoo1555yt-glitch). See [CONTRIBUTORS.md](CONTRIBUTORS.md).

## License

[MIT](LICENSE)
