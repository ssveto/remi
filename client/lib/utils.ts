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

/** How much decorative work the device can afford. */
export type DeviceTier = "high" | "mid" | "low";

/**
 * Rough device capability, from `navigator.hardwareConcurrency` / `deviceMemory`.
 *
 * UA sniffing only detects *phones* — a weak laptop or a throttled desktop
 * reports a desktop UA and then drops frames on purely cosmetic work. Both
 * hints are optional, so anything unknown is treated as `high`: this only ever
 * reduces work when the browser explicitly says the device is small.
 */
export function devicePerfTier(): DeviceTier {
  if (typeof navigator === "undefined") return "high";

  const nav = navigator as Navigator & { deviceMemory?: number };
  const cores = nav.hardwareConcurrency;
  const memory = nav.deviceMemory;

  if (typeof cores === "number" && cores > 0 && cores <= 2) return "low";
  if (typeof memory === "number" && memory > 0 && memory <= 2) return "low";
  if (typeof cores === "number" && cores > 0 && cores <= 4) return "mid";
  if (typeof memory === "number" && memory > 0 && memory <= 4) return "mid";
  return "high";
}

/** Multiplier for decorative object counts: phones plus weak hardware. */
export function decorBudgetFactor(): number {
  const tier = devicePerfTier();
  const byTier = tier === "low" ? 0.35 : tier === "mid" ? 0.6 : 1;
  // A phone is always at least as constrained as its raw specs suggest.
  return isMobileDevice() ? Math.min(byTier, 0.6) : byTier;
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
