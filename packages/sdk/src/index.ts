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
  tables: { users: number; projects: number; active_sessions: number; activity: number };
  migrations: { version: number; description: string; installed_on: string; success: boolean }[];
}

export interface ServerInfo {
  version: string;
  token_ttl_hours: number;
  allow_registration: boolean;
  auth_rate_limit_per_minute: number;
  cors_origins: string[];
  serving_studio: boolean;
  bind: string | null;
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

/** Error thrown for any non-2xx response or network failure. */
export class NexusError extends Error {
  /** HTTP status, or 0 for network errors / timeouts. */
  readonly status: number;
  /** Machine-readable code, e.g. `validation_error`, `unauthorized`, `network_error`. */
  readonly code: string;
  /** Field-level details for validation errors. */
  readonly details?: Record<string, string>;

  constructor(status: number, code: string, message: string, details?: Record<string, string>) {
    super(message);
    this.name = "NexusError";
    this.status = status;
    this.code = code;
    this.details = details;
  }

  get isValidation(): boolean {
    return this.code === "validation_error";
  }
  get isUnauthorized(): boolean {
    return this.status === 401;
  }
}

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

export class NexusClient {
  readonly baseUrl: string;
  private token: string | null;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly onTokenChange?: (token: string | null) => void;

  readonly auth: AuthApi;
  readonly projects: ProjectsApi;
  readonly system: SystemApi;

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

  /** Admin only. */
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
}
