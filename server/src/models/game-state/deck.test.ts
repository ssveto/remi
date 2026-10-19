import { afterEach, describe, expect, it, jest } from "@jest/globals";
import type { CardData } from "../../../../shared";
import {
  createStandardDeck,
  handNeedsReshuffle,
  pickFinishingCard,
  shuffleInPlace,
} from "./deck";

function card(id: string, suit: CardData["suit"], value: number): CardData {
  return { id, suit, value, isFaceUp: false };
}

function idGenerator() {
  let n = 0;
  return () => `card_${++n}`;
}

describe("createStandardDeck", () => {
  it("builds 54 cards per deck in the original order", () => {
    const deck = createStandardDeck(1, idGenerator());

    expect(deck).toHaveLength(54);
    expect(deck[0]).toMatchObject({ suit: "HEART", value: 1, isFaceUp: false });
    expect(deck[12]).toMatchObject({ suit: "HEART", value: 13 });
    expect(deck[13]).toMatchObject({ suit: "DIAMOND", value: 1 });
    expect(deck[51]).toMatchObject({ suit: "CLUB", value: 13 });
    expect(deck[52]).toMatchObject({ suit: "JOKER_RED", value: 14 });
    expect(deck[53]).toMatchObject({ suit: "JOKER_BLACK", value: 14 });
  });

  it("scales with the requested number of decks and keeps ids unique", () => {
    const deck = createStandardDeck(3, idGenerator());

    expect(deck).toHaveLength(162);
    expect(new Set(deck.map((c) => c.id)).size).toBe(162);
  });
});

describe("shuffleInPlace", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("preserves every element", () => {
    const items = Array.from({ length: 54 }, (_, i) => i);

    shuffleInPlace(items);

    expect(items).toHaveLength(54);
    expect([...items].sort((a, b) => a - b)).toEqual(
      Array.from({ length: 54 }, (_, i) => i),
    );
  });

  it("swaps deterministically when the RNG is pinned", () => {
    jest.spyOn(Math, "random").mockReturnValue(0);
    const items = [1, 2, 3, 4];

    shuffleInPlace(items);

    // Every iteration swaps with index 0, rotating the array.
    expect(items).toEqual([2, 3, 4, 1]);
  });

  it("is a no-op for 0 or 1 elements", () => {
    const empty: number[] = [];
    const single = [1];

    shuffleInPlace(empty);
    shuffleInPlace(single);

    expect(empty).toEqual([]);
    expect(single).toEqual([1]);
  });
});

describe("handNeedsReshuffle", () => {
  it("flags a single card type appearing three times", () => {
    const hand = [
      card("a", "HEART", 5),
      card("b", "HEART", 5),
      card("c", "HEART", 5),
    ];

    expect(handNeedsReshuffle(hand)).toBe(true);
  });

  it("flags three distinct pairs", () => {
    const hand = [
      card("a", "HEART", 5),
      card("b", "HEART", 5),
      card("c", "SPADE", 7),
      card("d", "SPADE", 7),
      card("e", "CLUB", 9),
      card("f", "CLUB", 9),
    ];

    expect(handNeedsReshuffle(hand)).toBe(true);
  });

  it("accepts two pairs plus singles", () => {
    const hand = [
      card("a", "HEART", 5),
      card("b", "HEART", 5),
      card("c", "SPADE", 7),
      card("d", "SPADE", 7),
      card("e", "CLUB", 9),
      card("f", "DIAMOND", 11),
    ];

    expect(handNeedsReshuffle(hand)).toBe(false);
  });

  it("ignores jokers", () => {
    const hand = [
      card("a", "JOKER_RED", 14),
      card("b", "JOKER_RED", 14),
      card("c", "JOKER_BLACK", 14),
    ];

    expect(handNeedsReshuffle(hand)).toBe(false);
  });

  it("returns false for an empty hand", () => {
    expect(handNeedsReshuffle([])).toBe(false);
  });
});

describe("pickFinishingCard", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("returns a non-joker with its index in the pile", () => {
    jest.spyOn(Math, "random").mockReturnValue(0);
    const pile = [
      card("j", "JOKER_RED", 14),
      card("h5", "HEART", 5),
      card("s3", "SPADE", 3),
    ];

    const picked = pickFinishingCard(pile);

    expect(picked?.card).toEqual(card("h5", "HEART", 5));
    expect(picked?.index).toBe(1);
  });

  it("can pick the last non-joker", () => {
    jest.spyOn(Math, "random").mockReturnValue(0.999);
    const pile = [
      card("j", "JOKER_BLACK", 14),
      card("h5", "HEART", 5),
      card("s3", "SPADE", 3),
    ];

    expect(pickFinishingCard(pile)?.index).toBe(2);
  });

  it("returns null when the pile holds only jokers", () => {
    const pile = [card("j1", "JOKER_RED", 14), card("j2", "JOKER_BLACK", 14)];

    expect(pickFinishingCard(pile)).toBeNull();
  });
});
