import { useState } from "react";
import { useSession } from "../session";
import { Card, ErrorBox, Loading, useAsync } from "../ui";

export function ActivityPage() {
  const { client, guard, user } = useSession();
  const [limit, setLimit] = useState(50);
  const [filter, setFilter] = useState("");
  const act = useAsync(() => guard(client.system.activity(limit)), [limit], 10_000);
  const rows = (act.data ?? []).filter((a) => !filter || a.action.includes(filter) || (a.target ?? "").includes(filter) || (a.user_email ?? "").includes(filter));
  return (
    <Card
      title={user?.role === "admin" ? "All activity (admin)" : "Your activity"}
      actions={
        <>
          <input className="search" placeholder="Filter…" value={filter} onChange={(e) => setFilter(e.target.value)} />
          <select value={limit} onChange={(e) => setLimit(Number(e.target.value))}>
            {[25, 50, 100, 200].map((n) => <option key={n} value={n}>Last {n}</option>)}
          </select>
          <button className="btn ghost small" onClick={act.reload}>Refresh</button>
        </>
      }
    >
      <ErrorBox error={act.error} />
      {act.loading && !act.data && <Loading />}
      {act.data && rows.length === 0 && <p className="muted">No matching activity.</p>}
      {rows.length > 0 && (
        <table>
          <thead><tr><th>Time</th><th>Action</th><th>Target</th><th>User</th><th>Details</th></tr></thead>
          <tbody>
            {rows.map((a) => (
              <tr key={a.id}>
                <td className="muted nowrap">{new Date(a.created_at).toLocaleString()}</td>
                <td><span className={`tag ${a.action.includes("failed") ? "bad" : ""}`}>{a.action}</span></td>
                <td>{a.target ? <code>{a.target}</code> : "—"}</td>
                <td>{a.user_email ?? <span className="muted">anonymous</span>}</td>
                <td className="muted small"><code>{Object.keys(a.metadata).length ? JSON.stringify(a.metadata) : ""}</code></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
}
