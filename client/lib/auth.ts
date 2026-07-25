import type { MatchHistoryEntry, LeaderboardEntry } from "../../shared/types/player.types";

const serverUrl = (): string =>
  import.meta.env.VITE_SERVER_URL || window.location.origin;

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
    const res = await fetch(`${serverUrl()}/api/auth/me`, { credentials: "include" });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export async function fetchMyMatches(): Promise<MatchHistoryEntry[]> {
  const res = await fetch(`${serverUrl()}/api/players/me/matches`, {
    credentials: "include",
  });
  if (!res.ok) return [];
  const data = await res.json();
  return data.matches as MatchHistoryEntry[];
}

export async function signOut(): Promise<void> {
  await fetch(`${serverUrl()}/api/auth/logout`, {
    method: "POST",
    credentials: "include",
    headers: {
      "X-Requested-With": "XMLHttpRequest", // ✅ CSRF protection header
    },
  });
}

export async function updateDisplayName(name: string): Promise<{
  playerId: string; accountId: string; displayName: string;
} | null> {
  const res = await fetch(`${serverUrl()}/api/players/me/display-name`, {
    method: "PATCH",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      "X-Requested-With": "XMLHttpRequest", // ✅ CSRF protection header
    },
    body: JSON.stringify({ displayName: name }),
  });
  if (!res.ok) return null;
  return await res.json();
}

export async function uploadAvatar(blob: Blob): Promise<{ avatarUrl: string } | null> {
  const formData = new FormData();
  formData.append("avatar", blob, "avatar.webp");

  const res = await fetch(`${serverUrl()}/api/players/me/avatar`, {
    method: "POST",
    credentials: "include",
    headers: {
      "X-Requested-With": "XMLHttpRequest",
    },
    body: formData,
  });
  if (!res.ok) return null;
  return await res.json();
}

export async function deleteAvatar(): Promise<boolean> {
  const res = await fetch(`${serverUrl()}/api/players/me/avatar`, {
    method: "DELETE",
    credentials: "include",
    headers: {
      "X-Requested-With": "XMLHttpRequest",
    },
  });
  return res.ok;
}

export async function fetchChatWheel(): Promise<string[]> {
  try {
    const res = await fetch(`${serverUrl()}/api/players/me/chat-wheel`, { credentials: "include" });
    if (!res.ok) return [];
    const data = await res.json();
    return data.messages ?? [];
  } catch {
    return [];
  }
}

export async function saveChatWheel(messages: string[]): Promise<string[]> {
  const res = await fetch(`${serverUrl()}/api/players/me/chat-wheel`, {
    method: "PUT",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      "X-Requested-With": "XMLHttpRequest", // ✅ CSRF protection header
    },
    body: JSON.stringify({ messages }),
  });
  if (!res.ok) return [];
  const data = await res.json();
  return data.messages ?? [];
}

export async function fetchLeaderboard(metric: "wins" | "elo" = "wins"): Promise<LeaderboardEntry[]> {
  try {
    const res = await fetch(`${serverUrl()}/api/leaderboard?metric=${metric}&limit=50`, { credentials: "include" });
    if (!res.ok) return [];
    const data = await res.json();
    return data.entries ?? [];
  } catch {
    return [];
  }
}

export async function fetchMyStats(): Promise<{
  displayName: string; wins: number; games: number; winRate: number; elo: number;
} | null> {
  try {
    const res = await fetch(`${serverUrl()}/api/players/me/stats`, { credentials: "include" });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}
