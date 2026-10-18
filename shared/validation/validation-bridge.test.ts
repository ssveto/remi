// validation-bridge.test.ts
import { ValidationBridge } from "./validation-bridge";
import { Card } from "../AI/card"; // adjust path
import type { Suit } from "../types/card-data.types";

// Helper to create a Card instance (mock as needed)
function createCard(id: string, suit: Suit, value: number): Card {
  const card = new Card(suit, value);
  card.id = id;
  return card;
}

describe("ValidationBridge", () => {
  test("isValidSet delegates correctly", () => {
    const cards = [
      createCard("c1", "HEART", 10),
      createCard("c2", "DIAMOND", 10),
      createCard("c3", "CLUB", 10),
    ];
    expect(ValidationBridge.isValidSet(cards)).toBe(true);
  });

  test("splitIntoMeldGroups returns Card[] arrays, not CardData[]", () => {
    const cards = [
      createCard("c1", "HEART", 5),
      createCard("c2", "HEART", 6),
      createCard("c3", "HEART", 7),
    ];
    const groups = ValidationBridge.splitIntoMeldGroups(cards);
    expect(groups).toHaveLength(1);
    expect(groups[0][0]).toBeInstanceOf(Card);
    expect(groups[0].map((c) => c.id)).toEqual(["c1", "c2", "c3"]);
  });
});

test("sortRunCards preserves original card objects", () => {
  const cards = [
    createCard("c1", "HEART", 10),
    createCard("c2", "HEART", 8),
    createCard("c3", "HEART", 9),
  ];
  const sorted = ValidationBridge.sortRunCards(cards);
  // Sorted should be 8,9,10
  expect(sorted.map((c) => c.id)).toEqual(["c2", "c3", "c1"]);
  // Each object should be identical (same reference)
  expect(sorted[0]).toBe(cards[1]);
  expect(sorted[1]).toBe(cards[2]);
  expect(sorted[2]).toBe(cards[0]);
});

test("sortRunCards moves a surplus joker in front of a high-Ace run (Q-K-A)", () => {
  const joker = createCard("jok", "JOKER_RED", 14);
  const king = createCard("k", "HEART", 13);
  const ace = createCard("a", "HEART", 1);
  const sorted = ValidationBridge.sortRunCards([king, ace, joker]);
  expect(sorted.map((c) => c.id)).toEqual(["jok", "k", "a"]);
  expect(ValidationBridge.isValidRun(sorted)).toBe(true);
});

test("splitIntoMeldGroups with empty array returns empty", () => {
  expect(ValidationBridge.splitIntoMeldGroups([])).toEqual([]);
});

test("isValidMeld with one card returns false", () => {
  const card = createCard("c1", "HEART", 5);
  expect(ValidationBridge.isValidMeld([card])).toBe(false);
});

test("getJokerValueInMeld works", () => {
  const joker = createCard("j1", "JOKER_RED", 14);
  const run = [
    createCard("c1", "HEART", 8),
    createCard("c2", "HEART", 9),
    joker,
  ];
  const points = ValidationBridge.getJokerValueInMeld(joker, run);
  expect(points).toBe(10); // assumes joker becomes 10
});
