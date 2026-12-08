// Browser test for NEXUS Studio, served by a running NEXUS Core (NEXUS_STUDIO_DIR set).
// Requires the `playwright` package with Chromium installed.
// Usage: NEXUS_API_URL=http://127.0.0.1:8080 node tests/studio.e2e.mjs
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require("playwright"));
} catch {
  console.error("playwright is not installed: npm i -g playwright && npx playwright install chromium");
  process.exit(1);
}

const base = process.env.NEXUS_API_URL ?? "http://127.0.0.1:8080";
const suffix = Date.now().toString(36);
const password = `studio-pass-${suffix}-1`;
const browser = await chromium.launch();
const problems = [];
let passed = 0;

async function newPage() {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    // 4xx responses we trigger on purpose are logged by the browser as resource errors; CSP or JS errors are not OK.
    if (m.type() === "error" && !/Failed to load resource: the server responded with a status of 4\d\d/.test(m.text())) problems.push(`console: ${m.text()}`);
  });
  return page;
}

async function step(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`ok   ${name}`);
  } catch (e) {
    console.error(`FAIL ${name}\n     ${e.stack ?? e}`);
    await browser.close();
    process.exit(1);
  }
}

async function signUp(page, email, name) {
  await page.goto(base + "/");
  await page.getByRole("button", { name: "Create account" }).first().click();
  await page.getByLabel("Display name").fill(name);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.locator("form button.btn.primary").click();
  await page.getByText("Recent activity").waitFor();
}

const a = await newPage();
const email = `studio-${suffix}@example.com`;

await step("sign up and see real health on Overview", async () => {
  await signUp(a, email, "Studio Tester");
  await a.locator(".stat", { hasText: "API" }).getByText("ok").waitFor();
  await a.locator(".stat", { hasText: "Database" }).getByText("up").waitFor();
});

await step("create, edit, search and validate projects", async () => {
  await a.goto(base + "/#/projects");
  await a.getByLabel("Name").fill(`Studio Game ${suffix}`);
  await a.getByRole("button", { name: "Create", exact: true }).click();
  await a.getByRole("cell", { name: `Studio Game ${suffix}` }).waitFor();
  await a.getByLabel("Name").fill(`Studio Game ${suffix}`);
  await a.getByRole("button", { name: "Create", exact: true }).click();
  await a.locator(".error-box", { hasText: "conflict" }).waitFor();
  const row = a.locator("tr", { hasText: `Studio Game ${suffix}` });
  await row.getByRole("button", { name: "Edit" }).click();
  await a.locator("tr.editing input").nth(1).fill("edited in browser");
  await a.getByRole("button", { name: "Save" }).click();
  await a.getByRole("cell", { name: "edited in browser" }).waitFor();
  await a.getByPlaceholder("Search name or slug…").fill("zzzz-no-match");
  await a.getByText("No projects match your search.").waitFor();
});

await step("create and revoke an API key (shown once)", async () => {
  await a.goto(base + "/#/keys");
  await a.getByLabel("Name").fill("browser key");
  await a.getByRole("button", { name: "Create key" }).click();
  const key = (await a.getByTestId("new-key").textContent()).trim();
  assert.match(key, /^nxk_[0-9a-f]{64}$/);
  const res = await fetch(`${base}/api/v1/key/project`, { headers: { authorization: `Bearer ${key}` } });
  assert.equal(res.status, 200, "key works against the real API");
  a.once("dialog", (d) => d.accept());
  await a.getByRole("button", { name: "Revoke" }).click();
  await a.locator(".tag.bad", { hasText: "revoked" }).waitFor();
  const res2 = await fetch(`${base}/api/v1/key/project`, { headers: { authorization: `Bearer ${key}` } });
  assert.equal(res2.status, 401, "revoked key is rejected");
});

await step("Live: presence and event fan-out between two browser tabs", async () => {
  const b = await browser.newContext().then(async (ctx) => {
    const p = await ctx.newPage();
    p.on("pageerror", (e) => problems.push(`pageerror(b): ${e.message}`));
    return p;
  });
  // Same user in a second, independent browser context.
  await b.goto(base + "/");
  await b.getByLabel("Email").fill(email);
  await b.getByLabel("Password").fill(password);
  await b.locator("form button.btn.primary").click();
  await b.getByText("Recent activity").waitFor();
  await a.goto(base + "/#/live");
  await b.goto(base + "/#/live");
  await a.locator(".stat", { hasText: "Present in channel" }).locator(".stat-value", { hasText: "2" }).waitFor();
  await b.getByLabel("Data (JSON)").fill(`{"text":"hello-${suffix}"}`);
  await b.getByRole("button", { name: "Publish" }).click();
  await a.locator(".feed li", { hasText: `hello-${suffix}` }).waitFor();
  await a.getByRole("button", { name: "Ping" }).click();
  await a.locator(".stat", { hasText: "Round-trip" }).getByText(/\d+ ms/).waitFor();
  await b.close();
  await a.locator(".stat", { hasText: "Present in channel" }).locator(".stat-value", { hasText: "1" }).waitFor();
});

await step("Bench runs real requests", async () => {
  await a.goto(base + "/#/bench");
  await a.getByLabel("Requests").fill("60");
  await a.getByLabel("Concurrency").fill("6");
  await a.getByRole("button", { name: "Run" }).click();
  await a.locator(".stat", { hasText: "Success" }).getByText("60/60").waitFor({ timeout: 20000 });
});

await step("every page renders without errors", async () => {
  for (const r of ["overview", "api", "projects", "live", "keys", "database", "auth", "activity", "bench", "settings"]) {
    await a.goto(`${base}/#/${r}`);
    await a.locator("main h1").waitFor();
    await a.waitForTimeout(300);
  }
  await a.goto(`${base}/#/activity`);
  await a.locator("td .tag", { hasText: "api_key.revoked" }).first().waitFor();
});

await step("no CSP violations or JavaScript errors", async () => {
  assert.deepEqual(problems, []);
});

await browser.close();
console.log(`\n${passed} Studio browser steps passed against ${base}`);
