import { NexusError } from "./errors.js";

export interface LiveMember {
  connection_id: string;
  user_id: string;
  display_name: string;
}

export interface LiveEvent {
  type: "event";
  project_id: string;
  event: string;
  data: unknown;
  from: { kind: "user" | "system" | "api_key"; [k: string]: unknown };
  at: string;
}

export type LiveMessage =
  | { type: "ready"; connection_id: string; user: Record<string, unknown> }
  | { type: "subscribed"; project_id: string; presence: LiveMember[] }
  | { type: "unsubscribed"; project_id: string }
  | LiveEvent
  | { type: "presence"; project_id: string; action: "joined" | "left"; member: LiveMember }
  | { type: "error"; code: string; message: string }
  | { type: "pong" };

type Handler = (msg: LiveMessage) => void;

/** An authenticated NEXUS Live WebSocket connection. */
export class LiveConnection {
  readonly connectionId: string;
  private handlers = new Set<Handler>();
  private pending = new Map<string, { resolve: (m: LiveMessage) => void; reject: (e: Error) => void }>();
  private closeHandlers = new Set<() => void>();
  private _closed = false;

  private constructor(private readonly ws: WebSocket, ready: { connection_id: string }) {
    this.connectionId = ready.connection_id;
    ws.addEventListener("message", (ev) => this.dispatch(ev.data));
    ws.addEventListener("close", () => {
      this._closed = true;
      for (const p of this.pending.values()) p.reject(new NexusError(0, "closed", "live connection closed"));
      this.pending.clear();
      for (const h of this.closeHandlers) h();
    });
  }

  /** @internal */
  static open(url: string, token: string, opts: { WebSocket?: typeof WebSocket; timeoutMs?: number }): Promise<LiveConnection> {
    const WS = opts.WebSocket ?? (globalThis as { WebSocket?: typeof WebSocket }).WebSocket;
    if (!WS) return Promise.reject(new NexusError(0, "unsupported", "no WebSocket implementation available (Node ≥ 22 or a browser required)"));
    return new Promise((resolve, reject) => {
      const ws = new WS(url);
      const timer = setTimeout(() => {
        ws.close();
        reject(new NexusError(0, "timeout", "timed out connecting to NEXUS Live"));
      }, opts.timeoutMs ?? 10_000);
      ws.addEventListener("open", () => ws.send(JSON.stringify({ type: "auth", token })));
      ws.addEventListener("error", () => {
        clearTimeout(timer);
        reject(new NexusError(0, "network_error", `could not connect to ${url}`));
      });
      const onFirst = (ev: MessageEvent) => {
        clearTimeout(timer);
        ws.removeEventListener("message", onFirst);
        const msg = JSON.parse(String(ev.data)) as LiveMessage;
        if (msg.type === "ready") resolve(new LiveConnection(ws, msg));
        else {
          ws.close();
          reject(new NexusError(401, msg.type === "error" ? msg.code : "unauthorized", msg.type === "error" ? msg.message : "authentication failed"));
        }
      };
      ws.addEventListener("message", onFirst);
    });
  }

  /** True once `close()` was called or the socket is no longer open. */
  get closed(): boolean {
    return this._closed || this.ws.readyState > 1;
  }

  private dispatch(raw: unknown) {
    let msg: LiveMessage;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (msg.type === "subscribed" || msg.type === "unsubscribed") {
      this.pending.get(`${msg.type === "subscribed" ? "sub" : "unsub"}:${msg.project_id}`)?.resolve(msg);
      this.pending.delete(`${msg.type === "subscribed" ? "sub" : "unsub"}:${msg.project_id}`);
    } else if (msg.type === "pong") {
      this.pending.get("ping")?.resolve(msg);
      this.pending.delete("ping");
    } else if (msg.type === "error" && msg.code === "not_found") {
      // A subscribe was rejected; fail the oldest pending subscription.
      for (const [k, p] of this.pending) {
        if (k.startsWith("sub:")) {
          p.reject(new NexusError(404, "not_found", msg.message));
          this.pending.delete(k);
          break;
        }
      }
    }
    for (const h of this.handlers) h(msg);
  }

  private send(obj: unknown) {
    if (this.closed) throw new NexusError(0, "closed", "live connection closed");
    this.ws.send(JSON.stringify(obj));
  }

  private await(key: string, obj: unknown): Promise<LiveMessage> {
    return new Promise((resolve, reject) => {
      this.pending.set(key, { resolve, reject });
      try {
        this.send(obj);
      } catch (e) {
        this.pending.delete(key);
        reject(e);
      }
    });
  }

  /** Join a project channel. Resolves with the current presence list. */
  async subscribe(projectId: string): Promise<LiveMember[]> {
    const m = await this.await(`sub:${projectId}`, { type: "subscribe", project_id: projectId });
    return m.type === "subscribed" ? m.presence : [];
  }

  async unsubscribe(projectId: string): Promise<void> {
    await this.await(`unsub:${projectId}`, { type: "unsubscribe", project_id: projectId });
  }

  /** Broadcast an event to everyone subscribed to the project (including you). */
  publish(projectId: string, event: string, data?: unknown): void {
    this.send({ type: "publish", project_id: projectId, event, data: data ?? null });
  }

  /** Round-trip time in milliseconds. */
  async ping(): Promise<number> {
    const t = Date.now();
    await this.await("ping", { type: "ping" });
    return Date.now() - t;
  }

  /** Listen to every server message. Returns an unsubscribe function. */
  onMessage(h: Handler): () => void {
    this.handlers.add(h);
    return () => this.handlers.delete(h);
  }

  /** Listen to events (optionally for one project). */
  onEvent(h: (e: LiveEvent) => void, projectId?: string): () => void {
    return this.onMessage((m) => {
      if (m.type === "event" && (!projectId || m.project_id === projectId)) h(m);
    });
  }

  onClose(h: () => void): () => void {
    this.closeHandlers.add(h);
    return () => this.closeHandlers.delete(h);
  }

  close(): void {
    this._closed = true;
    this.ws.close();
  }
}
