// End-to-end test: drives a *running* NEXUS Core over HTTP with the SDK and CLI.
// Usage: NEXUS_API_URL=http://127.0.0.1:8080 node tests/e2e.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NexusClient, NexusError } from "../packages/sdk/dist/index.js";

const baseUrl = process.env.NEXUS_API_URL ?? "http://127.0.0.1:8080";
const suffix = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const email = `e2e-${suffix}@example.com`;
const password = `e2e-pass-${suffix}-9`;
let passed = 0;
const step = async (name, fn) => {
  try {
    await fn();
    passed++;
    console.log(`ok   ${name}`);
  } catch (e) {
    console.error(`FAIL ${name}\n     ${e.stack ?? e}`);
    process.exit(1);
  }
};

const nexus = new NexusClient({ baseUrl });

await step("health is ok and database is up", async () => {
  const h = await nexus.system.health();
  assert.equal(h.status, "ok");
  assert.equal(h.database.status, "up");
});

await step("register a user", async () => {
  const s = await nexus.auth.register({ email, password, display_name: "E2E" });
  assert.equal(s.user.email, email);
  assert.ok(nexus.getToken()?.startsWith("nxs_"));
});

let projectId;
await step("create / list / update / get project via SDK", async () => {
  const p = await nexus.projects.create({ name: `E2E Game ${suffix}`, description: "created by e2e" });
  projectId = p.id;
  const page = await nexus.projects.list({ q: suffix });
  assert.ok(page.data.some((x) => x.id === p.id));
  const u = await nexus.projects.update(p.id, { description: "updated" });
  assert.equal(u.description, "updated");
  assert.equal((await nexus.projects.get(p.id)).description, "updated");
});

await step("validation error surfaces as NexusError", async () => {
  await assert.rejects(nexus.projects.create({ name: "x", slug: "NOT VALID" }), (e) => e instanceof NexusError && e.isValidation && !!e.details?.slug);
});

await step("database status and activity are real", async () => {
  const db = await nexus.system.database();
  assert.ok(db.tables.projects >= 1);
  const act = await nexus.system.activity(20);
  assert.ok(act.some((a) => a.action === "project.updated"));
});

await step("CLI lists the project using the same token", async () => {
  const home = mkdtempSync(join(tmpdir(), "nexus-e2e-"));
  const env = { ...process.env, NEXUS_CONFIG_HOME: home, NEXUS_TOKEN: nexus.getToken(), NO_COLOR: "1" };
  const r = spawnSync(process.execPath, ["packages/cli/dist/bin.js", "projects", "--api", baseUrl, "--q", suffix, "--json"], { env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(JSON.parse(r.stdout).data.some((x) => x.id === projectId));
  const d = spawnSync(process.execPath, ["packages/cli/dist/bin.js", "status", "--api", baseUrl], { env, encoding: "utf8" });
  assert.equal(d.status, 0, d.stderr);
});

await step("delete project, then logout revokes token", async () => {
  await nexus.projects.delete(projectId);
  await assert.rejects(nexus.projects.get(projectId), (e) => e.status === 404);
  const token = nexus.getToken();
  await nexus.auth.logout();
  const stale = new NexusClient({ baseUrl, token });
  await assert.rejects(stale.auth.me(), (e) => e.isUnauthorized);
});

console.log(`\n${passed} e2e steps passed against ${baseUrl}`);
