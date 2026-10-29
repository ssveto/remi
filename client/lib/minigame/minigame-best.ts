// client/lib/minigame/minigame-best.ts
//
// High-score persistence for the lounge mini-games, one key per game.
//
// Split from the overlay because that module imports CSS, which the node test
// environment cannot load — keeping storage here means the parsing rules are
// testable, and they are rules worth testing: a corrupted value used to be able
// to poison the display with `NaN` for the life of the install.

/** Every key lives under the app's `remi.` namespace. */
export const BEST_KEY_PREFIX = "remi.minigame.";

/**
 * Read a stored best score.
 *
 * Returns 0 for a missing, blocked or nonsense value rather than throwing:
 * `localStorage` raises in some privacy modes, and a non-numeric string would
 * otherwise render as `NaN` next to "Rekord".
 */
export function readBest(
  key: string,
  storage: Storage | undefined = safeStorage(),
): number {
  if (!storage) return 0;
  try {
    const raw = storage.getItem(key);
    const value = Number.parseInt(raw ?? "0", 10);
    return Number.isFinite(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
}

/** Persist a best score. Failures are ignored: the score just does not stick. */
export function writeBest(
  key: string,
  score: number,
  storage: Storage | undefined = safeStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(key, String(Math.max(0, Math.floor(score))));
  } catch {
    /* storage full or blocked */
  }
}

function safeStorage(): Storage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}
