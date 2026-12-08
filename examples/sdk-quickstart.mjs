// NEXUS SDK quick start. Run against a live server:
//   npm run build -w @nexus-engine/sdk
//   NEXUS_EMAIL=you@example.com NEXUS_PASSWORD='your-password-1' node examples/sdk-quickstart.mjs
import { NexusClient, NexusError } from "../packages/sdk/dist/index.js";

const email = process.env.NEXUS_EMAIL;
const password = process.env.NEXUS_PASSWORD;
if (!email || !password) {
  console.error("Set NEXUS_EMAIL and NEXUS_PASSWORD (account is created if it does not exist).");
  process.exit(2);
}

const nexus = new NexusClient({ baseUrl: process.env.NEXUS_API_URL ?? "http://127.0.0.1:8080" });

const health = await nexus.system.health();
console.log(`NEXUS ${health.version}: ${health.status}, database ${health.database.status}`);

try {
  await nexus.auth.login({ email, password });
} catch (e) {
  if (!(e instanceof NexusError && e.code === "invalid_credentials")) throw e;
  console.log("No account yet, registering…");
  await nexus.auth.register({ email, password });
}

const me = await nexus.auth.me();
console.log(`Signed in as ${me.email} (${me.role})`);

const slug = `quickstart-${Date.now().toString(36)}`;
const project = await nexus.projects.create({ name: "Quickstart Game", slug, description: "Created by examples/sdk-quickstart.mjs" });
console.log(`Created project ${project.slug} (${project.id})`);

try {
  await nexus.projects.create({ name: "", slug: "Not Valid" });
} catch (e) {
  if (e instanceof NexusError && e.isValidation) console.log("Validation errors as expected:", e.details);
  else throw e;
}

const { data, total } = await nexus.projects.list({ limit: 5 });
console.log(`You have ${total} project(s); latest:`, data.map((p) => p.slug).join(", "));

await nexus.projects.delete(project.id);
console.log(`Deleted ${project.slug}`);
await nexus.auth.logout();
console.log("Logged out (token revoked server-side).");
