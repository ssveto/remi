// client/lib/card-frames.ts
//
// Card identity -> atlas frame index, and the atlas geometry those indices
// assume. Phaser-free so it can be unit-tested and read from the build tooling.
//
// This used to be a private `SUIT_FRAMES` map inside *both* HandManager and
// MeldManager. Two copies of the same table is a latent desync: a new atlas with
// a different suit order (the Cooked Card Deck packs run hearts -> spades, this
// one runs clubs -> spades) would leave one manager drawing the wrong face, with
// nothing to catch it. One table, one function.
//
// The frame order mirrors `scripts/build-card-atlas.mjs`, which composites
// `01.png … 55.png` into frames 0…54 in exactly this order.

/** Suit -> index of that suit's ace. Rank `n` is `SUIT_FRAMES[suit] + n - 1`. */
export const SUIT_FRAMES: Readonly<Record<string, number>> = {
  CLUB: 0,
  DIAMOND: 13,
  HEART: 26,
  SPADE: 39,
};

/**
 * Frames that are not a rank of a suit.
 *
 * `BACK` is the card back. It was previously assumed to be frame 0 in the
 * fallback path, but frame 0 is the ace of clubs — a missing atlas rendered as
 * a visible ace instead of a back.
 */
export const CARD_FRAMES = {
  JOKER_RED: 52,
  JOKER_BLACK: 53,
  BACK: 54,
} as const;

const JOKER_SUITS = new Set(["JOKER_RED", "JOKER_BLACK"]);

/** Just the card fields the frame mapping needs. */
export interface FrameLookupCard {
  suit: string;
  value: number;
}

/**
 * Atlas frame index for a card.
 *
 * Falls back to `CARD_FRAMES.BACK` for anything unmapped (unknown suit, or a
 * value outside 1–13) so a bad card can never ask for a frame that does not
 * exist.
 */
export function cardFrameIndex(card: FrameLookupCard): number {
  if (JOKER_SUITS.has(card.suit)) {
    return card.suit === "JOKER_RED"
      ? CARD_FRAMES.JOKER_RED
      : CARD_FRAMES.JOKER_BLACK;
  }
  // Jokers carry value 14; treat any out-of-range rank as a joker above.
  if (card.value === 14) return CARD_FRAMES.JOKER_RED;

  const base = SUIT_FRAMES[card.suit];
  if (base === undefined) return CARD_FRAMES.BACK;
  if (card.value < 1 || card.value > 13) return CARD_FRAMES.BACK;

  return base + card.value - 1;
}

/** How a spritesheet is sliced; everything `load.spritesheet` needs. */
export interface CardAtlasLayout {
  frameWidth: number;
  frameHeight: number;
  spacing: number;
  margin: number;
  /** Total frames, including jokers and the back. */
  frameCount: number;
  /** Frames per row in the sheet, for validation and tooling. */
  columns: number;
}

/**
 * Sheet dimensions implied by a layout.
 *
 * The build script prints these; asserting them catches an atlas built at the
 * wrong pitch (the 4px cell offset the current art carries is exactly the kind
 * of drift this guards).
 */
export function atlasSize(layout: CardAtlasLayout): {
  width: number;
  height: number;
} {
  const rows = Math.ceil(layout.frameCount / layout.columns);
  return {
    width:
      layout.columns * layout.frameWidth +
      (layout.columns - 1) * layout.spacing,
    height: rows * layout.frameHeight + (rows - 1) * layout.spacing,
  };
}

/**
 * Every frame index this mapping can produce, in ascending order.
 *
 * Used by tests to prove the mapping is a bijection over the card faces and
 * never collides with the jokers or the back.
 */
export function reachableFrames(): number[] {
  const frames: number[] = [];
  for (const base of Object.values(SUIT_FRAMES)) {
    for (let value = 1; value <= 13; value++) frames.push(base + value - 1);
  }
  frames.push(CARD_FRAMES.JOKER_RED, CARD_FRAMES.JOKER_BLACK);
  return frames.sort((a, b) => a - b);
}
