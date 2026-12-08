import { useEffect, useState } from "react";
import type { Health } from "@nexus-engine/sdk";
import { useSession } from "../session";
import { Card, Dot, ErrorBox, Stat, fmtDuration } from "../ui";

interface Sample { at: number; ok: boolean; rtt: number; dbMs?: number }

const ENDPOINTS: [string, string, string][] = [
  ["GET", "/health", "public"],
  ["POST", "/api/v1/auth/register", "public, rate-limited"],
  ["POST", "/api/v1/auth/login", "public, rate-limited"],
  ["POST", "/api/v1/auth/logout", "bearer"],
  ["POST", "/api/v1/auth/logout-all", "bearer"],
  ["GET", "/api/v1/auth/me", "bearer"],
  ["POST", "/api/v1/auth/password", "bearer"],
  ["GET/POST", "/api/v1/projects", "bearer"],
  ["GET/PATCH/DELETE", "/api/v1/projects/{id}", "bearer, owner or admin"],
  ["GET", "/api/v1/activity", "bearer"],
  ["GET", "/api/v1/users", "bearer, admin"],
  ["PATCH/DELETE", "/api/v1/users/{id}", "bearer, admin"],
  ["GET/POST", "/api/v1/projects/{id}/keys", "bearer, owner or admin"],
  ["DELETE", "/api/v1/projects/{id}/keys/{key_id}", "bearer, owner or admin"],
  ["GET", "/api/v1/key/project", "project API key"],
  ["POST", "/api/v1/key/events", "project API key"],
  ["WS", "/api/v1/live", "token in first frame"],
  ["GET", "/api/v1/live/stats", "bearer"],
  ["GET", "/metrics", "public (NEXUS_METRICS)"],
  ["GET", "/api/v1/openapi.json", "public"],
  ["GET", "/api/v1/system/database", "bearer"],
  ["GET", "/api/v1/system/info", "bearer"],
];

/** Live health probe: measures real round-trip times from this browser every 5s. */
export function ApiStatus() {
  const { client } = useSession();
  const [samples, setSamples] = useState<Sample[]>([]);
  const [last, setLast] = useState<Health | null>(null);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    let alive = true;
    const probe = async () => {
      const t0 = performance.now();
      try {
        const h = await client.system.health();
        if (!alive) return;
        setLast(h);
        setError(null);
        setSamples((s) => [...s.slice(-59), { at: Date.now(), ok: h.status === "ok", rtt: performance.now() - t0, dbMs: h.database.latency_ms }]);
      } catch (e) {
        if (!alive) return;
        setError(e as Error);
        setSamples((s) => [...s.slice(-59), { at: Date.now(), ok: false, rtt: performance.now() - t0 }]);
      }
    };
    probe();
    const t = setInterval(probe, 5000);
    return () => { alive = false; clearInterval(t); };
  }, [client]);

  const okRate = samples.length ? (samples.filter((s) => s.ok).length / samples.length) * 100 : null;
  const avg = samples.length ? samples.reduce((a, s) => a + s.rtt, 0) / samples.length : null;
  const max = Math.max(1, ...samples.map((s) => s.rtt));

  return (
    <>
      <div className="grid stats">
        <Stat label="Status" value={<><Dot ok={error ? false : last ? last.status === "ok" : null} /> {error ? "unreachable" : last?.status ?? "…"}</>} tone={error || (last && last.status !== "ok") ? "bad" : "ok"} hint={client.baseUrl} />
        <Stat label="Success rate" value={okRate === null ? "…" : `${okRate.toFixed(0)}%`} hint={`${samples.length} probes this session`} />
        <Stat label="Avg round-trip" value={avg === null ? "…" : `${avg.toFixed(1)} ms`} hint="browser → API → DB → browser" />
        <Stat label="Uptime" value={last ? fmtDuration(last.uptime_seconds) : "…"} hint={last ? `version ${last.version}` : undefined} />
      </div>
      <ErrorBox error={error} />
      <Card title="Round-trip latency (last 60 probes, every 5s)">
        <div className="spark" role="img" aria-label="latency chart">
          {samples.map((s) => (
            <div key={s.at} className={`bar ${s.ok ? "" : "bad"}`} style={{ height: `${Math.max(4, (s.rtt / max) * 100)}%` }} title={`${new Date(s.at).toLocaleTimeString()} · ${s.rtt.toFixed(1)} ms${s.dbMs !== undefined ? ` · db ${s.dbMs} ms` : ""}`} />
          ))}
          {samples.length === 0 && <span className="muted">Collecting samples…</span>}
        </div>
      </Card>
      <Card title="Endpoints (NEXUS Core v1)">
        <table>
          <thead><tr><th>Method</th><th>Path</th><th>Access</th></tr></thead>
          <tbody>
            {ENDPOINTS.map(([m, p, a]) => (
              <tr key={m + p}><td><span className="tag">{m}</span></td><td><code>{p}</code></td><td className="muted">{a}</td></tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}
