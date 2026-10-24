// client/lib/card-backs.ts
//
// The card back is chosen independently of the deck, so any back combines with
// any deck's faces.
//
// Phaser-free (like `card-decks.ts`) so it can be unit tested, read from the
// preload scene, and read from the DOM theme panel.
//
// A back is its own image rather than a frame in the deck atlas: the atlas
// carries one baked back for fallback purposes, but the visible back has to be
// swappable without rebuilding every deck.
import type { CardAtlasLayout } from "./card-frames";

export interface CardBack {
  id: string;
  /** Shown in the back picker. */
  name: string;
  /** Where the art came from, for grouping the picker. */
  pack: string;
  /** Path relative to the site root, matching what the loader requests. */
  url: string;
}

/**
 * Geometry of a back image.
 *
 * Identical to an atlas frame, including the 3px/4px body inset, so a back
 * drawn at the card's display size lines up exactly with the faces.
 */
export const CARD_BACK_LAYOUT: CardAtlasLayout = {
  frameWidth: 110,
  frameHeight: 156,
  spacing: 0,
  margin: 0,
  frameCount: 1,
  columns: 1,
};

/**
 * Every back, from all three purchased packs.
 *
 * Built by `scripts/build-backs.mjs`, which normalises each source to the same
 * 110x156 frame and 107x152 body so they are interchangeable with any deck.
 * Grouped by pack so the picker reads as "where did this art come from".
 */
export const CARD_BACKS: readonly CardBack[] = [
  // Playing Cards Kit — 8
  { id: "classic-red", name: "Classic Red", pack: "Playing Cards Kit" },
  { id: "classic-blue", name: "Classic Blue", pack: "Playing Cards Kit" },
  { id: "green-rosette", name: "Green Rosette", pack: "Playing Cards Kit" },
  { id: "purple-stars", name: "Purple Stars", pack: "Playing Cards Kit" },
  { id: "teal-hex", name: "Teal Hex", pack: "Playing Cards Kit" },
  {
    id: "orange-sunburst",
    name: "Orange Sunburst",
    pack: "Playing Cards Kit",
  },
  { id: "fantasy-crest", name: "Fantasy Crest", pack: "Playing Cards Kit" },
  {
    id: "black-gold-deco",
    name: "Black Gold Deco",
    pack: "Playing Cards Kit",
  },

  // Cooked Card Deck — 2 per theme
  {
    id: "cooked-soft-glass-1",
    name: "Soft Glass 1",
    pack: "Cooked Card Deck",
  },
  {
    id: "cooked-soft-glass-2",
    name: "Soft Glass 2",
    pack: "Cooked Card Deck",
  },
  {
    id: "cooked-cozy-chunky-1",
    name: "Cozy Chunky 1",
    pack: "Cooked Card Deck",
  },
  {
    id: "cooked-cozy-chunky-2",
    name: "Cozy Chunky 2",
    pack: "Cooked Card Deck",
  },
  {
    id: "cooked-clean-paper-1",
    name: "Clean Paper 1",
    pack: "Cooked Card Deck",
  },
  {
    id: "cooked-clean-paper-2",
    name: "Clean Paper 2",
    pack: "Cooked Card Deck",
  },
  {
    id: "cooked-flat-night-1",
    name: "Flat Night 1",
    pack: "Cooked Card Deck",
  },
  {
    id: "cooked-flat-night-2",
    name: "Flat Night 2",
    pack: "Cooked Card Deck",
  },
  { id: "cooked-pixel-1", name: "Pixel 1", pack: "Cooked Card Deck" },
  { id: "cooked-pixel-2", name: "Pixel 2", pack: "Cooked Card Deck" },

  // Hand Drawn Cards — 2
  { id: "handdrawn-red", name: "Hand Drawn Red", pack: "Hand Drawn Cards" },
  { id: "handdrawn-blue", name: "Hand Drawn Blue", pack: "Hand Drawn Cards" },
].map(({ id, name, pack }) => ({
  id,
  name,
  pack,
  url: `assets/images/back-${id}@1x.png`,
}));

const DEFAULT_BACK_ID = "classic-red";
const STORAGE_KEY = "remi.cardBack";

let loaded = false;
let activeId: string = DEFAULT_BACK_ID;

/** Resolve an id to a back, falling back to the default for unknown ids. */
function backById(id: string | null | undefined): CardBack {
  const match = CARD_BACKS.find((back) => back.id === id);
  return match ?? CARD_BACKS[0];
}

function load(): void {
  if (loaded) return;
  loaded = true;
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    // `backById` rejects unknown ids, so a stale key cannot break boot.
    activeId = backById(stored).id;
  } catch {
    /* storage unavailable (private mode / tests) — keep the default */
  }
}

/** The back in use. */
export function getActiveCardBack(): CardBack {
  load();
  return backById(activeId);
}

/**
 * Switch backs and persist the choice.
 *
 * An unknown id is ignored outright rather than resolved to the default: a
 * stale id from an older build must not silently reset the player's back.
 */
export function setActiveCardBack(id: string): void {
  load();
  const next = CARD_BACKS.find((back) => back.id === id);
  if (!next || next.id === activeId) return;
  activeId = next.id;
  try {
    localStorage.setItem(STORAGE_KEY, activeId);
  } catch {
    /* storage unavailable — in-memory value stands */
  }
}

/** Image URL the loader and the preload hint must both request. */
export function cardBackUrl(): string {
  return getActiveCardBack().url;
}

/**
 * The back the player explicitly chose, or null if they never did.
 *
 * Distinct from `getActiveCardBack()`, which always returns a back: this reports
 * only a real choice, so a preference sync can tell the two apart.
 */
export function getStoredCardBackId(): string | null {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored && CARD_BACKS.some((b) => b.id === stored) ? stored : null;
  } catch {
    return null;
  }
}

/** Restore the default back (used by tests). */
export function resetActiveCardBack(): void {
  activeId = DEFAULT_BACK_ID;
  loaded = true;
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* storage unavailable */
  }
}
