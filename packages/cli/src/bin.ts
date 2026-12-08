#!/usr/bin/env node
import { NexusError } from "@nexus-engine/sdk";
import * as cmd from "./commands.js";
import { color, parseArgs } from "./util.js";

const HELP = `${color.bold("nexus")} — NEXUS developer CLI v0.2.0

Usage: nexus <command> [options]

Commands:
  init [dir]                 Create nexus.config.json and .env (use --force to overwrite)
  dev [--release]            Run NEXUS Core locally (loads .env)
  doctor                     Check toolchain, configuration, API and database
  status [--json]            Show API health
  register --email <e>       Create an account (password from prompt or NEXUS_PASSWORD)
  login --email <e>          Log in and store a token (~/.config/nexus, mode 0600)
  logout                     Revoke and forget the stored token
  projects [list]            List projects        [--q text] [--limit n] [--json]
  projects create <name>     Create a project     [--slug s] [--description d]
  projects get <id>          Show a project
  projects update <id>       Update a project     [--name n] [--description d]
  projects delete <id>       Delete a project
  keys <project-id> [list]   List a project's API keys
  keys <project-id> create <name>   Create an API key (shown once)
  keys <project-id> revoke <key-id> Revoke an API key
  users [list]               List users (admin)
  users role <id> <role>     Set role admin|member (admin)
  users delete <id> --yes    Delete a user (admin)
  live <project-id>          Tail NEXUS Live events and presence  [--seconds n]
  live <project-id> --publish <event> [--data <json>]   Publish an event
  bench                      NEXUS Bench load test  [--target health|projects|me]
                             [--requests 1000] [--concurrency 32] [--max-error-rate 0] [--json]
  test [--e2e]               Run Rust + TypeScript (+ e2e) test suites

Global options:
  --api <url>                API base URL (else NEXUS_API_URL, nexus.config.json, http://127.0.0.1:8080)
  -h, --help                 Show help
`;

const commands: Record<string, (a: ReturnType<typeof parseArgs>) => Promise<number>> = {
  init: cmd.init,
  dev: cmd.dev,
  doctor: cmd.doctor,
  status: cmd.status,
  register: cmd.register,
  login: cmd.login,
  logout: cmd.logout,
  projects: cmd.projects,
  test: cmd.test,
  bench: cmd.bench,
  keys: cmd.keys,
  users: cmd.users,
  live: cmd.live,
};

async function main(argv: string[]): Promise<number> {
  const [name, ...rest] = argv;
  if (!name || name === "help" || name === "--help" || name === "-h") {
    console.log(HELP);
    return 0;
  }
  if (name === "--version" || name === "version") {
    console.log("0.2.0");
    return 0;
  }
  const fn = commands[name];
  if (!fn) {
    console.error(color.red(`unknown command: ${name}`) + "\n\n" + HELP);
    return 2;
  }
  const args = parseArgs(rest);
  if (args.flags.help) {
    console.log(HELP);
    return 0;
  }
  return fn(args);
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err) => {
    if (err instanceof NexusError) {
      console.error(color.red(`error [${err.code}]: ${err.message}`));
      if (err.details) for (const [k, v] of Object.entries(err.details)) console.error(color.red(`  ${k}: ${v}`));
      if (err.isUnauthorized) console.error(color.dim("hint: run `nexus login`"));
    } else {
      console.error(color.red(`error: ${err?.message ?? err}`));
    }
    process.exit(1);
  },
);
