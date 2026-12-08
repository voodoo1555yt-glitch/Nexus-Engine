// A game server pushing match events to players over NEXUS Live, authenticated
// with a project API key (no user account on the server side).
//
//   1. Create a key:  nexus keys <project-id> create "game server"
//   2. NEXUS_API_KEY=nxk_… node examples/game-server.mjs
//   3. Watch the events: Studio → Live, or `nexus live <project-id>`
import { NexusClient } from "../packages/sdk/dist/index.js";

const key = process.env.NEXUS_API_KEY;
if (!key?.startsWith("nxk_")) {
  console.error("Set NEXUS_API_KEY to a project API key (nxk_…).");
  process.exit(2);
}
const server = new NexusClient({ baseUrl: process.env.NEXUS_API_URL ?? "http://127.0.0.1:8080", token: key });

const project = await server.keys.project();
console.log(`Game server for "${project.name}" (${project.slug})`);

const players = ["blue", "red"];
const score = { blue: 0, red: 0 };
let { delivered_to } = await server.keys.publish("match.started", { map: "arena-01", players });
console.log(`match.started → ${delivered_to} subscriber(s)`);

for (let round = 1; round <= 5; round++) {
  await new Promise((r) => setTimeout(r, 1000));
  const winner = players[Math.floor(Math.random() * players.length)];
  score[winner]++;
  ({ delivered_to } = await server.keys.publish("match.round", { round, winner, score }));
  console.log(`round ${round}: ${winner} wins → ${delivered_to} subscriber(s)`);
}
const champion = score.blue === score.red ? "draw" : score.blue > score.red ? "blue" : "red";
await server.keys.publish("match.ended", { score, champion });
console.log(`match.ended: ${champion}`);
