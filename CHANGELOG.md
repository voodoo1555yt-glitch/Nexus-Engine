# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.2.0] - 2026-12-08

### Added
- **NEXUS Live**: authenticated WebSocket channels per project at `/api/v1/live`, with presence, client publish, `project.updated`/`project.deleted` server events, per-connection rate limits, and session re-validation. Added to the SDK (`nexus.live.connect()`), the CLI (`nexus live`) and a Studio Live page.
- **Project API keys** (`nxk_…`): create/list/revoke, `GET /api/v1/key/project`, `POST /api/v1/key/events`. Added to the SDK, CLI (`nexus keys`) and a Studio API Keys page.
- **NEXUS Bench**: `runBench` in the SDK, `nexus bench` (percentiles, `--max-error-rate`, `--json`) and a Studio Bench page.
- **Admin user management**: `PATCH/DELETE /api/v1/users/{id}`, in the SDK, CLI (`nexus users`) and Studio.
- Prometheus `/metrics`, `X-Request-Id` on every response, OpenAPI 3.1 document at `/api/v1/openapi.json`.
- Strict Content-Security-Policy; `NEXUS_TRUST_PROXY` for correct client IPs behind a reverse proxy.
- Tests: 8 new Rust integration tests (including real-socket Live tests), new SDK and CLI tests, a Chromium browser test for Studio, and an extended end-to-end test. CI also builds the Docker image and runs a bench smoke test.
- `examples/game-server.mjs`.

### Changed
- `/api/v1/system/database` returns server-wide row counts only to admins. Members get counts for their own data (`tables.scope`).
- `LiveConnection.closed` is true as soon as the socket starts closing.

## [0.1.0] - 2026-12-08

### Added
- **NEXUS Core** (Rust/axum): health endpoint with a real database probe, environment-based configuration, embedded PostgreSQL migrations, structured JSON errors, security headers, body-size limit, CORS allow-list, graceful shutdown, optional static serving of Studio.
- **NEXUS Auth**: registration, login, logout, logout-all, `me`, change password. Argon2id hashing, hashed opaque bearer tokens with expiry, bootstrap admin.
- **NEXUS Protect**: admin/member roles, owner-scoped project access, admin-only user listing, per-IP auth rate limiting, audit log.
- **NEXUS API**: project CRUD with validation, slug generation, search and pagination; activity feed; database status and server info endpoints.
- **NEXUS SDK**: zero-dependency TypeScript client with typed methods and `NexusError`.
- **NEXUS CLI**: `init`, `dev`, `doctor`, `status`, `register`, `login`, `logout`, `projects`, `test`.
- **NEXUS Studio**: React dark-themed dashboard (Overview, API Status, Projects, Database, Authentication, Activity, Settings).
- Tests: Rust unit and integration tests (real PostgreSQL), SDK and CLI tests, and an end-to-end test against a live server.
- Dockerfile, docker-compose, GitHub Actions CI, documentation and examples.
