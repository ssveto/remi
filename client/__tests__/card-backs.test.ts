// client/__tests__/card-backs.test.ts
//
// Backs are chosen independently of the deck, so any back combines with any
// deck's faces. These pin the registry, the persistence, and the geometry that
// makes a back line up with the cards around it.
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import {
  CARD_BACKS,
  CARD_BACK_LAYOUT,
  cardBackUrl,
  getActiveCardBack,
  getStoredCardBackId,
  resetActiveCardBack,
  setActiveCardBack,
} from "../lib/card-backs";
import { CARD_DECKS } from "../lib/card-decks";

let store: Map<string, string>;

beforeEach(() => {
  store = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  resetActiveCardBack();
  store.clear();
});

afterEach(() => {
  delete (globalThis as any).localStorage;
});

describe("the back registry", () => {
  it("ships every back from all three packs", () => {
    // 8 from the Playing Cards Kit, 8 from Cooked (2 per vector theme), 2 hand
    // drawn. The Cooked pixel theme was dropped: its 40px art cannot scale to
    // the card size by a whole number, so it never looked crisp.
    expect(CARD_BACKS).toHaveLength(18);
    const byPack = new Map<string, number>();
    for (const back of CARD_BACKS) {
      byPack.set(back.pack, (byPack.get(back.pack) ?? 0) + 1);
    }
    expect(Object.fromEntries(byPack)).toEqual({
      "Komplet igraćih karata": 8,
      "Cooked špil karata": 8,
      "Ručno crtane karte": 2,
    });
  });

  it("gives every back a unique id and url", () => {
    expect(new Set(CARD_BACKS.map((b) => b.id)).size).toBe(CARD_BACKS.length);
    expect(new Set(CARD_BACKS.map((b) => b.url)).size).toBe(CARD_BACKS.length);
    for (const back of CARD_BACKS) {
      expect(back.url).toBe(`assets/images/back-${back.id}@1x.png`);
    }
  });

  it("defaults to the first back", () => {
    expect(getActiveCardBack()).toBe(CARD_BACKS[0]);
  });

  it("matches the deck frame geometry, so a back lines up with faces", () => {
    // Same 110x156 frame as every deck atlas; the back image carries the same
    // 3px/4px body inset, so it never looks bigger or smaller than the cards.
    for (const deck of CARD_DECKS) {
      expect(CARD_BACK_LAYOUT.frameWidth).toBe(deck.layout.frameWidth);
      expect(CARD_BACK_LAYOUT.frameHeight).toBe(deck.layout.frameHeight);
    }
  });
});

describe("back selection", () => {
  it("switches and persists", () => {
    setActiveCardBack("purple-stars");
    expect(getActiveCardBack().id).toBe("purple-stars");
    expect(cardBackUrl()).toBe("assets/images/back-purple-stars@1x.png");
    expect(store.get("remi.cardBack")).toBe("purple-stars");
  });

  it("ignores an unknown id and keeps the current back", () => {
    setActiveCardBack("purple-stars");
    setActiveCardBack("not-a-back");
    expect(getActiveCardBack().id).toBe("purple-stars");
  });

  it("survives storage being unavailable", () => {
    delete (globalThis as any).localStorage;
    expect(() => setActiveCardBack("teal-hex")).not.toThrow();
    expect(getActiveCardBack().id).toBe("teal-hex");
  });

  it("reports a stored choice separately from the default", () => {
    // The default is not a decision, so it must not be uploaded as one.
    expect(getStoredCardBackId()).toBeNull();
    setActiveCardBack("fantasy-crest");
    expect(getStoredCardBackId()).toBe("fantasy-crest");
  });
});

describe("combining with decks", () => {
  it("keeps the back independent of the deck", () => {
    // The whole point of the split axis: changing one does not disturb the
    // other, in either order.
    setActiveCardBack("green-rosette");
    expect(getActiveCardBack().id).toBe("green-rosette");

    // A deck switch touches only the deck key.
    store.set("remi.cardDeck", "flat-night");
    expect(store.get("remi.cardBack")).toBe("green-rosette");
    expect(getActiveCardBack().id).toBe("green-rosette");
  });
});
