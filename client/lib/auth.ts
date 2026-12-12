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
    // `atob` returns one character per *byte*, so decode those bytes as UTF-8
    // explicitly. Without this, a display name with č/ć/š/ž/đ comes back as
    // mojibake and the menu/lobby shows the wrong name.
    const binary = atob(base64);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    const json = new TextDecoder().decode(bytes);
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

/**
 * Best-effort synchronous display name for the signed-in player.
 *
 * Reads the `displayName` claim from the stored access token (the server
 * re-signs it on login and on rename), falling back to the cached value. The
 * lobby needs the name the instant it opens: waiting for `/auth/me` meant a
 * quick click created the room as "Player".
 */
export function getCachedDisplayName(): string {
  const token = getAccessToken();
  const payload = token ? decodeJwtPayload(token) : null;
  const claim = payload?.displayName;
  if (typeof claim === "string" && claim) return claim;
  return localStorage.getItem("remi.displayName") ?? "";
}

/**
 * The stored access token's identity claims, when the token exists and has not
 * expired.
 *
 * Unlike the two helpers above, this never falls back to the localStorage
 * caches: it answers "is there a live session right now", which the menu needs
 * synchronously on its first frame so a player who is already logged in does
 * not see the signed-out corner avatar while `/auth/me` is in flight.
 */
export function getCachedSession(): {
  displayName: string;
  avatarUrl?: string;
} | null {
  const token = getAccessToken();
  if (!token) return null;
  const expiry = getJwtExpiry(token);
  if (expiry !== null && expiry * 1000 <= Date.now()) return null;

  const payload = decodeJwtPayload(token);
  const displayName =
    typeof payload?.displayName === "string" ? payload.displayName : "";
  if (!displayName) return null;

  const avatarClaim = payload?.avatarUrl;
  return {
    displayName,
    avatarUrl:
      typeof avatarClaim === "string" && avatarClaim ? avatarClaim : undefined,
  };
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

  // The token this attempt was started for. A failed refresh must only clear
  // the token it was trying to replace: a login can complete while a
  // pre-login refresh is still in flight, and deleting the fresh token would
  // silently sign the player back out.
  const startedWith = getAccessToken();

  activeRefreshPromise = (async () => {
    try {
      const res = await fetch(`${serverUrl()}/api/auth/refresh`, {
        method: "POST",
        credentials: "include",
        headers: { "X-Requested-With": "XMLHttpRequest" }, // CSRF guard
      });
      if (!res.ok) {
        // refresh token invalid/expired — drop the stale access token
        if (getAccessToken() === startedWith) {
          localStorage.removeItem("accessToken");
        }
        return null;
      }
      const data = (await res.json()) as { accessToken: string };
      setAccessToken(data.accessToken);
      return data.accessToken;
    } catch {
      if (getAccessToken() === startedWith) {
        localStorage.removeItem("accessToken");
      }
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

/**
 * Pick up the access token the OAuth callback leaves in the URL hash.
 *
 * The server redirects to `${FRONTEND}#accessToken=…` (see
 * `server/src/auth/routes.ts`). This used to run inside the Phaser
 * `PreloadScene`, which meant a Google sign-in only worked once the engine had
 * loaded — a real hazard now that the menu paints before the engine arrives,
 * and fatal for any future where the engine loads on demand.
 *
 * It lives here so it runs at boot, before anything asks who the player is.
 *
 * Returns the token it stored, or null when the URL carried none.
 */
export function consumeAccessTokenFromHash(): string | null {
  const hash = window.location.hash.slice(1);
  if (!hash) return null;

  const token = new URLSearchParams(hash).get("accessToken");
  if (!token) return null;

  setAccessToken(token);
  // Strip the token from the address bar so it cannot leak via history,
  // bookmarks or a Referer header. Keep the path and query string intact —
  // dropping the query would break any `?room=` style deep link.
  window.history.replaceState(
    {},
    "",
    window.location.pathname + window.location.search,
  );
  return token;
}

/**
 * Dev-only passwordless login support.
 *
 * The server only exposes this when DEV_AUTH_ENABLED=true and NODE_ENV is not
 * production; the answer therefore doubles as the feature gate for the menu
 * button.
 *
 * Returns `null` when the server could not be asked (offline, restarting, a
 * proxy hiccup). That is deliberately distinct from `false`, which means the
 * server explicitly reported the endpoint as disabled: callers must not hide
 * the dev shortcut because of a transient failure.
 */
export async function fetchDevAuthStatus(): Promise<boolean | null> {
  try {
    const res = await fetch(`${serverUrl()}/api/auth/dev/status`, {
      credentials: "include",
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { enabled?: unknown };
    return data.enabled === true;
  } catch {
    return null;
  }
}

export async function devLogin(
  name?: string,
  options: { ttlSeconds?: number } = {},
): Promise<{ accessToken: string; displayName: string } | null> {
  try {
    const res = await fetch(`${serverUrl()}/api/auth/dev/login`, {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        // Required by the /api CSRF guard.
        "X-Requested-With": "XMLHttpRequest",
      },
      body: JSON.stringify({
        ...(name ? { name } : {}),
        ...(options.ttlSeconds ? { ttl: options.ttlSeconds } : {}),
      }),
    });
    if (!res.ok) return null;

    const data = (await res.json()) as {
      accessToken?: string;
      displayName?: string;
    };
    if (!data.accessToken) return null;

    setAccessToken(data.accessToken);
    // Identity/stats caches belong to whichever account was signed in before.
    localStorage.removeItem("remi.identity");
    localStorage.removeItem("remi.stats");
    localStorage.removeItem("remi.avatarUrl");
    localStorage.removeItem("sessionToken");
    return {
      accessToken: data.accessToken,
      displayName: data.displayName ?? "Testni igrač",
    };
  } catch {
    return null;
  }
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

export interface VisitStreak {
  /** Consecutive days including today. 0 only before the first visit. */
  streak: number;
  longestStreak: number;
  /** `YYYY-MM-DD` in the server's configured timezone. */
  lastSeenDay: string | null;
  /** True when this call is what advanced the streak. */
  isNewDay: boolean;
}

/**
 * Count today's visit and read the streak back.
 *
 * The server treats this as idempotent per day, so it is safe to call on every
 * load — a refresh or a second tab will not inflate the number. Returns null
 * for guests and on any failure; the menu then simply shows no badge.
 */
export async function recordVisit(): Promise<VisitStreak | null> {
  try {
    const res = await authFetch("/api/players/me/visit", { method: "POST" });
    if (!res.ok) return null;
    const data = (await res.json()) as Partial<VisitStreak>;
    if (typeof data?.streak !== "number") return null;
    return {
      streak: data.streak,
      longestStreak: data.longestStreak ?? data.streak,
      lastSeenDay: data.lastSeenDay ?? null,
      isNewDay: data.isNewDay ?? false,
    };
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
    // Cached profile/stats belong to the session that just ended; leaving them
    // would make settings render the previous account's name after logout.
    localStorage.removeItem("remi.identity");
    localStorage.removeItem("remi.displayName");
    localStorage.removeItem("remi.stats");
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

/** A player's saved visual preferences. `null` means "never chosen". */
export interface RemotePreferences {
  themeId: string | null;
  cardDeckId: string | null;
  cardBackId: string | null;
}

/** Saved theme and card deck, or null when not signed in / unreachable. */
export async function fetchPreferences(): Promise<RemotePreferences | null> {
  try {
    const res = await authFetch("/api/players/me/preferences");
    if (!res.ok) return null;
    const data = await res.json();
    return {
      themeId: typeof data.themeId === "string" ? data.themeId : null,
      cardDeckId: typeof data.cardDeckId === "string" ? data.cardDeckId : null,
      cardBackId: typeof data.cardBackId === "string" ? data.cardBackId : null,
    };
  } catch {
    return null;
  }
}

/**
 * Save preferences. Omit a field to leave it untouched.
 *
 * Returns the stored values, or null on failure — callers treat this as
 * best-effort: the local choice already applied and stays in localStorage.
 */
export async function savePreferences(
  prefs: Partial<RemotePreferences>,
): Promise<RemotePreferences | null> {
  try {
    const res = await authFetch("/api/players/me/preferences", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(prefs),
    });
    if (!res.ok) return null;
    return (await res.json()) as RemotePreferences;
  } catch {
    return null;
  }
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
