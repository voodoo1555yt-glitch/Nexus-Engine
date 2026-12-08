import { useState } from "react";
import { useSession } from "../session";
import { Card, ErrorBox, Loading, Stat, useAsync } from "../ui";

export function Auth() {
  const { client, guard, user, setUser } = useSession();
  const info = useAsync(() => guard(client.system.info()), []);
  const users = useAsync(() => (user?.role === "admin" ? guard(client.auth.listUsers()) : Promise.resolve(null)), [user?.role]);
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
          <li>Login and registration are rate-limited per client IP; failed logins are written to the activity log.</li>
        </ul>
        <button className="btn danger" onClick={logoutAll}>Sign out all sessions</button>
      </Card>
      {user?.role === "admin" && (
        <Card title="Users (admin)">
          <ErrorBox error={users.error} />
          {users.loading && !users.data ? <Loading /> : (
            <table>
              <thead><tr><th>Email</th><th>Name</th><th>Role</th><th>Joined</th></tr></thead>
              <tbody>
                {users.data?.map((u) => (
                  <tr key={u.id}><td>{u.email}</td><td>{u.display_name}</td><td><span className={`tag ${u.role === "admin" ? "ok" : ""}`}>{u.role}</span></td><td className="muted">{new Date(u.created_at).toLocaleDateString()}</td></tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      )}
    </>
  );
}
