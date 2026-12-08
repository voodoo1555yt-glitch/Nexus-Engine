# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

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
