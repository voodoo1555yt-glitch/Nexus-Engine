import { useSession } from "../session";
import { Card, Dot, ErrorBox, Loading, Stat, fmtDuration, timeAgo, useAsync } from "../ui";

export function Overview() {
  const { client, guard } = useSession();
  const health = useAsync(() => client.system.health(), [], 10_000);
  const db = useAsync(() => guard(client.system.database()), [], 15_000);
  const activity = useAsync(() => guard(client.system.activity(8)), [], 15_000);
  const h = health.data;
  return (
    <>
      <div className="grid stats">
        <Stat
          label="API"
          value={<><Dot ok={health.error ? false : h ? h.status === "ok" : null} /> {health.error ? "unreachable" : h?.status ?? "…"}</>}
          hint={h ? `v${h.version} · up ${fmtDuration(h.uptime_seconds)}` : health.error?.message}
          tone={health.error || h?.status !== "ok" ? "bad" : "ok"}
        />
        <Stat
          label="Database"
          value={<><Dot ok={h ? h.database.status === "up" : null} /> {h?.database.status ?? "…"}</>}
          hint={h?.database.latency_ms !== undefined ? `${h.database.latency_ms} ms round-trip` : undefined}
          tone={h?.database.status === "up" ? "ok" : "bad"}
        />
        <Stat label="Projects" value={db.data?.tables.projects ?? "…"} hint="total on this server" />
        <Stat label="Users" value={db.data?.tables.users ?? "…"} hint={db.data ? `${db.data.tables.active_sessions} active sessions` : undefined} />
      </div>
      <ErrorBox error={db.error} />
      <Card title="Recent activity" actions={<a href="#/activity">View all →</a>}>
        {activity.loading && !activity.data ? <Loading /> : <ErrorBox error={activity.error} />}
        {activity.data?.length === 0 && <p className="muted">No activity yet.</p>}
        <ul className="feed">
          {activity.data?.map((a) => (
            <li key={a.id}>
              <span className="tag">{a.action}</span> {a.target && <code>{a.target}</code>}
              <span className="muted small right">{a.user_email ?? "anonymous"} · {timeAgo(a.created_at)}</span>
            </li>
          ))}
        </ul>
      </Card>
    </>
  );
}
