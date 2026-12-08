# Security Policy

## Supported versions

NEXUS is pre-1.0. Only the latest `main` gets security fixes.

## Reporting a vulnerability

Please **do not open a public issue.** Use GitHub's private vulnerability reporting (*Security → Report a vulnerability*) on this repository. Include reproduction steps and the impact you expect. We aim to acknowledge reports within 72 hours.

## Security design (v0.1)

* Argon2id password hashing with per-user salts. Plaintext passwords are never stored or logged.
* 256-bit random opaque bearer tokens. Only their SHA-256 hashes are stored. Tokens expire and can be revoked (logout, logout-all, password change).
* Role-based access (`admin`/`member`). Other users' resources return 404.
* Parameterised SQL everywhere (sqlx bind parameters). `LIKE` wildcards in search input are escaped.
* Input validation on every write endpoint. Request bodies are limited to 64 KiB.
* Per-IP rate limiting on authentication endpoints, and failed logins are audit-logged.
* Security headers: strict `Content-Security-Policy` (`default-src 'self'`, no inline scripts or styles, `frame-ancestors 'none'`), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`.
* Project API keys are 256-bit random values, hashed at rest, shown once, scoped to one project, and revocable.
* NEXUS Live tokens are sent in the first WebSocket frame, never in URLs. Sessions are re-validated every 30 seconds. Connections are rate-limited and frame sizes are capped.
* Admins can't demote or delete themselves, which prevents lock-out.
* Every response carries an `X-Request-Id` for tracing.
* CORS is deny-by-default, with an explicit allow-list (`NEXUS_CORS_ORIGINS`).
* No credentials are hard-coded. `nexus init` generates a random local database password into a `0600` `.env`, and the CLI stores tokens in a `0600` file.
* Internal errors are logged server-side and returned to clients as a generic message.

## Known gaps — do not deploy to the public internet without addressing

* No TLS termination in the server. Run it behind a reverse proxy (Caddy, nginx, a cloud load balancer) that terminates HTTPS.
* The rate limiter is in-memory and per-instance. Behind a reverse proxy, set `NEXUS_TRUST_PROXY=true`, and only when the proxy overwrites or appends `X-Forwarded-For`. Otherwise clients can spoof their IP.
* Studio keeps its token in `localStorage` (mitigated by the CSP).
* There is no email verification, password reset, account lockout or MFA.
* `/metrics` is public when enabled. Restrict it at your proxy, or set `NEXUS_METRICS=false`.
* No independent security audit has been performed.
