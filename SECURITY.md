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
* Security headers: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`.
* CORS is deny-by-default, with an explicit allow-list (`NEXUS_CORS_ORIGINS`).
* No credentials are hard-coded. `nexus init` generates a random local database password into a `0600` `.env`, and the CLI stores tokens in a `0600` file.
* Internal errors are logged server-side and returned to clients as a generic message.

## Known gaps — do not deploy to the public internet without addressing

* No TLS termination in the server. Run it behind a reverse proxy (Caddy, nginx, a cloud load balancer) that terminates HTTPS.
* The rate limiter is in-memory and per-instance, and it keys on the socket IP. Behind a proxy, every client shares one bucket.
* There is no Content-Security-Policy yet, and Studio keeps its token in `localStorage`.
* There is no email verification, password reset, account lockout or MFA.
* Any authenticated user can read the server-wide row counts from `/api/v1/system/database`.
* No independent security audit has been performed.
