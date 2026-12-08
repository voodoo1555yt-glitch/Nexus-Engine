# NEXUS Core REST API (v1)

The machine-readable spec is [`openapi.json`](openapi.json), also served at `GET /api/v1/openapi.json`. Realtime: [live.md](live.md).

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
| PATCH | `/api/v1/users/{id}` | admin | `{role: "admin"\|"member"}` | 200 `User` (not your own role) |
| DELETE | `/api/v1/users/{id}` | admin | — | 204 (not yourself; cascades projects, keys, sessions) |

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
| GET | `/api/v1/system/database` | bearer | PostgreSQL version, latency, size, pool stats, applied migrations, row counts (`tables.scope`: `server` for admins, `user`, meaning your own data, for members) |
| GET | `/api/v1/system/info` | bearer | non-secret server config (bind address for admins only) |
| GET | `/api/v1/activity?limit=1..200` | bearer | `{data: Activity[]}` (own entries, or all for admins) |

## Project API keys

Keys (`nxk_` + 64 hex chars) belong to one project. Only their SHA-256 hash is stored, and the plaintext is returned once, at creation. A project can have at most 25 active keys.

| Method | Path | Auth | Body | Response |
|---|---|---|---|---|
| GET | `/api/v1/projects/{id}/keys` | bearer (owner/admin) | — | `{data: ApiKey[]}` |
| POST | `/api/v1/projects/{id}/keys` | bearer (owner/admin) | `{name (1-80)}` | 201 `{key, api_key: ApiKey}` |
| DELETE | `/api/v1/projects/{id}/keys/{key_id}` | bearer (owner/admin) | — | 204 |
| GET | `/api/v1/key/project` | **API key** | — | `Project` |
| POST | `/api/v1/key/events` | **API key** | `{event, data?}` (≤ 8 KiB) | 202 `{delivered_to}` |

`ApiKey = {id, project_id, name, key_prefix, created_at, last_used_at, revoked_at}`. API keys don't work on user endpoints, and user tokens don't work on `/key/*` endpoints.

## Live and observability

| Method | Path | Auth | Returns |
|---|---|---|---|
| GET (WS) | `/api/v1/live` | token in first frame | NEXUS Live, see [live.md](live.md) |
| GET | `/api/v1/live/stats` | bearer | `{connections, channels}` for this instance |
| GET | `/metrics` | public (disable with `NEXUS_METRICS=false`) | Prometheus text format |
| GET | `/api/v1/openapi.json` | public | OpenAPI 3.1 document |

Every response carries an `X-Request-Id` header. An incoming `X-Request-Id` is propagated, otherwise a UUID is generated.
