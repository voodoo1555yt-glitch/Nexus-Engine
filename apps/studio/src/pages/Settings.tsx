import { useState, type FormEvent } from "react";
import { useSession, getApiUrl, setApiUrl } from "../session";
import { Card, ErrorBox, useAsync } from "../ui";

export function Settings() {
  const { client, guard } = useSession();
  const info = useAsync(() => guard(client.system.info()), []);
  const [url, setUrl] = useState(getApiUrl());
  const [cur, setCur] = useState("");
  const [next, setNext] = useState("");
  const [confirmPw, setConfirmPw] = useState("");
  const [pwError, setPwError] = useState<Error | null>(null);
  const [pwOk, setPwOk] = useState(false);

  function saveUrl(e: FormEvent) {
    e.preventDefault();
    try {
      const u = new URL(url);
      if (!/^https?:$/.test(u.protocol)) throw new Error("must be http(s)");
      setApiUrl(u.origin === window.location.origin ? null : u.origin);
      window.location.reload();
    } catch (err) {
      alert(`Invalid URL: ${(err as Error).message}`);
    }
  }

  async function changePassword(e: FormEvent) {
    e.preventDefault();
    setPwOk(false);
    if (next !== confirmPw) {
      setPwError(new Error("new passwords do not match"));
      return;
    }
    try {
      await guard(client.auth.changePassword({ current_password: cur, new_password: next }));
      setPwError(null);
      setPwOk(true);
      setCur(""); setNext(""); setConfirmPw("");
    } catch (err) {
      setPwError(err as Error);
    }
  }

  return (
    <div className="grid two">
      <Card title="API connection">
        <form onSubmit={saveUrl} className="stack">
          <label>NEXUS Core URL<input value={url} onChange={(e) => setUrl(e.target.value)} /></label>
          <p className="muted small">Stored in this browser only. A different origin must be listed in the server's <code>NEXUS_CORS_ORIGINS</code>.</p>
          <div><button className="btn primary">Save & reload</button></div>
        </form>
      </Card>
      <Card title="Change password">
        <form onSubmit={changePassword} className="stack">
          <label>Current password<input type="password" autoComplete="current-password" required value={cur} onChange={(e) => setCur(e.target.value)} /></label>
          <label>New password<input type="password" autoComplete="new-password" required minLength={10} value={next} onChange={(e) => setNext(e.target.value)} /></label>
          <label>Confirm new password<input type="password" autoComplete="new-password" required value={confirmPw} onChange={(e) => setConfirmPw(e.target.value)} /></label>
          <ErrorBox error={pwError} />
          {pwOk && <div className="ok-box">Password changed. Your other sessions were signed out.</div>}
          <div><button className="btn primary">Change password</button></div>
        </form>
      </Card>
      <Card title="Server configuration (read-only)">
        <ErrorBox error={info.error} />
        {info.data && (
          <table>
            <tbody>
              <tr><td>Version</td><td><code>{info.data.version}</code></td></tr>
              <tr><td>Token TTL</td><td>{info.data.token_ttl_hours} hours</td></tr>
              <tr><td>Self-registration</td><td>{info.data.allow_registration ? "enabled" : "disabled"}</td></tr>
              <tr><td>Auth rate limit</td><td>{info.data.auth_rate_limit_per_minute} / minute / IP</td></tr>
              <tr><td>CORS origins</td><td>{info.data.cors_origins.length ? info.data.cors_origins.map((o) => <code key={o}>{o} </code>) : <span className="muted">none (same-origin only)</span>}</td></tr>
              <tr><td>Serving Studio</td><td>{info.data.serving_studio ? "yes" : "no"}</td></tr>
              <tr><td>Trust proxy (X-Forwarded-For)</td><td>{info.data.trust_proxy ? "yes" : "no"}</td></tr>
              <tr><td>Prometheus metrics</td><td>{info.data.metrics_enabled ? <a href="/metrics" target="_blank" rel="noreferrer">/metrics</a> : "disabled"}</td></tr>
              <tr><td>OpenAPI</td><td><a href="/api/v1/openapi.json" target="_blank" rel="noreferrer">/api/v1/openapi.json</a></td></tr>
              {info.data.bind && <tr><td>Bind address</td><td><code>{info.data.bind}</code></td></tr>}
            </tbody>
          </table>
        )}
        <p className="muted small">Configured via environment variables on the server; see <code>.env.example</code>.</p>
      </Card>
    </div>
  );
}
