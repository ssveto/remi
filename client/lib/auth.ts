import type {
  MatchHistoryEntry,
  LeaderboardEntry,
} from "../../shared/types/player.types";

const serverUrl = (): string =>
  import.meta.env?.VITE_SERVER_URL ||
  (globalThis as { window?: Window }).window?.location?.origin ||
  "";

function getAccessToken(): string | null {
  return localStorage.getItem("accessToken");
}

export function setAccessToken(token: string): void {
  localStorage.setItem("accessToken", token);
}

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  try {
    const payloadBase64 = token.split(".")[1];
    if (!payloadBase64) return null;
    const base64 = payloadBase64.replace(/-/g, "+").replace(/_/g, "/");
    const json = atob(base64);
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function getJwtExpiry(token: string): number | null {
  const payload = decodeJwtPayload(token);
  return typeof payload?.exp === "number" ? payload.exp : null;
}

/**
 * Best-effort synchronous avatar URL for the signed-in player.
 *
 * Reads the `avatarUrl` claim from the stored access token (re-signed by the
 * server on login/upload/delete), falling back to the value cached by the
 * settings screen. Used by scenes that render the player icon before an async
 * `/api/auth/me` fetch would resolve.
 */
export function getCachedAvatarUrl(): string | undefined {
  const token = getAccessToken();
  const payload = token ? decodeJwtPayload(token) : null;
  const claim = payload?.avatarUrl;
  if (typeof claim === "string" && claim) return claim;
  return localStorage.getItem("remi.avatarUrl") ?? undefined;
}

function authHeaders(isStateChange: boolean): Record<string, string> {
  const headers: Record<string, string> = {};
  const tok = getAccessToken();
  if (tok) headers["Authorization"] = `Bearer ${tok}`;
  // CSRF guard requires this on all state-changing requests under /api
  if (isStateChange) headers["X-Requested-With"] = "XMLHttpRequest";
  return headers;
}

let activeRefreshPromise: Promise<string | null> | null = null;

export async function refreshAccessToken(): Promise<string | null> {
  if (activeRefreshPromise) return activeRefreshPromise;

  activeRefreshPromise = (async () => {
    try {
      const res = await fetch(`${serverUrl()}/api/auth/refresh`, {
        method: "POST",
        credentials: "include",
        headers: { "X-Requested-With": "XMLHttpRequest" }, // CSRF guard
      });
      if (!res.ok) {
        // refresh token invalid/expired — drop the stale access token
        localStorage.removeItem("accessToken");
        return null;
      }
      const data = (await res.json()) as { accessToken: string };
      setAccessToken(data.accessToken);
      return data.accessToken;
    } catch {
      localStorage.removeItem("accessToken");
      return null;
    } finally {
      activeRefreshPromise = null;
    }
  })();

  return activeRefreshPromise;
}

// The single fetch wrapper every endpoint in this file should use.
export async function authFetch(
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const stateChange = ["POST", "PUT", "PATCH", "DELETE"].includes(
    (init.method ?? "GET").toUpperCase(),
  );
  const headers = new Headers(init.headers);
  for (const [k, v] of Object.entries(authHeaders(stateChange))) {
    headers.set(k, v);
  }
  // never let the browser cache credentials-bearing responses
  let res = await fetch(`${serverUrl()}${path}`, {
    ...init,
    credentials: "include",
    headers,
  });

  // one-shot retry on 401
  if (res.status === 401) {
    const newTok = await refreshAccessToken();
    if (newTok) {
      headers.set("Authorization", `Bearer ${newTok}`);
      res = await fetch(`${serverUrl()}${path}`, {
        ...init,
        credentials: "include",
        headers,
      });
    }
  }
  return res;
}

export function signInWithGoogle(): void {
  window.location.href = `${serverUrl()}/api/auth/google`;
}

export async function fetchCurrentUser(): Promise<{
  playerId: string;
  accountId: string;
  displayName: string;
  avatarUrl?: string;
} | null> {
  try {
    const res = await authFetch("/api/auth/me");
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export async function fetchMyMatches(): Promise<MatchHistoryEntry[]> {
  const res = await authFetch("/api/players/me/matches");
  if (!res.ok) return [];
  const data = await res.json();
  return data.matches as MatchHistoryEntry[];
}

export async function signOut(): Promise<void> {
  try {
    await authFetch("/api/auth/logout", { method: "POST" });
  } finally {
    localStorage.removeItem("accessToken");
    localStorage.removeItem("remi.avatarUrl");
    activeRefreshPromise = null;
  }
}

export async function updateDisplayName(name: string): Promise<{
  playerId: string;
  accountId: string;
  displayName: string;
} | null> {
  const res = await authFetch("/api/players/me/display-name", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ displayName: name }),
  });
  if (!res.ok) return null;
  const data = await res.json();
  // The server re-signs the access token with the new displayName claim.
  // Persist it, otherwise /auth/me and the socket handshake keep the stale
  // name until the token is refreshed (i.e. after a full re-login).
  if (data.accessToken) setAccessToken(data.accessToken);
  return data;
}

export async function uploadAvatar(
  blob: Blob,
): Promise<{ avatarUrl: string } | null> {
  const formData = new FormData();
  formData.append("avatar", blob, "avatar.webp");

  const res = await authFetch("/api/players/me/avatar", {
    method: "POST",
    body: formData,
  });
  if (!res.ok) return null;
  const data = await res.json();
  // Server re-signs the token with the new avatarUrl claim; persist it so a
  // later socket handshake doesn't fall back to the stale avatar on reconnect.
  if (data.accessToken) setAccessToken(data.accessToken);
  return data;
}

export async function deleteAvatar(): Promise<boolean> {
  const res = await authFetch("/api/players/me/avatar", {
    method: "DELETE",
  });
  if (!res.ok) return false;
  const data = await res.json().catch(() => null);
  if (data?.accessToken) setAccessToken(data.accessToken);
  return true;
}

export async function fetchChatWheel(): Promise<string[]> {
  try {
    const res = await authFetch("/api/players/me/chat-wheel");
    if (!res.ok) return [];
    const data = await res.json();
    return data.messages ?? [];
  } catch {
    return [];
  }
}

export async function saveChatWheel(messages: string[]): Promise<string[]> {
  const res = await authFetch("/api/players/me/chat-wheel", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages }),
  });
  if (!res.ok) return [];
  const data = await res.json();
  return data.messages ?? [];
}

export async function fetchLeaderboard(
  metric: "wins" | "elo" = "wins",
): Promise<LeaderboardEntry[]> {
  try {
    const res = await authFetch(`/api/leaderboard?metric=${metric}&limit=50`);
    if (!res.ok) return [];
    const data = await res.json();
    return data.entries ?? [];
  } catch {
    return [];
  }
}

export async function fetchMyStats(): Promise<{
  displayName: string;
  wins: number;
  games: number;
  winRate: number;
  elo: number;
} | null> {
  try {
    const res = await authFetch("/api/players/me/stats");
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}
