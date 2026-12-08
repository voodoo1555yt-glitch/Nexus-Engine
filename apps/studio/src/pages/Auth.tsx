import { useState } from "react";
import { useSession } from "../session";
import { Card, ErrorBox, Loading, Stat, useAsync } from "../ui";

export function Auth() {
  const { client, guard, user, setUser } = useSession();
  const info = useAsync(() => guard(client.system.info()), []);
  const users = useAsync(() => (user?.role === "admin" ? guard(client.users.list()) : Promise.resolve(null)), [user?.role]);

  async function setRole(id: string, role: "admin" | "member") {
    try {
      await guard(client.users.setRole(id, role));
      setError(null);
      users.reload();
    } catch (e) {
      setError(e as Error);
    }
  }

  async function removeUser(id: string, email: string) {
    if (!confirm(`Delete ${email}? Their projects, API keys and sessions are deleted too.`)) return;
    try {
      await guard(client.users.delete(id));
      setError(null);
      users.reload();
    } catch (e) {
      setError(e as Error);
    }
  }
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<Error | null>(null);

  async function logoutAll() {
    if (!confirm("Sign out of every session, including this one?")) return;
    try {
      const r = await client.auth.logoutAll();
      setMsg(`Revoked ${r.revoked_sessions} session(s).`);
      setUser(null);
    } catch (e) {
      setError(e as Error);
    }
  }

  return (
    <>
      <div className="grid stats">
        <Stat label="Signed in as" value={user?.display_name ?? "…"} hint={user?.email} />
        <Stat label="Role" value={user?.role ?? "…"} hint={user?.role === "admin" ? "full access" : "own projects only"} />
        <Stat label="Token lifetime" value={info.data ? `${info.data.token_ttl_hours} h` : "…"} hint="opaque bearer token, SHA-256 hashed at rest" />
        <Stat label="Registration" value={info.data ? (info.data.allow_registration ? "open" : "closed") : "…"} hint={info.data ? `${info.data.auth_rate_limit_per_minute} auth requests / min / IP` : undefined} />
      </div>
      <ErrorBox error={info.error ?? error} />
      {msg && <div className="ok-box">{msg}</div>}
      <Card title="Security model">
        <ul className="bullets">
          <li>Passwords hashed with <strong>Argon2id</strong> (random salt per user); never stored or logged in plaintext.</li>
          <li>Tokens are 256-bit random values; only their SHA-256 hash is stored, so a database leak does not expose live sessions.</li>
          <li>Logout revokes the token server-side; changing your password revokes all other sessions.</li>
          <li>Members can only access their own projects (others' return 404); admins can access everything.</li>
          <li>Login and registration are rate-limited per client IP (honouring <code>X-Forwarded-For</code> only when <code>NEXUS_TRUST_PROXY</code> is set); failed logins are written to the activity log.</li>
          <li>Project API keys (<code>nxk_…</code>) are hashed at rest, shown once, scoped to one project and revocable.</li>
          <li>NEXUS Live connections authenticate in their first frame (tokens never appear in URLs) and are re-validated every 30s, so revoked sessions are disconnected.</li>
          <li>Every response carries a strict Content-Security-Policy and an <code>X-Request-Id</code> for tracing.</li>
        </ul>
        <button className="btn danger" onClick={logoutAll}>Sign out all sessions</button>
      </Card>
      {user?.role === "admin" && (
        <Card title="Users (admin)">
          <ErrorBox error={users.error} />
          {users.loading && !users.data ? <Loading /> : (
            <table>
              <thead><tr><th>Email</th><th>Name</th><th>Role</th><th>Joined</th><th /></tr></thead>
              <tbody>
                {users.data?.map((u) => (
                  <tr key={u.id}>
                    <td>{u.email}{u.id === user.id && <span className="tag subtle">you</span>}</td>
                    <td>{u.display_name}</td>
                    <td>
                      {u.id === user.id ? (
                        <span className="tag ok">{u.role}</span>
                      ) : (
                        <select value={u.role} aria-label={`Role of ${u.email}`} onChange={(e) => setRole(u.id, e.target.value as "admin" | "member")}>
                          <option value="member">member</option>
                          <option value="admin">admin</option>
                        </select>
                      )}
                    </td>
                    <td className="muted">{new Date(u.created_at).toLocaleDateString()}</td>
                    <td className="row-actions">{u.id !== user.id && <button className="btn danger small" onClick={() => removeUser(u.id, u.email)}>Delete</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      )}
    </>
  );
}
