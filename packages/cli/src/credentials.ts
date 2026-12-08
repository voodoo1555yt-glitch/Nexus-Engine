import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** Tokens are stored per API URL in ~/.config/nexus/credentials.json with mode 0600. */
export function credentialsPath(): string {
  const base = process.env.NEXUS_CONFIG_HOME || join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "nexus");
  return join(base, "credentials.json");
}

function readAll(): Record<string, { token: string; email: string }> {
  const p = credentialsPath();
  if (!existsSync(p)) return {};
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return {};
  }
}

export function getToken(apiUrl: string): string | undefined {
  if (process.env.NEXUS_TOKEN) return process.env.NEXUS_TOKEN;
  return readAll()[apiUrl]?.token;
}

export function saveToken(apiUrl: string, token: string, email: string): void {
  const p = credentialsPath();
  mkdirSync(dirname(p), { recursive: true, mode: 0o700 });
  const all = readAll();
  all[apiUrl] = { token, email };
  writeFileSync(p, JSON.stringify(all, null, 2), { mode: 0o600 });
  chmodSync(p, 0o600);
}

export function clearToken(apiUrl: string): void {
  const p = credentialsPath();
  const all = readAll();
  delete all[apiUrl];
  if (Object.keys(all).length === 0) rmSync(p, { force: true });
  else writeFileSync(p, JSON.stringify(all, null, 2), { mode: 0o600 });
}
