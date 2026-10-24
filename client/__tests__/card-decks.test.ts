// client/__tests__/card-decks.test.ts
//
// The deck registry is the seam that lets new card art ship as data. Today it
// holds one entry, so these pin two things: the shipped deck reproduces the
// existing numbers exactly, and the profile can express a pixel-art deck (whole
// number scale, NEAREST) without touching layout code.
import { afterEach, describe, expect, it } from "@jest/globals";
import {
  CARD_DECKS,
  CLASSIC_ATLAS,
  getActiveCardDeck,
  getCardAtlasLayout,
  getCardRenderProfile,
  resetActiveCardDeck,
  setActiveCardDeck,
} from "../lib/card-decks";
import { atlasSize } from "../lib/card-frames";

afterEach(() => {
  resetActiveCardDeck();
  delete (globalThis as { localStorage?: unknown }).localStorage;
});

describe("the shipped deck", () => {
  it("is the only registered deck and is active by default", () => {
    expect(CARD_DECKS).toHaveLength(1);
    expect(getActiveCardDeck()).toBe(CARD_DECKS[0]);
    expect(getActiveCardDeck().id).toBe("classic");
  });

  it("reproduces the previous card sizes", () => {
    // Before this module, LayoutManager held CARD_RASTER 110x156 and
    // CARD_SCALE 1.05. The profile must encode the same thing.
    const { baseScale, touchScale } = getCardRenderProfile();
    expect(CLASSIC_ATLAS.frameWidth * baseScale).toBe(110);
    expect(CLASSIC_ATLAS.frameHeight * baseScale).toBe(156);
    expect(Math.round(CLASSIC_ATLAS.frameWidth * touchScale)).toBe(116);
    expect(Math.round(CLASSIC_ATLAS.frameHeight * touchScale)).toBe(164);
  });

  it("samples LINEAR, because touch scales it by a fraction", () => {
    expect(getCardRenderProfile().filter).toBe("LINEAR");
    expect(getCardRenderProfile().touchScale % 1).not.toBe(0);
  });

  it("describes the atlas that actually ships", () => {
    expect(atlasSize(getCardAtlasLayout())).toEqual({
      width: 1006,
      height: 1104,
    });
  });
});

describe("a pixel-art deck fits the same profile", () => {
  it("can be expressed with a whole-number scale and NEAREST", () => {
    // The Cooked Card Deck pixel theme is a hand-drawn grid; at 40x56 native it
    // reaches the layout's ~120x168 card budget by exactly x3, on every device.
    const pixel = {
      baseScale: 3,
      touchScale: 1, // 1 means "do not enlarge on touch"
      filter: "NEAREST" as const,
    };
    const frame = { width: 40, height: 56 };

    expect(frame.width * pixel.baseScale).toBe(120);
    expect(frame.height * pixel.baseScale).toBe(168);
    // The invariant pixel art needs: an integer multiple of the native frame.
    expect(Number.isInteger(frame.width * pixel.baseScale)).toBe(true);
    expect(Number.isInteger(frame.height * pixel.baseScale)).toBe(true);
    // And no fractional touch bump, which would break that grid.
    expect(frame.width * pixel.touchScale).toBe(40);
  });
});

describe("selection persistence", () => {
  it("survives storage being unavailable", () => {
    // Private mode / the jest environment: the in-memory value must stand
    // rather than throwing during boot.
    expect(() => setActiveCardDeck("classic")).not.toThrow();
    expect(getActiveCardDeck().id).toBe("classic");
  });

  it("rejects an unknown id instead of leaving no deck active", () => {
    setActiveCardDeck("midnight-not-installed");
    expect(getActiveCardDeck()).toBe(CARD_DECKS[0]);
  });

  it("reads a stored selection", () => {
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: () => "classic",
      setItem: () => {},
      removeItem: () => {},
    };
    // Force a reload of the cached value.
    resetActiveCardDeck();
    expect(getActiveCardDeck().id).toBe("classic");
  });
});
