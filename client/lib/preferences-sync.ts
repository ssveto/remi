// client/lib/preferences-sync.ts
//
// Keeps the chosen theme, card deck and card back in step with the account, so a
// signed-in player sees the same look on every device and across sessions.
//
// Three rules, because preferences are also a purely local feature:
//
//  1. Local first. Both choices are persisted to localStorage by their own
//     modules, so a guest — or a signed-in player on a slow network — already
//     gets the right look before any request lands.
//  2. Server wins when it has a value. The account is the source of truth, so a
//     fresh device adopts it once.
//  3. Never discard a choice. If the account has neither preference saved yet,
//     the local choice is uploaded instead of being replaced by a default.
//
// Phaser-free so it can be unit-tested; the caller re-renders based on which
// parts changed.
import {
  getActiveCardDeck,
  getStoredCardDeckId,
  setActiveCardDeck,
} from "./card-decks";
import {
  getActivePaletteId,
  getStoredThemeId,
  setActivePalette,
} from "./palette";
import {
  getActiveCardBack,
  getStoredCardBackId,
  setActiveCardBack,
} from "./card-backs";
import {
  fetchPreferences,
  getCachedSession,
  savePreferences,
  type RemotePreferences,
} from "./auth";

export interface AppliedPreferencesResult {
  themeChanged: boolean;
  deckChanged: boolean;
  /** Backs are their own texture, so the caller reloads art for this too. */
  backChanged: boolean;
}

/**
 * Apply saved preferences locally.
 *
 * Unknown ids are ignored by `setActivePalette` / `setActiveCardDeck`, and the
 * "changed" flags are derived from the before/after state, so a stale id from an
 * older build cannot blank the theme or leave no deck selected.
 */
export function applyPreferences(
  prefs: RemotePreferences | null,
): AppliedPreferencesResult {
  const result: AppliedPreferencesResult = {
    themeChanged: false,
    deckChanged: false,
    backChanged: false,
  };
  if (!prefs) return result;

  if (prefs.themeId) {
    const before = getActivePaletteId();
    setActivePalette(prefs.themeId);
    result.themeChanged = getActivePaletteId() !== before;
  }

  if (prefs.cardDeckId) {
    const before = getActiveCardDeck().id;
    setActiveCardDeck(prefs.cardDeckId);
    result.deckChanged = getActiveCardDeck().id !== before;
  }

  if (prefs.cardBackId) {
    const before = getActiveCardBack().id;
    setActiveCardBack(prefs.cardBackId);
    result.backChanged = getActiveCardBack().id !== before;
  }

  return result;
}

/** True when a token is present and unexpired — i.e. preferences have an owner. */
export function isSignedIn(): boolean {
  return getCachedSession() !== null;
}

/**
 * Pull the account's preferences and apply them.
 *
 * Returns null when there is nothing to do (not signed in, offline, or the
 * endpoint failed), so the caller can skip re-rendering entirely.
 */
export async function syncPreferencesFromServer(): Promise<AppliedPreferencesResult | null> {
  if (!isSignedIn()) return null;

  const remote = await fetchPreferences();
  if (!remote) return null;

  // First sync for this account. Upload only what this device's player actually
  // chose: a random theme or the default deck was never a decision, and saving
  // it would freeze that random pick as their preference forever.
  if (
    remote.themeId === null &&
    remote.cardDeckId === null &&
    remote.cardBackId === null
  ) {
    const themeId = getStoredThemeId();
    const cardDeckId = getStoredCardDeckId();
    const cardBackId = getStoredCardBackId();
    if (themeId || cardDeckId || cardBackId) {
      await savePreferences({
        ...(themeId ? { themeId } : {}),
        ...(cardDeckId ? { cardDeckId } : {}),
        ...(cardBackId ? { cardBackId } : {}),
      });
    }
    return { themeChanged: false, deckChanged: false, backChanged: false };
  }

  return applyPreferences(remote);
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Save the current choices, coalescing bursts.
 *
 * Dragging the brightness slider is not part of this — only theme and deck,
 * which change one click at a time; the debounce exists for the palette
 * preview, which fires on every swatch hover in some builds.
 */
export function queuePreferencesSave(delayMs = 400): void {
  if (!isSignedIn()) return;
  if (saveTimer !== undefined) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = undefined;
    // Only what the player actually picked. `set*` writes the storage key on a
    // real change, so a value that was never chosen stays absent here instead of
    // being uploaded as a default.
    void savePreferences({
      ...(getStoredThemeId() ? { themeId: getStoredThemeId()! } : {}),
      ...(getStoredCardDeckId() ? { cardDeckId: getStoredCardDeckId()! } : {}),
      ...(getStoredCardBackId() ? { cardBackId: getStoredCardBackId()! } : {}),
    });
  }, delayMs);
}

/** Drop a queued save (used when the screen is torn down). */
export function cancelQueuedPreferencesSave(): void {
  if (saveTimer === undefined) return;
  clearTimeout(saveTimer);
  saveTimer = undefined;
}
