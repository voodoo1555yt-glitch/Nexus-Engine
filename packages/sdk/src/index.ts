/**
 * NEXUS SDK — a typed, dependency-free client for the NEXUS Core REST API.
 *
 * ```ts
 * import { NexusClient } from "@nexus-engine/sdk";
 * const nexus = new NexusClient({ baseUrl: "http://localhost:8080" });
 * await nexus.auth.login({ email, password });
 * const project = await nexus.projects.create({ name: "My Game" });
 * ```
 */

export type Role = "admin" | "member";

export interface User {
  id: string;
  email: string;
  display_name: string;
  role: Role;
  created_at: string;
}

export interface AuthSession {
  token: string;
  token_type: "Bearer";
  expires_at: string;
  user: User;
}

export interface Project {
  id: string;
  owner_id: string;
  name: string;
  slug: string;
  description: string;
  created_at: string;
  updated_at: string;
}

export interface Page<T> {
  data: T[];
  total: number;
  limit: number;
  offset: number;
}

export interface Health {
  status: "ok" | "degraded";
  service: string;
  version: string;
  uptime_seconds: number;
  time: string;
  database: { status: "up" | "down"; latency_ms?: number; error?: string };
}

export interface DatabaseStatus {
  status: "up";
  database: string;
  server_version: string;
  latency_ms: number;
  size_bytes: number;
  pool: { size: number; idle: number; max: number };
  /** `scope: "server"` for admins (whole server); `"user"` for members (own data only, `users` is null). */
  tables: { scope: "server" | "user"; users: number | null; projects: number; active_sessions: number; activity: number; api_keys: number };
  migrations: { version: number; description: string; installed_on: string; success: boolean }[];
}

export interface ServerInfo {
  version: string;
  token_ttl_hours: number;
  allow_registration: boolean;
  auth_rate_limit_per_minute: number;
  cors_origins: string[];
  serving_studio: boolean;
  trust_proxy: boolean;
  metrics_enabled: boolean;
  bind: string | null;
}

export interface ApiKey {
  id: string;
  project_id: string;
  name: string;
  /** First characters of the key, safe to display (e.g. `nxk_1a2b3c4d`). */
  key_prefix: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

export interface CreatedApiKey {
  /** The full secret. Returned only once: store it now. */
  key: string;
  api_key: ApiKey;
}

export interface LiveStats {
  connections: number;
  channels: number;
}

export interface Activity {
  id: number;
  user_id: string | null;
  user_email: string | null;
  action: string;
  target: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface CreateProjectInput {
  name: string;
  slug?: string;
  description?: string;
}

export interface UpdateProjectInput {
  name?: string;
  description?: string;
}

export interface ListProjectsOptions {
  limit?: number;
  offset?: number;
  q?: string;
}

import { NexusError } from "./errors.js";
export { NexusError } from "./errors.js";

export interface NexusClientOptions {
  /** Base URL of NEXUS Core, e.g. `http://localhost:8080`. */
  baseUrl: string;
  /** Existing bearer token (e.g. restored from storage). */
  token?: string;
  /** Request timeout in milliseconds (default 10000). */
  timeoutMs?: number;
  /** Custom fetch implementation (defaults to global fetch). */
  fetch?: typeof fetch;
  /** Called whenever the token changes (login/register/logout). */
  onTokenChange?: (token: string | null) => void;
}

type Method = "GET" | "POST" | "PATCH" | "DELETE";

export { LiveConnection } from "./live.js";
export type { LiveMember, LiveEvent, LiveMessage } from "./live.js";
export { runBench } from "./bench.js";
export type { BenchOptions, BenchResult } from "./bench.js";
import { LiveConnection } from "./live.js";

export class NexusClient {
  readonly baseUrl: string;
  private token: string | null;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly onTokenChange?: (token: string | null) => void;

  readonly auth: AuthApi;
  readonly projects: ProjectsApi;
  readonly system: SystemApi;
  readonly keys: KeysApi;
  readonly users: UsersApi;
  readonly live: LiveApi;

  constructor(options: NexusClientOptions) {
    if (!options || typeof options.baseUrl !== "string" || !/^https?:\/\//.test(options.baseUrl)) {
      throw new TypeError("NexusClient: baseUrl must be an http(s) URL");
    }
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.token = options.token ?? null;
    this.timeoutMs = options.timeoutMs ?? 10_000;
    const f = options.fetch ?? globalThis.fetch;
    if (typeof f !== "function") throw new TypeError("NexusClient: no fetch implementation available");
    this.fetchImpl = f.bind(globalThis);
    this.onTokenChange = options.onTokenChange;
    this.auth = new AuthApi(this);
    this.projects = new ProjectsApi(this);
    this.system = new SystemApi(this);
    this.keys = new KeysApi(this);
    this.users = new UsersApi(this);
    this.live = new LiveApi(this);
  }

  getToken(): string | null {
    return this.token;
  }

  setToken(token: string | null): void {
    this.token = token;
    this.onTokenChange?.(token);
  }

  /** Low-level request helper. Throws `NexusError` on failure. */
  async request<T>(method: Method, path: string, body?: unknown, opts: { auth?: boolean; allowStatus?: number[] } = {}): Promise<T> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (opts.auth !== false && this.token) headers.authorization = `Bearer ${this.token}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let res: Response;
    try {
      res = await this.fetchImpl(this.baseUrl + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (err) {
      const aborted = (err as Error)?.name === "AbortError";
      throw new NexusError(
        0,
        aborted ? "timeout" : "network_error",
        aborted ? `request timed out after ${this.timeoutMs}ms` : `could not reach NEXUS at ${this.baseUrl}: ${(err as Error)?.message ?? err}`,
      );
    } finally {
      clearTimeout(timer);
    }

    const text = await res.text();
    let json: any = undefined;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        if (res.ok) throw new NexusError(res.status, "invalid_response", "server returned non-JSON response");
      }
    }
    if (res.ok || opts.allowStatus?.includes(res.status)) return json as T;
    const e = json?.error;
    throw new NexusError(
      res.status,
      typeof e?.code === "string" ? e.code : "http_error",
      typeof e?.message === "string" ? e.message : `HTTP ${res.status}`,
      e?.details,
    );
  }
}

class AuthApi {
  constructor(private readonly c: NexusClient) {}

  /** Create an account. The first account on a server becomes admin. Stores the token. */
  async register(input: { email: string; password: string; display_name?: string }): Promise<AuthSession> {
    const s = await this.c.request<AuthSession>("POST", "/api/v1/auth/register", input, { auth: false });
    this.c.setToken(s.token);
    return s;
  }

  /** Log in and store the returned token on the client. */
  async login(input: { email: string; password: string }): Promise<AuthSession> {
    const s = await this.c.request<AuthSession>("POST", "/api/v1/auth/login", input, { auth: false });
    this.c.setToken(s.token);
    return s;
  }

  /** Revoke the current token. */
  async logout(): Promise<void> {
    try {
      await this.c.request<void>("POST", "/api/v1/auth/logout");
    } finally {
      this.c.setToken(null);
    }
  }

  /** Revoke every session of the current user (including this one). */
  async logoutAll(): Promise<{ revoked_sessions: number }> {
    const r = await this.c.request<{ revoked_sessions: number }>("POST", "/api/v1/auth/logout-all");
    this.c.setToken(null);
    return r;
  }

  me(): Promise<User> {
    return this.c.request<User>("GET", "/api/v1/auth/me");
  }

  /** Change password; other sessions are revoked server-side. */
  changePassword(input: { current_password: string; new_password: string }): Promise<void> {
    return this.c.request<void>("POST", "/api/v1/auth/password", input);
  }

  /** Admin only. Same as `users.list()`. */
  async listUsers(): Promise<User[]> {
    return (await this.c.request<{ data: User[] }>("GET", "/api/v1/users")).data;
  }
}

class ProjectsApi {
  constructor(private readonly c: NexusClient) {}

  list(opts: ListProjectsOptions = {}): Promise<Page<Project>> {
    const qs = new URLSearchParams();
    if (opts.limit !== undefined) qs.set("limit", String(opts.limit));
    if (opts.offset !== undefined) qs.set("offset", String(opts.offset));
    if (opts.q) qs.set("q", opts.q);
    const s = qs.toString();
    return this.c.request<Page<Project>>("GET", `/api/v1/projects${s ? `?${s}` : ""}`);
  }

  get(id: string): Promise<Project> {
    return this.c.request<Project>("GET", `/api/v1/projects/${encodeURIComponent(id)}`);
  }

  create(input: CreateProjectInput): Promise<Project> {
    return this.c.request<Project>("POST", "/api/v1/projects", input);
  }

  update(id: string, input: UpdateProjectInput): Promise<Project> {
    return this.c.request<Project>("PATCH", `/api/v1/projects/${encodeURIComponent(id)}`, input);
  }

  delete(id: string): Promise<void> {
    return this.c.request<void>("DELETE", `/api/v1/projects/${encodeURIComponent(id)}`);
  }
}

class SystemApi {
  constructor(private readonly c: NexusClient) {}

  /** Health never throws for a degraded (503) server: inspect `status`. */
  health(): Promise<Health> {
    return this.c.request<Health>("GET", "/health", undefined, { auth: false, allowStatus: [503] });
  }

  database(): Promise<DatabaseStatus> {
    return this.c.request<DatabaseStatus>("GET", "/api/v1/system/database");
  }

  info(): Promise<ServerInfo> {
    return this.c.request<ServerInfo>("GET", "/api/v1/system/info");
  }

  async activity(limit = 50): Promise<Activity[]> {
    return (await this.c.request<{ data: Activity[] }>("GET", `/api/v1/activity?limit=${limit}`)).data;
  }

  liveStats(): Promise<LiveStats> {
    return this.c.request<LiveStats>("GET", "/api/v1/live/stats");
  }
}

/** Project API keys. Use `NexusClient({ token: "nxk_…" })` with `keys.project()` / `keys.publish()`. */
class KeysApi {
  constructor(private readonly c: NexusClient) {}

  async list(projectId: string): Promise<ApiKey[]> {
    return (await this.c.request<{ data: ApiKey[] }>("GET", `/api/v1/projects/${encodeURIComponent(projectId)}/keys`)).data;
  }

  create(projectId: string, name: string): Promise<CreatedApiKey> {
    return this.c.request<CreatedApiKey>("POST", `/api/v1/projects/${encodeURIComponent(projectId)}/keys`, { name });
  }

  revoke(projectId: string, keyId: string): Promise<void> {
    return this.c.request<void>("DELETE", `/api/v1/projects/${encodeURIComponent(projectId)}/keys/${encodeURIComponent(keyId)}`);
  }

  /** (API-key auth) The project this key belongs to. */
  project(): Promise<Project> {
    return this.c.request<Project>("GET", "/api/v1/key/project");
  }

  /** (API-key auth) Broadcast an event to every Live subscriber of the key's project. */
  publish(event: string, data?: unknown): Promise<{ delivered_to: number }> {
    return this.c.request<{ delivered_to: number }>("POST", "/api/v1/key/events", { event, data: data ?? null });
  }
}

/** Admin-only user management. */
class UsersApi {
  constructor(private readonly c: NexusClient) {}

  async list(): Promise<User[]> {
    return (await this.c.request<{ data: User[] }>("GET", "/api/v1/users")).data;
  }

  setRole(id: string, role: Role): Promise<User> {
    return this.c.request<User>("PATCH", `/api/v1/users/${encodeURIComponent(id)}`, { role });
  }

  delete(id: string): Promise<void> {
    return this.c.request<void>("DELETE", `/api/v1/users/${encodeURIComponent(id)}`);
  }
}

class LiveApi {
  constructor(private readonly c: NexusClient) {}

  /**
   * Open an authenticated NEXUS Live connection. Resolves once the server has
   * accepted the token. Uses the global `WebSocket` (browsers, Node ≥ 22) unless one is given.
   */
  connect(opts: { WebSocket?: typeof WebSocket; timeoutMs?: number } = {}): Promise<LiveConnection> {
    const token = this.c.getToken();
    if (!token) return Promise.reject(new NexusError(401, "unauthorized", "log in before connecting to NEXUS Live"));
    const url = this.c.baseUrl.replace(/^http/, "ws") + "/api/v1/live";
    return LiveConnection.open(url, token, opts);
  }
}
