/** NEXUS Bench: a small, dependency-free HTTP load generator used by the CLI and Studio. */

export interface BenchOptions {
  /** Absolute URL to request. */
  url: string;
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
  /** Total number of requests (1..100000). */
  requests: number;
  /** Concurrent in-flight requests (1..256). */
  concurrency: number;
  /** Per-request timeout (default 10s). */
  timeoutMs?: number;
  fetch?: typeof fetch;
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}

export interface BenchResult {
  url: string;
  requests: number;
  concurrency: number;
  ok: number;
  failed: number;
  /** HTTP status → count; network errors are reported as status 0. */
  statuses: Record<string, number>;
  durationMs: number;
  requestsPerSecond: number;
  latencyMs: { min: number; mean: number; p50: number; p90: number; p95: number; p99: number; max: number };
}

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[i];
}

const round = (n: number) => Math.round(n * 100) / 100;

export async function runBench(o: BenchOptions): Promise<BenchResult> {
  if (!Number.isInteger(o.requests) || o.requests < 1 || o.requests > 100_000) throw new RangeError("requests must be an integer in 1..100000");
  if (!Number.isInteger(o.concurrency) || o.concurrency < 1 || o.concurrency > 256) throw new RangeError("concurrency must be an integer in 1..256");
  const f = (o.fetch ?? globalThis.fetch).bind(globalThis);
  const now = () => (globalThis.performance ?? Date).now();
  const latencies: number[] = [];
  const statuses: Record<string, number> = {};
  let ok = 0;
  let issued = 0;
  let done = 0;
  const start = now();

  async function worker() {
    while (issued < o.requests && !o.signal?.aborted) {
      issued++;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), o.timeoutMs ?? 10_000);
      const t0 = now();
      let status = 0;
      try {
        const res = await f(o.url, { method: o.method ?? "GET", headers: o.headers, body: o.body, signal: ctrl.signal });
        await res.arrayBuffer();
        status = res.status;
      } catch {
        status = 0;
      } finally {
        clearTimeout(timer);
      }
      latencies.push(now() - t0);
      statuses[status] = (statuses[status] ?? 0) + 1;
      if (status >= 200 && status < 400) ok++;
      done++;
      o.onProgress?.(done, o.requests);
    }
  }

  await Promise.all(Array.from({ length: Math.min(o.concurrency, o.requests) }, worker));
  const durationMs = now() - start;
  const sorted = [...latencies].sort((a, b) => a - b);
  const mean = sorted.reduce((a, b) => a + b, 0) / (sorted.length || 1);
  return {
    url: o.url,
    requests: done,
    concurrency: o.concurrency,
    ok,
    failed: done - ok,
    statuses,
    durationMs: round(durationMs),
    requestsPerSecond: round(done / (durationMs / 1000 || 1)),
    latencyMs: {
      min: round(sorted[0] ?? 0),
      mean: round(mean),
      p50: round(percentile(sorted, 50)),
      p90: round(percentile(sorted, 90)),
      p95: round(percentile(sorted, 95)),
      p99: round(percentile(sorted, 99)),
      max: round(sorted[sorted.length - 1] ?? 0),
    },
  };
}
