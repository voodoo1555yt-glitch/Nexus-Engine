# NEXUS Core REST API (v1)

Base URL: `http://127.0.0.1:8080` by default. All bodies are JSON. Authenticated endpoints need `Authorization: Bearer <token>`.

## Errors

```json
{ "error": { "code": "validation_error", "message": "validation failed", "details": { "field": "reason" } } }
```

| HTTP | code | When |
|---|---|---|
| 400 | `bad_request` | malformed JSON / wrong content type |
| 401 | `unauthorized` | missing, invalid, expired or revoked token |
| 401 | `invalid_credentials` | wrong email or password (same response for both) |
| 403 | `forbidden` | role not allowed, or registration disabled |
| 404 | `not_found` | unknown route, or a resource you can't access |
| 409 | `conflict` | duplicate email or project slug |
| 413 | — | body larger than 64 KiB |
| 422 | `validation_error` | field errors in `details` |
| 429 | `rate_limited` | too many auth requests from this IP |
| 503 | `database_unavailable` | database pool unreachable |
| 500 | `internal_error` | unexpected; details are logged server-side only |

## Health

`GET /health` (also `GET /api/v1/status`), public.

```json
{ "status": "ok", "service": "nexus-core", "version": "0.1.0", "uptime_seconds": 42,
  "time": "2026-12-08T08:28:19Z", "database": { "status": "up", "latency_ms": 1.51 } }
```
Returns **503** with `"status": "degraded"` and `"database": {"status": "down"}` when the database can't be reached.

## Auth

| Method | Path | Auth | Body | Response |
|---|---|---|---|---|
| POST | `/api/v1/auth/register` | — | `{email, password, display_name?}` | 201 `{token, token_type, expires_at, user}` |
| POST | `/api/v1/auth/login` | — | `{email, password}` | 200 same as above |
| POST | `/api/v1/auth/logout` | bearer | — | 204 (revokes this token) |
| POST | `/api/v1/auth/logout-all` | bearer | — | 200 `{revoked_sessions}` |
| GET | `/api/v1/auth/me` | bearer | — | 200 `User` |
| POST | `/api/v1/auth/password` | bearer | `{current_password, new_password}` | 204 (revokes other sessions) |
| GET | `/api/v1/users` | admin | — | 200 `{data: User[]}` |

`User = {id, email, display_name, role: "admin"|"member", created_at}`

## Projects

| Method | Path | Body / query | Response |
|---|---|---|---|
| GET | `/api/v1/projects` | `?limit=1..100&offset=0&q=search` | `{data: Project[], total, limit, offset}` |
| POST | `/api/v1/projects` | `{name (1-100), slug? (2-63, [a-z0-9-]), description? (≤1000)}` | 201 `Project` |
| GET | `/api/v1/projects/{id}` | — | `Project` |
| PATCH | `/api/v1/projects/{id}` | `{name?, description?}` | `Project` |
| DELETE | `/api/v1/projects/{id}` | — | 204 |

`Project = {id, owner_id, name, slug, description, created_at, updated_at}`. If `slug` is omitted it is derived from `name`. Members see their own projects; admins see all.

## System

| Method | Path | Auth | Returns |
|---|---|---|---|
| GET | `/api/v1/system/database` | bearer | PostgreSQL version, latency, size, pool stats, row counts, applied migrations |
| GET | `/api/v1/system/info` | bearer | non-secret server config (bind address for admins only) |
| GET | `/api/v1/activity?limit=1..200` | bearer | `{data: Activity[]}` (own entries, or all for admins) |
