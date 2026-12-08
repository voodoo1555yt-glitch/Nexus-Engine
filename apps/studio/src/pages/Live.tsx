import { useEffect, useRef, useState, type FormEvent } from "react";
import type { LiveConnection, LiveMember, LiveMessage } from "@nexus-engine/sdk";
import { useSession } from "../session";
import { Card, Dot, ErrorBox, Stat, useAsync } from "../ui";
import { ProjectPicker } from "./ProjectPicker";

interface LogLine { id: number; at: string; msg: LiveMessage }

/** NEXUS Live console: a real WebSocket connection to the selected project's channel. */
export function Live() {
  const { client, guard } = useSession();
  const [projectId, setProjectId] = useState("");
  const [conn, setConn] = useState<LiveConnection | null>(null);
  const [status, setStatus] = useState<"connecting" | "open" | "closed">("connecting");
  const [presence, setPresence] = useState<LiveMember[]>([]);
  const [log, setLog] = useState<LogLine[]>([]);
  const [error, setError] = useState<Error | null>(null);
  const [rtt, setRtt] = useState<number | null>(null);
  const [event, setEvent] = useState("chat:message");
  const [data, setData] = useState('{"text":"hello from Studio"}');
  const seq = useRef(0);
  const stats = useAsync(() => guard(client.system.liveStats()), [conn, presence.length], 5000);

  useEffect(() => {
    let c: LiveConnection | null = null;
    let cancelled = false;
    setStatus("connecting");
    client.live
      .connect()
      .then((lc) => {
        if (cancelled) return lc.close();
        c = lc;
        setConn(lc);
        setStatus("open");
        lc.onClose(() => setStatus("closed"));
        lc.onMessage((msg) => {
          if (msg.type === "presence") {
            setPresence((p) => (msg.action === "joined" ? [...p.filter((m) => m.connection_id !== msg.member.connection_id), msg.member] : p.filter((m) => m.connection_id !== msg.member.connection_id)));
          }
          setLog((l) => [{ id: ++seq.current, at: new Date().toLocaleTimeString(), msg }, ...l].slice(0, 200));
        });
      })
      .catch((e) => { setError(e); setStatus("closed"); });
    return () => { cancelled = true; c?.close(); };
  }, [client]);

  useEffect(() => {
    if (!conn || !projectId || status !== "open") return;
    setPresence([]);
    let active = true;
    conn.subscribe(projectId).then((p) => active && setPresence(p)).catch(setError);
    return () => {
      active = false;
      if (!conn.closed) conn.unsubscribe(projectId).catch(() => {});
    };
  }, [conn, projectId, status]);

  function publish(e: FormEvent) {
    e.preventDefault();
    if (!conn) return;
    try {
      conn.publish(projectId, event, data.trim() ? JSON.parse(data) : null);
      setError(null);
    } catch (err) {
      setError(err instanceof SyntaxError ? new Error(`data is not valid JSON: ${err.message}`) : (err as Error));
    }
  }

  return (
    <>
      <div className="grid stats">
        <Stat label="Connection" value={<><Dot ok={status === "open" ? true : status === "closed" ? false : null} /> {status}</>} tone={status === "open" ? "ok" : status === "closed" ? "bad" : undefined} hint={conn ? `id ${conn.connectionId.slice(0, 8)}` : undefined} />
        <Stat label="Present in channel" value={presence.length} hint={presence.map((p) => p.display_name).join(", ") || "—"} />
        <Stat label="Server connections" value={stats.data?.connections ?? "…"} hint={stats.data ? `${stats.data.channels} active channel(s)` : undefined} />
        <Stat label="Round-trip" value={rtt === null ? "—" : `${rtt} ms`} hint={<button className="btn ghost small" disabled={!conn || status !== "open"} onClick={async () => setRtt(await conn!.ping())}>Ping</button>} />
      </div>
      <ErrorBox error={error} />
      <Card title="Publish to channel" actions={<ProjectPicker value={projectId} onChange={setProjectId} />}>
        <form className="inline-form" onSubmit={publish}>
          <label>Event<input value={event} onChange={(e) => setEvent(e.target.value)} pattern="[a-z0-9._:\-]{1,64}" required /></label>
          <label className="grow">Data (JSON)<input value={data} onChange={(e) => setData(e.target.value)} /></label>
          <button className="btn primary" disabled={!conn || status !== "open" || !projectId}>Publish</button>
        </form>
        <p className="muted small">Everyone subscribed to this project receives the event, including you. Open Studio in a second tab to see presence and fan-out. Game servers can publish with a project API key: <code>POST /api/v1/key/events</code>.</p>
      </Card>
      <Card title="Channel log" actions={<button className="btn ghost small" onClick={() => setLog([])}>Clear</button>}>
        {log.length === 0 && <p className="muted">Waiting for messages…</p>}
        <ul className="feed mono">
          {log.map(({ id, at, msg }) => (
            <li key={id}>
              <span className="muted small">{at}</span>{" "}
              <span className={`tag ${msg.type === "error" ? "bad" : msg.type === "event" ? "ok" : ""}`}>{msg.type === "event" ? msg.event : msg.type}</span>{" "}
              <code>{JSON.stringify(msg.type === "event" ? { data: msg.data, from: msg.from.kind } : msg.type === "presence" ? { [msg.action]: msg.member.display_name } : msg.type === "error" ? { code: msg.code, message: msg.message } : msg.type === "subscribed" ? { presence: msg.presence.length } : {})}</code>
            </li>
          ))}
        </ul>
      </Card>
    </>
  );
}
