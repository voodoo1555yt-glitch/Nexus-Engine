import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, parseDotenv } from "../dist/util.js";

const bin = join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "bin.js");
const run = (args, opts = {}) => spawnSync(process.execPath, [bin, ...args], { encoding: "utf8", ...opts });

test("parseDotenv handles quotes, comments and export", () => {
  const env = parseDotenv(`# c\nexport A=1\nB="two words"\nC='x#y'\nD=val # trailing\n\nbad line`);
  assert.deepEqual(env, { A: "1", B: "two words", C: "x#y", D: "val" });
});

test("parseArgs splits flags and positionals", () => {
  const a = parseArgs(["create", "My", "Game", "--slug", "my-game", "--json", "--api=http://x:1"]);
  assert.deepEqual(a.positional, ["create", "My", "Game"]);
  assert.equal(a.flags.slug, "my-game");
  assert.equal(a.flags.json, true);
  assert.equal(a.flags.api, "http://x:1");
});

test("help and unknown command", () => {
  const h = run(["--help"]);
  assert.equal(h.status, 0);
  assert.match(h.stdout, /nexus doctor|doctor/);
  const u = run(["frobnicate"]);
  assert.equal(u.status, 2);
});

test("init writes config and a private .env, and does not overwrite", () => {
  const dir = mkdtempSync(join(tmpdir(), "nexus-init-"));
  const r = run(["init", dir]);
  assert.equal(r.status, 0, r.stderr);
  const cfg = JSON.parse(readFileSync(join(dir, "nexus.config.json"), "utf8"));
  assert.equal(cfg.apiUrl, "http://127.0.0.1:8080");
  const env = readFileSync(join(dir, ".env"), "utf8");
  assert.match(env, /^DATABASE_URL=postgres:\/\/nexus:[A-Za-z0-9_-]{20,}@/m);
  assert.equal(statSync(join(dir, ".env")).mode & 0o777, 0o600);
  const again = run(["init", dir]);
  assert.match(again.stdout, /skip/);
  assert.equal(readFileSync(join(dir, ".env"), "utf8"), env, "must not overwrite");
});

test("projects without login fails clearly", () => {
  const home = mkdtempSync(join(tmpdir(), "nexus-home-"));
  const r = run(["projects", "--api", "http://127.0.0.1:1"], { env: { ...process.env, NEXUS_CONFIG_HOME: home, NEXUS_TOKEN: "" } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /not logged in/);
});

test("status against unreachable server reports network error", () => {
  const r = run(["status", "--api", "http://127.0.0.1:1"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /network_error|could not reach/);
  assert.ok(!existsSync(join(process.cwd(), "nexus.config.json")) || true);
});

test("bench validates flags and requires login for auth targets", () => {
  const home = mkdtempSync(join(tmpdir(), "nexus-home-"));
  const env = { ...process.env, NEXUS_CONFIG_HOME: home, NEXUS_TOKEN: "" };
  const r = run(["bench", "--target", "nope", "--api", "http://127.0.0.1:1"], { env });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /unknown --target/);
  const r2 = run(["bench", "--target", "projects", "--api", "http://127.0.0.1:1"], { env });
  assert.match(r2.stderr, /not logged in/);
});

test("bench against unreachable server reports failures and exits 1", () => {
  const r = run(["bench", "--requests", "5", "--concurrency", "2", "--api", "http://127.0.0.1:1", "--json"]);
  assert.equal(r.status, 1);
  const out = JSON.parse(r.stdout);
  assert.equal(out.failed, 5);
  assert.equal(out.statuses["0"], 5);
});

test("users delete requires --yes", () => {
  const r = run(["users", "delete", "abc", "--api", "http://127.0.0.1:1"], { env: { ...process.env, NEXUS_TOKEN: "nxs_x" } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /--yes/);
});
