import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { NexusClient, NexusError, type User } from "@nexus-engine/sdk";

const TOKEN_KEY = "nexus.token";
const API_KEY = "nexus.apiUrl";

/** API base URL: saved setting, else the origin Studio is served from. */
export function getApiUrl(): string {
  return localStorage.getItem(API_KEY) || window.location.origin;
}

export function setApiUrl(url: string | null): void {
  if (url) localStorage.setItem(API_KEY, url);
  else localStorage.removeItem(API_KEY);
}

interface Session {
  client: NexusClient;
  user: User | null;
  loading: boolean;
  setUser: (u: User | null) => void;
  signOut: () => Promise<void>;
  /** Wrap API calls so an expired token sends the user back to sign in. */
  guard: <T>(p: Promise<T>) => Promise<T>;
}

const Ctx = createContext<Session | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const client = useMemo(
    () =>
      new NexusClient({
        baseUrl: getApiUrl(),
        token: localStorage.getItem(TOKEN_KEY) ?? undefined,
        onTokenChange: (t) => (t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY)),
      }),
    [],
  );
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(!!client.getToken());

  useEffect(() => {
    if (!client.getToken()) return;
    client.auth
      .me()
      .then(setUser)
      .catch((e) => {
        if (e instanceof NexusError && e.isUnauthorized) client.setToken(null);
      })
      .finally(() => setLoading(false));
  }, [client]);

  const signOut = useCallback(async () => {
    try {
      await client.auth.logout();
    } catch {
      /* token already invalid */
    }
    setUser(null);
  }, [client]);

  const guard = useCallback(
    async <T,>(p: Promise<T>) => {
      try {
        return await p;
      } catch (e) {
        if (e instanceof NexusError && e.isUnauthorized) {
          client.setToken(null);
          setUser(null);
        }
        throw e;
      }
    },
    [client],
  );

  return <Ctx.Provider value={{ client, user, loading, setUser, signOut, guard }}>{children}</Ctx.Provider>;
}

export function useSession(): Session {
  const s = useContext(Ctx);
  if (!s) throw new Error("useSession outside SessionProvider");
  return s;
}
