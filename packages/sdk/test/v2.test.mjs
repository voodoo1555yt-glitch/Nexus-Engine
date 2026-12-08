import { test } from "node:test";
import assert from "node:assert/strict";
import { NexusClient, NexusError, runBench, LiveConnection } from "../dist/index.js";

test("runBench counts statuses, failures and percentiles", async () => {
  let n = 0;
  const fetch = async () => {
    n++;
    if (n % 10 === 0) throw new TypeError("network");
    return new Response("{}", { status: n % 5 === 0 ? 500 : 200 });
  };
  const progress = [];
  const r = await runBench({ url: "http://x/health", requests: 50, concurrency: 7, fetch, onProgress: (d) => progress.push(d) });
  assert.equal(r.requests, 50);
  assert.equal(r.statuses["0"], 5);
  assert.equal(r.statuses["500"], 5);
  assert.equal(r.statuses["200"], 40);
  assert.equal(r.ok, 40);
  assert.equal(r.failed, 10);
  assert.equal(progress.at(-1), 50);
  assert.ok(r.latencyMs.p50 <= r.latencyMs.p99 && r.latencyMs.p99 <= r.latencyMs.max);
  assert.ok(r.requestsPerSecond > 0);
});

test("runBench validates options", async () => {
  await assert.rejects(runBench({ url: "http://x", requests: 0, concurrency: 1 }), RangeError);
  await assert.rejects(runBench({ url: "http://x", requests: 1, concurrency: 1000 }), RangeError);
});

test("keys and users methods hit the right endpoints", async () => {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push(`${init.method} ${url.replace("http://api.test", "")} ${init.body ?? ""}`.trim());
    return new Response(JSON.stringify({ data: [], delivered_to: 1 }), { status: 200 });
  };
  const c = new NexusClient({ baseUrl: "http://api.test", fetch, token: "nxs_t" });
  await c.keys.list("p1");
  await c.keys.create("p1", "prod");
  await c.keys.revoke("p1", "k1");
  await c.keys.publish("match.started", { map: "x" });
  await c.users.setRole("u1", "admin");
  await c.users.delete("u1");
  assert.deepEqual(calls, [
    "GET /api/v1/projects/p1/keys",
    'POST /api/v1/projects/p1/keys {"name":"prod"}',
    "DELETE /api/v1/projects/p1/keys/k1",
    'POST /api/v1/key/events {"event":"match.started","data":{"map":"x"}}',
    'PATCH /api/v1/users/u1 {"role":"admin"}',
    "DELETE /api/v1/users/u1",
  ]);
});

/** Minimal in-memory WebSocket double that speaks the NEXUS Live protocol. */
class FakeWS extends EventTarget {
  static last;
  constructor(url) {
    super();
    this.url = url;
    this.sent = [];
    this.readyState = 1;
    FakeWS.last = this;
    queueMicrotask(() => this.dispatchEvent(new Event("open")));
  }
  emit(obj) {
    const e = new Event("message");
    e.data = JSON.stringify(obj);
    this.dispatchEvent(e);
  }
  send(text) {
    const m = JSON.parse(text);
    this.sent.push(m);
    queueMicrotask(() => {
      if (m.type === "auth") this.emit(m.token === "nxs_good" ? { type: "ready", connection_id: "c1", user: {} } : { type: "error", code: "unauthorized", message: "bad" });
      if (m.type === "subscribe") m.project_id === "p1" ? this.emit({ type: "subscribed", project_id: "p1", presence: [{ connection_id: "c1", user_id: "u", display_name: "Ada" }] }) : this.emit({ type: "error", code: "not_found", message: "project not found" });
      if (m.type === "publish") this.emit({ type: "event", project_id: m.project_id, event: m.event, data: m.data, from: { kind: "user" }, at: "now" });
      if (m.type === "ping") this.emit({ type: "pong" });
    });
  }
  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
}

test("live: connect, subscribe, publish, ping, close", async () => {
  const c = new NexusClient({ baseUrl: "https://api.test", token: "nxs_good", fetch: async () => new Response("{}") });
  const live = await c.live.connect({ WebSocket: FakeWS });
  assert.ok(live instanceof LiveConnection);
  assert.equal(FakeWS.last.url, "wss://api.test/api/v1/live");
  const presence = await live.subscribe("p1");
  assert.equal(presence[0].display_name, "Ada");
  await assert.rejects(live.subscribe("nope"), (e) => e instanceof NexusError && e.code === "not_found");
  const got = new Promise((res) => live.onEvent(res, "p1"));
  live.publish("p1", "chat:message", { text: "hi" });
  assert.equal((await got).data.text, "hi");
  assert.ok((await live.ping()) >= 0);
  let closed = false;
  live.onClose(() => (closed = true));
  live.close();
  assert.ok(closed && live.closed);
  assert.throws(() => live.publish("p1", "x"), (e) => e.code === "closed");
});

test("live: bad token is rejected; no token fails fast", async () => {
  const bad = new NexusClient({ baseUrl: "http://api.test", token: "nxs_bad", fetch: async () => new Response("{}") });
  await assert.rejects(bad.live.connect({ WebSocket: FakeWS }), (e) => e.status === 401);
  const none = new NexusClient({ baseUrl: "http://api.test", fetch: async () => new Response("{}") });
  await assert.rejects(none.live.connect({ WebSocket: FakeWS }), (e) => e.code === "unauthorized");
});
