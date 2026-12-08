# NEXUS Live

NEXUS Live is NEXUS's real-time layer: authenticated WebSocket channels, one per project, with presence. Typical uses are lobbies, chat, match state fan-out, and pushing server events to game clients.

* **Endpoint:** `ws(s)://<host>/api/v1/live`
* **Frames:** JSON text frames, each with a `type` field. Max frame size 16 KiB.
* **Access:** you can subscribe to a project only if you could read it over REST (owner or admin).

## Connecting

The token is sent in the **first frame**, not the URL, so it never shows up in proxy or access logs.

```json
→ {"type":"auth","token":"nxs_…"}
← {"type":"ready","connection_id":"…","user":{"id":"…","email":"…","display_name":"…","role":"member"}}
```

If no valid `auth` frame arrives within 5 seconds, the server sends `{"type":"error","code":"unauthorized",…}` and closes the connection. Sessions are re-checked every 30 seconds, so a token that is revoked (logout, password change, user deleted) or expires is disconnected.

## Messages

| Client → server | Effect |
|---|---|
| `{"type":"subscribe","project_id":"…"}` | Join the channel. Reply: `subscribed` with the current `presence` list. Everyone in the channel gets `presence` `joined`. |
| `{"type":"unsubscribe","project_id":"…"}` | Leave the channel. Reply: `unsubscribed`. Others get `presence` `left`. |
| `{"type":"publish","project_id":"…","event":"chat:message","data":{…}}` | Broadcast to everyone subscribed, including you. You must be subscribed first. |
| `{"type":"ping"}` | Reply: `pong`. |

| Server → client | Meaning |
|---|---|
| `{"type":"event","project_id","event","data","from","at"}` | An event. `from.kind` is `user`, `system` or `api_key`. |
| `{"type":"presence","project_id","action":"joined"\|"left","member":{connection_id,user_id,display_name}}` | Presence change |
| `{"type":"error","code","message"}` | `bad_request`, `validation_error`, `not_found`, `rate_limited`, `lagged` or `unauthorized` |

Event names are 1–64 characters from `[a-z0-9._:-]`. Names starting with `project.` are reserved for server events.

### Server events

* `project.updated` (`data` = the project) after `PATCH /api/v1/projects/{id}`
* `project.deleted` (`data` = `{id, slug}`) after `DELETE /api/v1/projects/{id}`

### Publishing from a backend with an API key

```bash
curl -X POST http://127.0.0.1:8080/api/v1/key/events \
  -H "authorization: Bearer nxk_…" -H 'content-type: application/json' \
  -d '{"event":"match.started","data":{"map":"arena-01"}}'
# → 202 {"delivered_to": 3}
```

See [`examples/game-server.mjs`](../examples/game-server.mjs).

## Limits

* 20 messages per second per connection (burst of 40). Over the limit you get `rate_limited` errors.
* 50 subscriptions per connection.
* A subscriber that falls more than 256 messages behind gets a `lagged` error, and the missed messages are dropped.

## SDK

```ts
const live = await nexus.live.connect();            // uses the client's token
const presence = await live.subscribe(projectId);
live.onEvent((e) => console.log(e.event, e.data), projectId);
live.publish(projectId, "chat:message", { text: "gg" });
const rtt = await live.ping();
live.close();
```

## CLI

```bash
nexus live <project-id>                                   # tail events and presence
nexus live <project-id> --publish chat:message --data '{"text":"hi"}'
```

## Scaling note

The hub runs in-process. With more than one NEXUS Core instance, clients connected to different instances won't see each other's events. A shared backplane (PostgreSQL `LISTEN/NOTIFY` or Redis) is on the roadmap.
