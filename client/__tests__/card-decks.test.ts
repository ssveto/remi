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
  it("registers classic first, as the default", () => {
    // Classic ships with the game and is what you get before choosing.
    expect(CARD_DECKS[0].id).toBe("classic");
    expect(getActiveCardDeck()).toBe(CARD_DECKS[0]);
  });
  it("ships classic, the five Cooked themes and the two kit decks", () => {
    expect(CARD_DECKS.map((d) => d.id)).toEqual([
      "classic",
      "soft-glass",
      "cozy-chunky",
      "clean-paper",
      "flat-night",
      "pixel",
      "kit-classic",
      "kit-modern",
    ]);
  });
  it("gives every deck a unique id and atlas", () => {
    expect(new Set(CARD_DECKS.map((d) => d.id)).size).toBe(CARD_DECKS.length);
    expect(new Set(CARD_DECKS.map((d) => d.atlasUrl)).size).toBe(
      CARD_DECKS.length,
    );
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
  it("samples classic LINEAR, because touch scales it by a fraction", () => {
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
describe("the Cooked decks", () => {
  const cooked = CARD_DECKS.filter((d) => d.pack === "Cooked Card Deck");
  it("keeps the pixel deck on a whole-number scale with NEAREST", () => {
    const pixel = cooked.find((d) => d.id === "pixel");
    expect(pixel).toBeDefined();
    expect(pixel!.render.filter).toBe("NEAREST");
    // No fractional touch bump: that would break the pixel grid.
    expect(pixel!.render.touchScale).toBe(1);
    expect(pixel!.render.baseScale).toBe(1);
  });
  it("uses touch-scaled vector art for the four vector themes", () => {
    for (const deck of cooked.filter((d) => d.id !== "pixel")) {
      expect(deck.render.filter).toBe("LINEAR");
      expect(deck.render.touchScale).toBe(1.05);
    }
  });
});
describe("every deck draws at the classic size", () => {
  it("slices identically to the shipped atlas", () => {
    // The regression this guards: the Cooked atlases were first built at
    // 120x168 with the art filling each frame, which drew cards 12% larger than
    // classic and closed the visible gap between hand cards.
    for (const deck of CARD_DECKS) {
      expect(deck.layout).toEqual(CLASSIC_ATLAS);
      expect(atlasSize(deck.layout)).toEqual(atlasSize(CLASSIC_ATLAS));
    }
  });
  it("yields the same card metrics whatever deck is active", () => {
    expect(new Set(CARD_DECKS.map((d) => d.layout.frameWidth)).size).toBe(1);
    expect(new Set(CARD_DECKS.map((d) => d.layout.frameHeight)).size).toBe(1);
    expect(new Set(CARD_DECKS.map((d) => d.render.baseScale)).size).toBe(1);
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
