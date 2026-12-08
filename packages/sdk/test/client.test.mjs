import { test } from "node:test";
import assert from "node:assert/strict";
import { NexusClient, NexusError } from "../dist/index.js";

function mockFetch(handler) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    const { status = 200, body } = await handler(url, init);
    return new Response(body === undefined ? "" : JSON.stringify(body), { status });
  };
  fn.calls = calls;
  return fn;
}

test("rejects invalid baseUrl", () => {
  assert.throws(() => new NexusClient({ baseUrl: "localhost:8080" }), TypeError);
});

test("login stores token and sends it on later requests", async () => {
  const tokens = [];
  const fetch = mockFetch((url) => {
    if (url.endsWith("/auth/login")) return { body: { token: "nxs_abc", token_type: "Bearer", expires_at: "x", user: { id: "1" } } };
    return { body: { data: [], total: 0, limit: 50, offset: 0 } };
  });
  const c = new NexusClient({ baseUrl: "http://api.test/", fetch, onTokenChange: (t) => tokens.push(t) });
  await c.auth.login({ email: "a@b.co", password: "pw" });
  assert.equal(c.getToken(), "nxs_abc");
  assert.deepEqual(tokens, ["nxs_abc"]);
  assert.equal(fetch.calls[0].init.headers.authorization, undefined, "login must not send a stale token");
  await c.projects.list({ limit: 5, q: "arena" });
  assert.equal(fetch.calls[1].url, "http://api.test/api/v1/projects?limit=5&q=arena");
  assert.equal(fetch.calls[1].init.headers.authorization, "Bearer nxs_abc");
});

test("structured API errors become NexusError", async () => {
  const fetch = mockFetch(() => ({
    status: 422,
    body: { error: { code: "validation_error", message: "validation failed", details: { name: "must be 1-100 characters" } } },
  }));
  const c = new NexusClient({ baseUrl: "http://api.test", fetch, token: "nxs_t" });
  await assert.rejects(c.projects.create({ name: "" }), (e) => {
    assert.ok(e instanceof NexusError);
    assert.equal(e.status, 422);
    assert.equal(e.isValidation, true);
    assert.equal(e.details.name, "must be 1-100 characters");
    return true;
  });
});

test("network failures become network_error", async () => {
  const c = new NexusClient({ baseUrl: "http://api.test", fetch: async () => { throw new TypeError("fetch failed"); } });
  await assert.rejects(c.system.health(), (e) => e instanceof NexusError && e.code === "network_error" && e.status === 0);
});

test("timeouts become timeout errors", async () => {
  const fetch = (_url, init) => new Promise((_, reject) => init.signal.addEventListener("abort", () => {
    const err = new Error("aborted"); err.name = "AbortError"; reject(err);
  }));
  const c = new NexusClient({ baseUrl: "http://api.test", fetch, timeoutMs: 20 });
  await assert.rejects(c.system.health(), (e) => e.code === "timeout");
});

test("degraded health (503) is returned, not thrown", async () => {
  const fetch = mockFetch(() => ({ status: 503, body: { status: "degraded", database: { status: "down" } } }));
  const c = new NexusClient({ baseUrl: "http://api.test", fetch });
  const h = await c.system.health();
  assert.equal(h.status, "degraded");
});

test("logout clears token even if request fails", async () => {
  const fetch = mockFetch(() => ({ status: 401, body: { error: { code: "unauthorized", message: "authentication required" } } }));
  const c = new NexusClient({ baseUrl: "http://api.test", fetch, token: "nxs_old" });
  await assert.rejects(c.auth.logout());
  assert.equal(c.getToken(), null);
});

test("ids are URL-encoded", async () => {
  const fetch = mockFetch(() => ({ body: {} }));
  const c = new NexusClient({ baseUrl: "http://api.test", fetch, token: "nxs_t" });
  await c.projects.get("../users");
  assert.equal(fetch.calls[0].url, "http://api.test/api/v1/projects/..%2Fusers");
});
