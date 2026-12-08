import { useSession } from "../session";
import { Card, Dot, ErrorBox, Loading, Stat, fmtBytes, useAsync } from "../ui";

export function Database() {
  const { client, guard } = useSession();
  const db = useAsync(() => guard(client.system.database()), [], 10_000);
  const d = db.data;
  if (db.loading && !d) return <Loading />;
  return (
    <>
      <ErrorBox error={db.error} />
      {d && (
        <>
          <div className="grid stats">
            <Stat label="Connection" value={<><Dot ok={!db.error} /> {db.error ? "error" : "up"}</>} hint={`${d.latency_ms} ms query latency`} tone={db.error ? "bad" : "ok"} />
            <Stat label="PostgreSQL" value={d.server_version.split(" ")[0]} hint={`database "${d.database}"`} />
            <Stat label="Size on disk" value={fmtBytes(d.size_bytes)} />
            <Stat label="Pool" value={`${d.pool.size - d.pool.idle} / ${d.pool.max}`} hint={`${d.pool.size} open, ${d.pool.idle} idle`} />
          </div>
          <div className="grid two">
            <Card title={d.tables.scope === "server" ? "Tables (server-wide)" : "Your data (server-wide counts are admin-only)"}>
              <table>
                <thead><tr><th>Table</th><th className="num">Rows</th></tr></thead>
                <tbody>
                  {Object.entries(d.tables).filter(([k, v]) => k !== "scope" && v !== null).map(([k, v]) => (
                    <tr key={k}><td><code>{k}</code></td><td className="num">{v}</td></tr>
                  ))}
                </tbody>
              </table>
            </Card>
            <Card title="Migrations">
              <table>
                <thead><tr><th>Version</th><th>Description</th><th>Applied</th><th>Status</th></tr></thead>
                <tbody>
                  {d.migrations.map((m) => (
                    <tr key={m.version}>
                      <td>{m.version}</td><td>{m.description}</td>
                      <td className="muted">{new Date(m.installed_on).toLocaleString()}</td>
                      <td>{m.success ? <span className="tag ok">applied</span> : <span className="tag bad">failed</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          </div>
        </>
      )}
    </>
  );
}
