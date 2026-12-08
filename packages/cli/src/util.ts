import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** Parse a .env file body. Supports KEY=VALUE, quotes, comments and `export`. */
export function parseDotenv(src: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of src.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    } else {
      const hash = v.indexOf(" #");
      if (hash >= 0) v = v.slice(0, hash);
      v = v.trim();
    }
    out[m[1]] = v;
  }
  return out;
}

export interface ParsedArgs {
  positional: string[];
  flags: Record<string, string | boolean>;
}

export function parseArgs(argv: string[]): ParsedArgs {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith("--")) {
      const [k, v] = a.slice(2).split("=", 2);
      if (v !== undefined) flags[k] = v;
      else if (i + 1 < argv.length && !argv[i + 1].startsWith("-") && VALUE_FLAGS.has(k)) flags[k] = argv[++i];
      else flags[k] = true;
    } else if (a === "-h") {
      flags.help = true;
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

const VALUE_FLAGS = new Set(["api", "description", "slug", "email", "name", "limit", "q", "requests", "concurrency", "target", "data", "project", "max-error-rate", "seconds"]);

/** Walk up from `start` looking for a file. */
export function findUp(name: string, start = process.cwd()): string | null {
  let dir = resolve(start);
  for (;;) {
    const p = join(dir, name);
    if (existsSync(p)) return p;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** Locate the NEXUS repository root (a Cargo.toml that contains nexus-server). */
export function findRepoRoot(start = process.cwd()): string | null {
  let dir = resolve(start);
  for (;;) {
    const p = join(dir, "Cargo.toml");
    if (existsSync(p) && readFileSync(p, "utf8").includes("nexus-server")) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export interface NexusConfig {
  apiUrl: string;
}

export const DEFAULT_API = "http://127.0.0.1:8080";

export function loadConfig(flags: Record<string, string | boolean>, env = process.env): { config: NexusConfig; source: string } {
  if (typeof flags.api === "string") return { config: { apiUrl: flags.api }, source: "--api flag" };
  if (env.NEXUS_API_URL) return { config: { apiUrl: env.NEXUS_API_URL }, source: "NEXUS_API_URL" };
  const file = findUp("nexus.config.json");
  if (file) {
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8"));
      if (typeof parsed.apiUrl === "string") return { config: { apiUrl: parsed.apiUrl }, source: file };
    } catch {
      throw new Error(`invalid JSON in ${file}`);
    }
  }
  return { config: { apiUrl: DEFAULT_API }, source: "default" };
}

export const color = {
  enabled: process.stdout.isTTY && !process.env.NO_COLOR,
  wrap(code: number, s: string) {
    return this.enabled ? `\x1b[${code}m${s}\x1b[0m` : s;
  },
  green(s: string) { return this.wrap(32, s); },
  red(s: string) { return this.wrap(31, s); },
  yellow(s: string) { return this.wrap(33, s); },
  dim(s: string) { return this.wrap(2, s); },
  bold(s: string) { return this.wrap(1, s); },
};
