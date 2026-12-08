# NEXUS Architecture

## Overview

NEXUS v0.1 is a monorepo with one Rust service and three TypeScript packages that all speak a single REST contract.

```
Nexus-Engine/
├── crates/nexus-server/     NEXUS Core (Rust): Auth, Protect, API, Database
│   ├── migrations/          SQL migrations, embedded into the binary at compile time
│   ├── src/
│   │   ├── main.rs          process entry: config → DB pool → migrations → HTTP server
│   │   ├── lib.rs           router assembly + middleware (CORS, headers, limits, tracing)
│   │   ├── config.rs        environment-variable configuration with validation
│   │   ├── error.rs         ApiError → structured JSON responses
│   │   ├── auth.rs          Argon2id, token generation/hashing, AuthUser extractor, rate limiter
│   │   ├── validate.rs      input validation + JSON extractor with structured rejections
│   │   ├── activity.rs      audit log writer
│   │   └── routes/          auth, projects, system (health, database, info, activity)
│   └── tests/api.rs         integration tests against a real PostgreSQL
├── packages/sdk/            @nexus-engine/sdk: typed, zero-dependency client
├── packages/cli/            @nexus-engine/cli: the `nexus` command, built on the SDK
├── apps/studio/             NEXUS Studio: React + Vite dashboard, built on the SDK
├── tests/e2e.mjs            black-box test of a running server via SDK + CLI
└── examples/                runnable SDK and curl examples
```

## Request lifecycle

1. **Middleware** (outermost first): tracing → security headers (`X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`) → CORS allow-list → 64 KiB body limit.
2. **Routing:** `/health` and `/api/v1/*`. Unknown API routes return a structured 404. If `NEXUS_STUDIO_DIR` is set, all other paths serve the SPA, falling back to `index.html`.
3. **Extractors:** `AuthUser` resolves `Authorization: Bearer nxs_…` by hashing the token, looking up an unexpired session, and touching `last_used_at` in a single `UPDATE … RETURNING`. `ApiJson<T>` turns malformed bodies into `400 bad_request`.
4. **Handlers** validate input (`Validator` collects every field error into one `422 validation_error`), run parameterised SQL through sqlx, and write an activity entry.
5. **Errors:** every failure is an `ApiError`, rendered as `{"error":{"code","message","details?"}}`. Internal errors are logged server-side and returned as a generic `internal_error`. Pool or IO failures become `503 database_unavailable`.

## Data model

| Table | Purpose |
|---|---|
| `users` | email (unique, case-insensitive), display name, Argon2id PHC hash, role `admin`/`member` |
| `sessions` | `token_hash` (SHA-256 of the bearer token), expiry, last use; cascades on user delete |
| `projects` | owned by a user; `(owner_id, slug)` unique |
| `activity` | append-only audit log (`action`, `target`, JSONB `metadata`) |

Migrations live in `crates/nexus-server/migrations` and are applied automatically at startup (`sqlx::migrate!`). Applied versions are visible in Studio → Database.

## Auth and permissions (NEXUS Auth + Protect)

* **Passwords:** Argon2id (argon2 crate defaults: m=19 MiB, t=2, p=1) with a per-user random salt, computed on a blocking thread so the async runtime is never stalled. Policy: 10–128 chars, letters plus a digit or symbol.
* **Tokens:** `nxs_` + 64 hex chars (256 bits from the OS CSPRNG). Only the SHA-256 hash is stored. Tokens expire after `NEXUS_TOKEN_TTL_HOURS`. Logout deletes the session row, `logout-all` deletes every session for the user, and a password change deletes all sessions except the current one.
* **Bootstrap admin:** the first registered user becomes `admin`. A table lock in the registration transaction makes sure only one bootstrap admin is ever created.
* **Authorization:** members can only reach their own projects. Other users' projects return 404, not 403, so IDs can't be probed. Admins can access every project, `/users`, and the global activity feed.
* **Abuse controls:** fixed-window rate limit per client IP on register/login/password change. Unknown-email logins still run an Argon2 verification against a dummy hash, to equalise timing. Failed logins are recorded in `activity`.

## Why these choices

* **Opaque tokens instead of JWT:** they can be revoked immediately, there's no signing key to manage or rotate, and a database leak doesn't expose usable tokens. The cost is one indexed lookup per request, which is fine at this scale.
* **sqlx runtime queries:** compile-time checked queries would need a live database during every build. Runtime queries plus integration tests against real PostgreSQL keep the build hermetic and still verify the SQL.
* **CLI in TypeScript, not Rust:** the CLI is a thin client over the API. Building it on the SDK means the SDK gets exercised by a real consumer, and that avoids a second HTTP client implementation. Server-side logic stays in Rust.
* **Single binary serves Studio:** one container, one origin, no CORS needed in production.

## Known limitations (v0.1)

* The rate limiter is in-memory, so it is per-instance. It also keys on the socket IP, so behind a reverse proxy every client shares one bucket until trusted-proxy support lands.
* `/api/v1/system/database` exposes server-wide row counts to any authenticated user.
* Studio stores its token in `localStorage`, so an XSS bug would expose it. Studio uses no `dangerouslySetInnerHTML` and React escapes output, but a CSP header has not been added yet.
* No email verification, password reset, or API keys yet.
