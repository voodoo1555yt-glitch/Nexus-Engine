# Contributing to NEXUS

Thanks for helping build NEXUS!

## Development setup

1. Install Rust stable, Node.js ≥ 20 and PostgreSQL ≥ 13.
2. `npm install && npm run build && cargo build`
3. `node packages/cli/dist/bin.js init`, then create the database role shown in `.env`.
4. `nexus dev` to run the API, and `npm run dev -w @nexus-engine/studio` for Studio with hot reload.

## Before opening a pull request

```bash
cargo fmt --all
cargo clippy --all-targets -- -D warnings
TEST_DATABASE_URL=postgres://… cargo test
npm test
npm run build -w @nexus-engine/studio
node tests/e2e.mjs        # with a server running
node tests/studio.e2e.mjs # with a server running NEXUS_STUDIO_DIR=apps/studio/dist, and playwright installed
```

CI runs all of these, so PRs must be green.

## Guidelines

* **No fake functionality.** If a feature isn't implemented, don't render a button for it, and don't report a status you didn't measure.
* Every new endpoint needs input validation, a structured error path, an integration test in `crates/nexus-server/tests/`, a typed SDK method, and entries in `docs/api.md` and `docs/openapi.json`. The OpenAPI coverage test fails if a route is missing from the spec.
* Never log or return secrets, password hashes or raw tokens.
* Keep the SDK dependency-free.
* Use clear commit messages, and add a line to `CHANGELOG.md` under *Unreleased*.

## Reporting bugs

Open an issue with steps to reproduce, expected vs. actual behaviour, and the output of `nexus doctor`. For security issues, follow [SECURITY.md](SECURITY.md) instead.
