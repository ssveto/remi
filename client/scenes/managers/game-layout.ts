// client/scenes/managers/game-layout.ts
//
// Where every gameplay element sits, derived once from `LayoutMetrics`.
//
// Before this module each manager carried its own copy of the same magic
// fractions (`0.27` for both the meld rows and the meld button, `0.2` for the
// piles, `0.63`/`0.23` for the meld rows), so a clearance between two elements
// could only be checked by hand and could silently drift. Everything here is
// pure, so the relationships are unit-testable without Phaser.
//
// Two rules the geometry has to keep:
//   * the hand sits on the safe-zone bottom and grows upward (`hand.top`), so a
//     larger card never leaves the safe zone;
//   * the meld button sits above the hand (`meldButton.bottom < hand.top`), so
//     a selected card cannot cover it.
import type { LayoutMetrics } from "../../lib/layout-manager";
import { GAME_CONFIG } from "../../../shared/constants/game-config";

/**
 * Most melds a player can ever have on the table.
 *
 * A hand never grows across turns: each turn draws one card and must discard
 * one, and laying melds or adding to them only removes cards. So everything a
 * player can ever lay comes out of one hand, minus the card they must keep to
 * discard with:
 *
 *   floor((MAX_HAND_SIZE - 1) / MIN_MELD_SIZE) = floor(14 / 3) = 4
 *
 * That is below `MAX_MELDS_PER_ROW` (5), so the wrapping branch — and therefore
 * a second meld row — is unreachable. The wrap is kept anyway: it is the layout
 * being arithmetically safe rather than relying on the rule never changing.
 */
export const MAX_REACHABLE_MELDS = Math.floor(
  (GAME_CONFIG.MAX_HAND_SIZE - 1) / GAME_CONFIG.MIN_MELD_SIZE,
);

/** Fractions of the safe zone that place the meld rows and the meld button. */
export const MELD_LAYOUT = {
  START_X: 0.27,
  /** Row band for the local player's melds. */
  MY_ROW_Y: 0.66,
  /** Row band for the melds being inspected/opponents'. */
  OPPONENT_ROW_Y: 0.15,
  ROW_SPACING: 0.1,
  /** Step between two cards inside a meld, as a fraction of the safe width. */
  CARD_OVERLAP: 0.015,
  /** Gap between melds on the same row, as a fraction of the safe width. */
  MELD_GAP: 0.02,
  /** Extra gap for melds longer than five cards. */
  EXTRA_GAP: 0.015,
  /** Reachable meld count is `MAX_REACHABLE_MELDS` (4), so this never wraps. */
  MAX_MELDS_PER_ROW: 5,
  DROP_ZONE_PADDING: 25,
  /** Meld button centre, above the safe-zone bottom. */
  BUTTON_Y: 0.27,
} as const;

/** Axis-aligned box in design pixels. */
export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
}

/** A row band that holds one player's melds. */
export interface MeldBand {
  /** Centre of the first card of the first meld. */
  baseX: number;
  baseY: number;
  /** Vertical distance between meld rows. */
  rowStep: number;
  /** Horizontal distance between two cards inside one meld. */
  cardStep: number;
  /** Horizontal distance between melds on the same row. */
  meldGap: number;
  /** Added to `meldGap` for melds longer than five cards. */
  extraGap: number;
  maxMeldsPerRow: number;
  /** Padding around a meld for its drop target. */
  dropZonePadding: number;
}

export interface HandBand {
  /** Top edge; the hand is bottom-anchored, so cards grow upward from `bottom`. */
  top: number;
  bottom: number;
  height: number;
  centerX: number;
  /** Visible space between neighbouring cards. */
  gap: number;
  /** Step between card origins: card width plus `gap`. */
  step: number;
}

export interface GameLayout {
  card: { width: number; height: number };
  hand: HandBand;
  meldButton: Rect;
  myMelds: MeldBand;
  opponentMelds: MeldBand;
  drawPile: { x: number; y: number };
  discardPile: { x: number; y: number };
  finishingCard: { x: number; y: number };
}

function rect(
  centerX: number,
  centerY: number,
  width: number,
  height: number,
): Rect {
  return {
    left: centerX - width / 2,
    top: centerY - height / 2,
    right: centerX + width / 2,
    bottom: centerY + height / 2,
    width,
    height,
    centerX,
    centerY,
  };
}

function meldBand(metrics: LayoutMetrics, yFraction: number): MeldBand {
  const { safeZone } = metrics;
  return {
    baseX: safeZone.left + safeZone.width * MELD_LAYOUT.START_X,
    baseY: safeZone.top + safeZone.height * yFraction,
    rowStep: safeZone.height * MELD_LAYOUT.ROW_SPACING,
    cardStep: safeZone.width * MELD_LAYOUT.CARD_OVERLAP,
    meldGap: safeZone.width * MELD_LAYOUT.MELD_GAP,
    extraGap: safeZone.width * MELD_LAYOUT.EXTRA_GAP,
    maxMeldsPerRow: MELD_LAYOUT.MAX_MELDS_PER_ROW,
    dropZonePadding: MELD_LAYOUT.DROP_ZONE_PADDING,
  };
}

export function computeGameLayout(metrics: LayoutMetrics): GameLayout {
  const { safeZone, cardWidth, cardHeight, handGap } = metrics;
  const handTop = safeZone.bottom - cardHeight;
  const meldButtonCenterY = Math.min(
    safeZone.bottom - safeZone.height * MELD_LAYOUT.BUTTON_Y,
    handTop - 14 - metrics.button.height / 2,
  );
  const myMelds = meldBand(metrics, MELD_LAYOUT.MY_ROW_Y);
  myMelds.baseY = Math.min(myMelds.baseY, handTop - cardHeight / 2 - 8);

  return {
    card: { width: cardWidth, height: cardHeight },
    hand: {
      top: handTop,
      bottom: safeZone.bottom,
      height: cardHeight,
      centerX: safeZone.centerX,
      gap: handGap - cardWidth,
      step: handGap,
    },
    meldButton: rect(
      safeZone.centerX,
      meldButtonCenterY,
      metrics.button.width,
      metrics.button.height,
    ),
    myMelds,
    opponentMelds: meldBand(metrics, MELD_LAYOUT.OPPONENT_ROW_Y),
    drawPile: {
      x: safeZone.centerX - safeZone.width * 0.2,
      y: safeZone.centerY - safeZone.height * 0.05,
    },
    discardPile: {
      x: safeZone.centerX + safeZone.width * 0.2,
      y: safeZone.centerY - safeZone.height * 0.05,
    },
    finishingCard: {
      x: safeZone.centerX,
      y: safeZone.centerY - safeZone.height * 0.06,
    },
  };
}

/** Width of a meld with `cardCount` cards, including the overlap step. */
export function meldWidth(
  band: MeldBand,
  cardCount: number,
  cardWidth: number,
): number {
  return Math.max(0, cardCount - 1) * band.cardStep + cardWidth;
}

/** Total horizontal span of `meldCount` melds laid out on one row. */
export function meldRowWidth(
  band: MeldBand,
  meldCount: number,
  cardCountPerMeld: number,
  cardWidth: number,
): number {
  if (meldCount <= 0) return 0;
  const each = meldWidth(band, cardCountPerMeld, cardWidth);
  return meldCount * each + (meldCount - 1) * band.meldGap;
}
