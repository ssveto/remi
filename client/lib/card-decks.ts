// client/lib/card-decks.ts
//
// Which card art is in use, and everything the engine needs to draw it.
//
// Phaser-free (like `palette.ts` and `theme-modules.ts`) so it can be unit
// tested, read from the preload scene, and read from the DOM theme panel.
//
// The registry exists so adding art is a data change, not a code change: a deck
// is one entry carrying its atlas URL, how that atlas is sliced, and how it must
// be sampled. The single entry today is the shipped atlas; the Cooked Card Deck
// styles and a pixel theme slot in alongside it without touching sprite code,
// because every sprite refers to a frame *index*, never an image.
import type { CardAtlasLayout } from "./card-frames";

/**
 * How an atlas must be drawn.
 *
 * `baseScale`/`touchScale` are multipliers on the frame size, split because the
 * shipped vector art is resampled up on touch layouts while a pixel deck must
 * only ever be scaled by a whole number (any fraction duplicates or drops
 * texels unevenly).
 */
export interface CardRenderProfile {
  /** Multiplier on non-touch layouts. 1 draws the frame at its authored size. */
  baseScale: number;
  /** Multiplier on touch layouts. 1 means "same size on every device". */
  touchScale: number;
  /**
   * Sampler for the atlas. LINEAR whenever the frame is drawn at a non-integer
   * scale; NEAREST for pixel art, which must land on a whole-number scale.
   */
  filter: "LINEAR" | "NEAREST";
}

export interface CardDeck {
  id: string;
  /** Shown in the deck picker. */
  name: string;
  /** Where the art came from, for grouping the picker. */
  pack?: string;
  /** Path relative to the site root, matching what the loader requests. */
  atlasUrl: string;
  layout: CardAtlasLayout;
  render: CardRenderProfile;
}

/**
 * The shipped atlas: 55 frames (52 cards, 2 jokers, 1 back) in a 9-column
 * sheet at a 110x156 pitch with a 2px gutter. Sheet size 1006x1104.
 */
export const CLASSIC_ATLAS: CardAtlasLayout = {
  frameWidth: 110,
  frameHeight: 156,
  spacing: 2,
  margin: 0,
  frameCount: 55,
  columns: 9,
};

export const CARD_DECKS: readonly CardDeck[] = [
  {
    id: "classic",
    name: "Klasične",
    atlasUrl: "assets/images/spritesheet@1x.png",
    layout: CLASSIC_ATLAS,
    // Touch layouts enlarge the frame by 5%, which is why this atlas is
    // sampled LINEAR; at the resulting fractional scale NEAREST would duplicate
    // texels unevenly along the card edge.
    render: { baseScale: 1, touchScale: 1.05, filter: "LINEAR" },
  },
];

const DEFAULT_DECK_ID = "classic";
const STORAGE_KEY = "remi.cardDeck";

let loaded = false;
let activeId: string = DEFAULT_DECK_ID;

/** Resolve an id to a deck, falling back to the default for unknown ids. */
function deckById(id: string | null | undefined): CardDeck {
  const match = CARD_DECKS.find((deck) => deck.id === id);
  return match ?? CARD_DECKS[0];
}

function load(): void {
  if (loaded) return;
  loaded = true;
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    // `deckById` already rejects unknown ids, so a stale key cannot break boot.
    activeId = deckById(stored).id;
  } catch {
    /* storage unavailable (private mode / tests) — keep the default */
  }
}

/** The deck in use, or the default if the stored id is unknown. */
export function getActiveCardDeck(): CardDeck {
  load();
  return deckById(activeId);
}

/** Switch decks and persist the choice. */
export function setActiveCardDeck(id: string): void {
  load();
  const next = deckById(id);
  if (next.id === activeId) return;
  activeId = next.id;
  try {
    localStorage.setItem(STORAGE_KEY, activeId);
  } catch {
    /* storage unavailable — in-memory value stands */
  }
}

/** Atlas URL the loader and the preload hint must both request. */
export function cardAtlasUrl(): string {
  return getActiveCardDeck().atlasUrl;
}

/** Draw settings for the active deck. */
export function getCardRenderProfile(): CardRenderProfile {
  return getActiveCardDeck().render;
}

/** Slice settings for the active deck's atlas. */
export function getCardAtlasLayout(): CardAtlasLayout {
  return getActiveCardDeck().layout;
}

/** Restore the default deck (used by tests). */
export function resetActiveCardDeck(): void {
  activeId = DEFAULT_DECK_ID;
  loaded = true;
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* storage unavailable */
  }
}
