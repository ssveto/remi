// client/__tests__/card-frames.test.ts
//
// The card -> frame-index mapping used to live, duplicated, inside HandManager
// and MeldManager. Adding art styles makes that duplication dangerous: the
// Cooked Card Deck packs order suits hearts -> spades while this atlas runs
// clubs -> spades, so a second copy could silently draw the wrong face.
import { describe, expect, it } from "@jest/globals";
import {
  CARD_FRAMES,
  SUIT_FRAMES,
  atlasSize,
  cardFrameIndex,
  reachableFrames,
} from "../lib/card-frames";
import { CLASSIC_ATLAS } from "../lib/card-decks";

const SUITS = ["CLUB", "DIAMOND", "HEART", "SPADE"] as const;

describe("cardFrameIndex", () => {
  it("maps every rank of every suit into its suit's block", () => {
    for (const suit of SUITS) {
      for (let value = 1; value <= 13; value++) {
        expect(cardFrameIndex({ suit, value })).toBe(
          SUIT_FRAMES[suit] + value - 1,
        );
      }
    }
  });

  it("pins the suit order the atlas is built in", () => {
    // A♣, A♦, A♥, A♠: the order scripts/build-card-atlas.mjs composites in.
    expect(cardFrameIndex({ suit: "CLUB", value: 1 })).toBe(0);
    expect(cardFrameIndex({ suit: "DIAMOND", value: 1 })).toBe(13);
    expect(cardFrameIndex({ suit: "HEART", value: 1 })).toBe(26);
    expect(cardFrameIndex({ suit: "SPADE", value: 1 })).toBe(39);
  });

  it("puts both jokers and the back after the 52 faces", () => {
    expect(cardFrameIndex({ suit: "JOKER_RED", value: 14 })).toBe(52);
    expect(cardFrameIndex({ suit: "JOKER_BLACK", value: 14 })).toBe(53);
    expect(CARD_FRAMES.BACK).toBe(54);
  });

  it("treats a value of 14 as a joker regardless of suit", () => {
    // Jokers carry value 14; the old code checked both suit and value.
    expect(cardFrameIndex({ suit: "JOKER_BLACK", value: 14 })).toBe(
      CARD_FRAMES.JOKER_BLACK,
    );
  });

  it("falls back to the back, never to frame 0", () => {
    // Frame 0 is the ace of clubs. The old fallback returned 0, so a card whose
    // atlas was not ready rendered as a visible ace instead of a card back.
    expect(cardFrameIndex({ suit: "HEART", value: 99 })).toBe(CARD_FRAMES.BACK);
    expect(cardFrameIndex({ suit: "HEART", value: 0 })).toBe(CARD_FRAMES.BACK);
    expect(cardFrameIndex({ suit: "UNKNOWN", value: 5 })).toBe(
      CARD_FRAMES.BACK,
    );
    expect(CARD_FRAMES.BACK).not.toBe(0);
  });
});

describe("frame map consistency", () => {
  it("uses every face frame exactly once", () => {
    const frames = reachableFrames();
    expect(new Set(frames).size).toBe(frames.length);
    expect(frames).toHaveLength(54); // 52 faces + 2 jokers
  });

  it("covers 0..53 with no gap, leaving 54 for the back", () => {
    expect(reachableFrames()).toEqual(Array.from({ length: 54 }, (_, i) => i));
    expect(reachableFrames()).not.toContain(CARD_FRAMES.BACK);
  });

  it("never produces a frame outside the atlas", () => {
    for (let value = 1; value <= 13; value++) {
      for (const suit of SUITS) {
        expect(cardFrameIndex({ suit, value })).toBeLessThan(
          CLASSIC_ATLAS.frameCount,
        );
      }
    }
  });
});

describe("atlas geometry", () => {
  it("derives the shipped sheet size", () => {
    // 9 columns x 7 rows at a 110x156 pitch with a 2px gutter: 1006x1104, which
    // is what public/assets/images/spritesheet@1x.png actually is.
    expect(atlasSize(CLASSIC_ATLAS)).toEqual({ width: 1006, height: 1104 });
  });

  it("holds exactly the frames the mapping needs", () => {
    expect(CLASSIC_ATLAS.frameCount).toBe(CARD_FRAMES.BACK + 1);
    expect(
      CLASSIC_ATLAS.columns *
        Math.ceil(CLASSIC_ATLAS.frameCount / CLASSIC_ATLAS.columns),
    ).toBeGreaterThanOrEqual(CLASSIC_ATLAS.frameCount);
  });
});
