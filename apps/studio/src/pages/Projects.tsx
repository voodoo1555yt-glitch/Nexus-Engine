import { useState, type FormEvent } from "react";
import type { Project } from "@nexus-engine/sdk";
import { useSession } from "../session";
import { Card, ErrorBox, Loading, timeAgo, useAsync } from "../ui";

export function Projects() {
  const { client, guard, user } = useSession();
  const [q, setQ] = useState("");
  const [offset, setOffset] = useState(0);
  const limit = 20;
  const list = useAsync(() => guard(client.projects.list({ q: q || undefined, limit, offset })), [q, offset]);
  const [editing, setEditing] = useState<Project | null>(null);
  const [actionError, setActionError] = useState<Error | null>(null);

  async function remove(p: Project) {
    if (!confirm(`Delete project "${p.name}"? This cannot be undone.`)) return;
    try {
      await guard(client.projects.delete(p.id));
      setActionError(null);
      list.reload();
    } catch (e) {
      setActionError(e as Error);
    }
  }

  return (
    <>
      <CreateProject onCreated={list.reload} />
      <Card
        title={`Projects ${list.data ? `(${list.data.total})` : ""}`}
        actions={<input className="search" placeholder="Search name or slug…" value={q} onChange={(e) => { setQ(e.target.value); setOffset(0); }} />}
      >
        {user?.role === "admin" && <p className="muted small">As an admin you see every user's projects.</p>}
        <ErrorBox error={list.error ?? actionError} />
        {list.loading && !list.data && <Loading />}
        {list.data?.data.length === 0 && <p className="muted">{q ? "No projects match your search." : "No projects yet. Create your first one above."}</p>}
        {!!list.data?.data.length && (
          <table>
            <thead><tr><th>Name</th><th>Slug</th><th>Description</th><th>Updated</th><th /></tr></thead>
            <tbody>
              {list.data.data.map((p) =>
                editing?.id === p.id ? (
                  <EditRow key={p.id} project={p} onDone={() => { setEditing(null); list.reload(); }} />
                ) : (
                  <tr key={p.id}>
                    <td><strong>{p.name}</strong>{p.owner_id !== user?.id && <span className="tag subtle">other owner</span>}</td>
                    <td><code>{p.slug}</code></td>
                    <td className="muted clip">{p.description || "—"}</td>
                    <td className="muted">{timeAgo(p.updated_at)}</td>
                    <td className="row-actions">
                      <button className="btn ghost small" onClick={() => setEditing(p)}>Edit</button>
                      <button className="btn danger small" onClick={() => remove(p)}>Delete</button>
                    </td>
                  </tr>
                ),
              )}
            </tbody>
          </table>
        )}
        {list.data && list.data.total > limit && (
          <div className="pager">
            <button className="btn ghost small" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - limit))}>← Prev</button>
            <span className="muted small">{offset + 1}–{Math.min(offset + limit, list.data.total)} of {list.data.total}</span>
            <button className="btn ghost small" disabled={offset + limit >= list.data.total} onClick={() => setOffset(offset + limit)}>Next →</button>
          </div>
        )}
      </Card>
    </>
  );
}

function CreateProject({ onCreated }: { onCreated: () => void }) {
  const { client, guard } = useSession();
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState<Error | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await guard(client.projects.create({ name, slug: slug || undefined, description: description || undefined }));
      setName(""); setSlug(""); setDescription(""); setError(null);
      onCreated();
    } catch (err) {
      setError(err as Error);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="New project">
      <form className="inline-form" onSubmit={submit}>
        <label>Name<input required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} placeholder="Arena Shooter" /></label>
        <label><span>Slug <span className="muted small">(optional)</span></span><input value={slug} onChange={(e) => setSlug(e.target.value)} placeholder="arena-shooter" pattern="[a-z0-9-]{2,63}" /></label>
        <label className="grow">Description<input maxLength={1000} value={description} onChange={(e) => setDescription(e.target.value)} /></label>
        <button className="btn primary" disabled={busy}>{busy ? "Creating…" : "Create"}</button>
      </form>
      <ErrorBox error={error} />
    </Card>
  );
}

function EditRow({ project, onDone }: { project: Project; onDone: () => void }) {
  const { client, guard } = useSession();
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description);
  const [error, setError] = useState<Error | null>(null);
  async function save() {
    try {
      await guard(client.projects.update(project.id, { name, description }));
      onDone();
    } catch (e) {
      setError(e as Error);
    }
  }
  return (
    <tr className="editing">
      <td><input value={name} maxLength={100} onChange={(e) => setName(e.target.value)} /></td>
      <td><code>{project.slug}</code></td>
      <td><input value={description} maxLength={1000} onChange={(e) => setDescription(e.target.value)} /><ErrorBox error={error} /></td>
      <td />
      <td className="row-actions">
        <button className="btn primary small" onClick={save}>Save</button>
        <button className="btn ghost small" onClick={onDone}>Cancel</button>
      </td>
    </tr>
  );
}
