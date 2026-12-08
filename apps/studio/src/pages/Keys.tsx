import { useState, type FormEvent } from "react";
import type { CreatedApiKey } from "@nexus-engine/sdk";
import { useSession } from "../session";
import { Card, ErrorBox, Loading, timeAgo, useAsync } from "../ui";
import { ProjectPicker } from "./ProjectPicker";

export function Keys() {
  const { client, guard } = useSession();
  const [projectId, setProjectId] = useState("");
  const keys = useAsync(() => (projectId ? guard(client.keys.list(projectId)) : Promise.resolve(null)), [projectId]);
  const [name, setName] = useState("");
  const [created, setCreated] = useState<CreatedApiKey | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  async function create(e: FormEvent) {
    e.preventDefault();
    try {
      const k = await guard(client.keys.create(projectId, name));
      setCreated(k);
      setCopied(false);
      setName("");
      setError(null);
      keys.reload();
    } catch (err) {
      setError(err as Error);
    }
  }

  async function revoke(id: string, keyName: string) {
    if (!confirm(`Revoke key "${keyName}"? Anything using it stops working immediately.`)) return;
    try {
      await guard(client.keys.revoke(projectId, id));
      keys.reload();
    } catch (err) {
      setError(err as Error);
    }
  }

  return (
    <>
      <Card title="Create an API key" actions={<ProjectPicker value={projectId} onChange={(id) => { setProjectId(id); setCreated(null); }} />}>
        <form className="inline-form" onSubmit={create}>
          <label className="grow">Name<input required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="production game server" /></label>
          <button className="btn primary" disabled={!projectId}>Create key</button>
        </form>
        <ErrorBox error={error} />
        {created && (
          <div className="ok-box">
            <div><strong>Key created.</strong> Copy it now: it is shown only once and is stored hashed on the server.</div>
            <div className="secret">
              <code data-testid="new-key">{created.key}</code>
              <button className="btn ghost small" onClick={async () => { await navigator.clipboard.writeText(created.key); setCopied(true); }}>{copied ? "Copied" : "Copy"}</button>
            </div>
          </div>
        )}
        <p className="muted small">Keys are scoped to one project. A server uses one as <code>Authorization: Bearer nxk_…</code> to read <code>GET /api/v1/key/project</code> and broadcast Live events with <code>POST /api/v1/key/events</code>.</p>
      </Card>
      <Card title="Keys">
        <ErrorBox error={keys.error} />
        {keys.loading && !keys.data && projectId && <Loading />}
        {keys.data?.length === 0 && <p className="muted">No keys for this project yet.</p>}
        {!!keys.data?.length && (
          <table>
            <thead><tr><th>Name</th><th>Prefix</th><th>Created</th><th>Last used</th><th>Status</th><th /></tr></thead>
            <tbody>
              {keys.data.map((k) => (
                <tr key={k.id}>
                  <td><strong>{k.name}</strong></td>
                  <td><code>{k.key_prefix}…</code></td>
                  <td className="muted">{timeAgo(k.created_at)}</td>
                  <td className="muted">{k.last_used_at ? timeAgo(k.last_used_at) : "never"}</td>
                  <td>{k.revoked_at ? <span className="tag bad">revoked</span> : <span className="tag ok">active</span>}</td>
                  <td className="row-actions">{!k.revoked_at && <button className="btn danger small" onClick={() => revoke(k.id, k.name)}>Revoke</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
