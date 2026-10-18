export * from "@shared/AI/utils";

/**
 * True on phones/handhelds (UA-based). Used to lighten purely decorative work
 * such as the backdrop starfield. Mirrors the UA branch of `LayoutManager`'s
 * mobile detection so the two agree.
 */
export function isMobileDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Mobi|Android/i.test(navigator.userAgent);
}

export function isValidAvatarUrl(url: string, baseUrl?: string): string | null {
  try {
    const origin =
      baseUrl ??
      (typeof window !== "undefined" ? window.location.origin : undefined);
    const u = new URL(url, origin);
    if (origin && u.origin === origin) return u.href;
    if (u.protocol === "https:") return u.href;
    if (u.protocol === "data:" && /^data:image\//.test(u.href)) return u.href;
    return null;
  } catch {
    return null;
  }
}
