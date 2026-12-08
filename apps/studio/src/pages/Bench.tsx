import { useRef, useState, type FormEvent } from "react";
import { runBench, type BenchResult } from "@nexus-engine/sdk";
import { useSession } from "../session";
import { Card, ErrorBox, Stat } from "../ui";

const TARGETS = {
  health: { label: "GET /health (public, includes a DB query)", path: "/health", auth: false },
  projects: { label: "GET /api/v1/projects (authenticated)", path: "/api/v1/projects?limit=20", auth: true },
  me: { label: "GET /api/v1/auth/me (authenticated)", path: "/api/v1/auth/me", auth: true },
} as const;

/** NEXUS Bench: a real load test from this browser against the connected API. */
export function Bench() {
  const { client } = useSession();
  const [target, setTarget] = useState<keyof typeof TARGETS>("health");
  const [requests, setRequests] = useState(500);
  const [concurrency, setConcurrency] = useState(16);
  const [progress, setProgress] = useState<number | null>(null);
  const [results, setResults] = useState<(BenchResult & { target: string; at: string })[]>([]);
  const [error, setError] = useState<Error | null>(null);
  const abort = useRef<AbortController | null>(null);

  async function run(e: FormEvent) {
    e.preventDefault();
    const t = TARGETS[target];
    abort.current = new AbortController();
    setError(null);
    setProgress(0);
    try {
      const r = await runBench({
        url: client.baseUrl + t.path,
        headers: t.auth ? { authorization: `Bearer ${client.getToken()}` } : {},
        requests,
        concurrency,
        signal: abort.current.signal,
        onProgress: (d, total) => setProgress(Math.round((d / total) * 100)),
      });
      setResults((rs) => [{ ...r, target, at: new Date().toLocaleTimeString() }, ...rs].slice(0, 10));
    } catch (err) {
      setError(err as Error);
    } finally {
      setProgress(null);
    }
  }

  const last = results[0];
  return (
    <>
      <Card title="Run a benchmark">
        <form className="inline-form" onSubmit={run}>
          <label className="grow">Target
            <select value={target} onChange={(e) => setTarget(e.target.value as keyof typeof TARGETS)}>
              {Object.entries(TARGETS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            </select>
          </label>
          <label>Requests<input type="number" min={1} max={5000} value={requests} onChange={(e) => setRequests(Number(e.target.value))} /></label>
          <label>Concurrency<input type="number" min={1} max={64} value={concurrency} onChange={(e) => setConcurrency(Number(e.target.value))} /></label>
          {progress === null ? <button className="btn primary">Run</button> : <button type="button" className="btn danger" onClick={() => abort.current?.abort()}>Stop ({progress}%)</button>}
        </form>
        <p className="muted small">Requests are sent from this browser, so results include network and browser overhead. Browsers cap parallel connections per host (about 6 for HTTP/1.1). For server capacity, use <code>nexus bench</code> close to the server.</p>
        <ErrorBox error={error} />
      </Card>
      {last && (
        <div className="grid stats">
          <Stat label="Throughput" value={`${last.requestsPerSecond.toFixed(0)} req/s`} hint={`${last.requests} requests in ${(last.durationMs / 1000).toFixed(2)}s`} />
          <Stat label="Success" value={`${last.ok}/${last.requests}`} tone={last.failed ? "bad" : "ok"} hint={`statuses ${JSON.stringify(last.statuses)}`} />
          <Stat label="p50 / p95" value={`${last.latencyMs.p50} / ${last.latencyMs.p95} ms`} hint={`mean ${last.latencyMs.mean} ms`} />
          <Stat label="p99 / max" value={`${last.latencyMs.p99} / ${last.latencyMs.max} ms`} hint={`min ${last.latencyMs.min} ms`} />
        </div>
      )}
      {results.length > 0 && (
        <Card title="Runs this session">
          <table>
            <thead><tr><th>Time</th><th>Target</th><th className="num">Req</th><th className="num">Conc.</th><th className="num">req/s</th><th className="num">p50</th><th className="num">p95</th><th className="num">p99</th><th className="num">Failed</th></tr></thead>
            <tbody>
              {results.map((r, i) => (
                <tr key={i}>
                  <td className="muted">{r.at}</td><td><code>{r.target}</code></td><td className="num">{r.requests}</td><td className="num">{r.concurrency}</td>
                  <td className="num">{r.requestsPerSecond.toFixed(0)}</td><td className="num">{r.latencyMs.p50}</td><td className="num">{r.latencyMs.p95}</td><td className="num">{r.latencyMs.p99}</td>
                  <td className="num">{r.failed ? <span className="tag bad">{r.failed}</span> : 0}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </>
  );
}
