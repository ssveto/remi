export * from "@shared/AI/utils";

export function isValidAvatarUrl(url: string, baseUrl?: string): string | null {
  try {
    const origin = baseUrl ?? (typeof window !== "undefined" ? window.location.origin : undefined);    const u = new URL(url, origin);
    if (origin && u.origin === origin) return u.href;
    if (u.protocol === "https:") return u.href;
    if (u.protocol === "data:" && /^data:image\//.test(u.href)) return u.href;
    return null;
  } catch { return null; }
}
