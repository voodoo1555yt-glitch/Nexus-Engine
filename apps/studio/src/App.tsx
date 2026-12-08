import { useEffect, useState, type FormEvent } from "react";
import { NexusError } from "@nexus-engine/sdk";
import { useSession } from "./session";
import { ErrorBox } from "./ui";
import { Overview } from "./pages/Overview";
import { ApiStatus } from "./pages/ApiStatus";
import { Projects } from "./pages/Projects";
import { Database } from "./pages/Database";
import { Auth } from "./pages/Auth";
import { ActivityPage } from "./pages/Activity";
import { Settings } from "./pages/Settings";
import { Live } from "./pages/Live";
import { Keys } from "./pages/Keys";
import { Bench } from "./pages/Bench";

const PAGES = [
  { id: "overview", label: "Overview", icon: "◎", el: Overview },
  { id: "api", label: "API Status", icon: "⇄", el: ApiStatus },
  { id: "projects", label: "Projects", icon: "▦", el: Projects },
  { id: "live", label: "Live", icon: "⚡", el: Live },
  { id: "keys", label: "API Keys", icon: "⚷", el: Keys },
  { id: "database", label: "Database", icon: "⛁", el: Database },
  { id: "auth", label: "Authentication", icon: "⚿", el: Auth },
  { id: "activity", label: "Activity", icon: "≋", el: ActivityPage },
  { id: "bench", label: "Bench", icon: "◷", el: Bench },
  { id: "settings", label: "Settings", icon: "⚙", el: Settings },
] as const;

function useHashRoute(): [string, (id: string) => void] {
  const read = () => window.location.hash.replace(/^#\/?/, "") || "overview";
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const on = () => setRoute(read());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return [route, (id) => (window.location.hash = `/${id}`)];
}

export function App() {
  const { user, loading, signOut, client } = useSession();
  const [route, go] = useHashRoute();
  if (loading) return <div className="center muted">Connecting to {client.baseUrl}…</div>;
  if (!user) return <SignIn />;
  const page = PAGES.find((p) => p.id === route) ?? PAGES[0];
  const Page = page.el;
  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="logo">N</span> NEXUS <span className="brand-sub">Studio</span>
        </div>
        <nav>
          {PAGES.map((p) => (
            <a key={p.id} href={`#/${p.id}`} className={p.id === page.id ? "active" : ""} onClick={(e) => { e.preventDefault(); go(p.id); }}>
              <span className="nav-icon">{p.icon}</span>
              {p.label}
            </a>
          ))}
        </nav>
        <div className="sidebar-foot">
          <div className="who">
            <div>{user.display_name}</div>
            <div className="muted small">{user.email} · {user.role}</div>
          </div>
          <button className="btn ghost small" onClick={signOut}>Sign out</button>
        </div>
      </aside>
      <main className="content">
        <h1>{page.label}</h1>
        <Page key={page.id} />
      </main>
    </div>
  );
}

function SignIn() {
  const { client, setUser } = useSession();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<Error | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const s =
        mode === "login"
          ? await client.auth.login({ email, password })
          : await client.auth.register({ email, password, display_name: name || undefined });
      setUser(s.user);
    } catch (err) {
      setError(err as Error);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="center">
      <form className="card auth-card" onSubmit={submit}>
        <div className="brand big">
          <span className="logo">N</span> NEXUS <span className="brand-sub">Studio</span>
        </div>
        <p className="muted small">Connected to <code>{client.baseUrl}</code></p>
        <div className="tabs">
          <button type="button" className={mode === "login" ? "active" : ""} onClick={() => setMode("login")}>Sign in</button>
          <button type="button" className={mode === "register" ? "active" : ""} onClick={() => setMode("register")}>Create account</button>
        </div>
        {mode === "register" && (
          <label>Display name<input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} /></label>
        )}
        <label>Email<input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        <label>
          Password
          <input type="password" required autoComplete={mode === "login" ? "current-password" : "new-password"} minLength={mode === "register" ? 10 : 1} value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        {mode === "register" && <p className="muted small">At least 10 characters, with letters and a digit or symbol. The first account on a server becomes its admin.</p>}
        <ErrorBox error={error} />
        {error instanceof NexusError && error.code === "network_error" && (
          <p className="muted small">Is NEXUS Core running? Start it with <code>nexus dev</code>, or change the API URL in Settings after signing in.</p>
        )}
        <button className="btn primary" disabled={busy}>{busy ? "Please wait…" : mode === "login" ? "Sign in" : "Create account"}</button>
      </form>
    </div>
  );
}
