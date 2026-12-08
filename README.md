# NEXUS

**An open-source developer infrastructure platform for modern applications and multiplayer games.**

NEXUS gives you one self-hostable stack for the parts every backend needs before the interesting work starts: a database-backed API, user accounts and permissions, a typed client SDK, a CLI, and a dashboard for checking what's running.

> **Status: v0.1.0 MVP.** The pieces listed under [What works today](#what-works-today) are real, tested, and wired together. NEXUS is **not production-ready yet**. See [Roadmap](#roadmap) and [SECURITY.md](SECURITY.md).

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
| **NEXUS Protect** | — | Roles (`admin`/`member`), owner-only project access (404 for other users' resources), admin-only endpoints, per-IP auth rate limiting, audit log of logins and failures |
| **NEXUS API** | — | Project CRUD with validation, search and pagination; activity feed |
| **NEXUS SDK** (`packages/sdk`) | TypeScript, zero deps | Typed client, `NexusError` with code/status/field details, timeouts, token-change hook |
| **NEXUS CLI** (`packages/cli`) | TypeScript (Node ≥ 20) | `init`, `dev`, `doctor`, `status`, `register`, `login`, `logout`, `projects …`, `test` |
| **NEXUS Studio** (`apps/studio`) | React · Vite | Dark-themed dashboard: Overview, API Status (live latency probes), Projects (full CRUD), Database, Authentication, Activity, Settings. Every number comes from the live API. |

Not built yet: NEXUS Live (realtime), Bench, Cloud. These are on the [roadmap](#roadmap); there is no stub code pretending otherwise.

## Architecture

```
 ┌──────────────┐  ┌──────────────┐  ┌──────────────┐
 │ NEXUS Studio │  │  NEXUS CLI   │  │  your app /  │
 │ React (SPA)  │  │  nexus …     │  │  game server │
 └──────┬───────┘  └──────┬───────┘  └──────┬───────┘
        └───────── @nexus-engine/sdk (TypeScript) ──┘
                          │  REST/JSON + Bearer token
                 ┌────────▼─────────┐
                 │   NEXUS Core     │  Rust · axum · tokio
                 │  auth · protect  │
                 │  projects · sys  │
                 └────────┬─────────┘
                          │ sqlx (pooled)
                 ┌────────▼─────────┐
                 │   PostgreSQL     │  users · sessions · projects · activity
                 └──────────────────┘
```

More detail: [docs/architecture.md](docs/architecture.md) · API reference: [docs/api.md](docs/api.md)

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

Runnable examples, both verified against a live server:

* [`examples/sdk-quickstart.mjs`](examples/sdk-quickstart.mjs): SDK end to end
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

## Testing

```bash
export TEST_DATABASE_URL=postgres://nexus:<password>@localhost/nexus_test   # role needs CREATEDB
cargo test                 # 7 unit + 10 integration tests (each test gets its own throwaway database)
npm test                   # SDK (8) + CLI (6) tests
nexus dev & node tests/e2e.mjs   # 7-step end-to-end run against a live server (SDK + CLI)
nexus test --e2e           # all of the above
```

CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs rustfmt, clippy (`-D warnings`), all Rust tests against a Postgres service, SDK/CLI tests, the Studio build, and the live end-to-end test.

## Roadmap

* **v0.2:** API keys per project, refresh tokens, email verification, password reset, OpenAPI spec generation, request IDs, Prometheus metrics
* **NEXUS Live:** WebSocket channels with presence, scoped to projects (for lobbies, chat, game state fan-out)
* **NEXUS Database:** per-project schemas, a migration runner exposed via CLI, backups
* **NEXUS Protect:** org/team membership, fine-grained project roles, a shared rate-limit store (Redis) for multi-instance deployments, audit log export
* **NEXUS Bench:** load-testing CLI (`nexus bench`) with reports in Studio
* **NEXUS Cloud:** hosted, managed NEXUS (long-term)

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Security issues: [SECURITY.md](SECURITY.md). Changes: [CHANGELOG.md](CHANGELOG.md).

## License

[MIT](LICENSE)
