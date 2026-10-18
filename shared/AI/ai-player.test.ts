import { AIPlayer, AIDifficulty } from "./ai-player";
import { Card } from "./card";
import type { Suit } from "../types/card-data.types";

function c(id: string, suit: Suit, value: number): Card {
  return new Card(suit, value, true, id);
}

describe("AIPlayer meld ordering — high-Ace runs", () => {
  const ai = new AIPlayer({
    difficulty: AIDifficulty.EXPERT,
    thinkDelay: 0,
    randomness: 0,
  });

  // orderCardsInMeldAdvanced is private; reach it through the instance.
  const order = (meld: Card[]): string[] =>
    (ai as any).orderCardsInMeldAdvanced(meld).map((x: Card) => x.id);

  // Regression for the "AI meld validation failed" warning: the AI used to emit
  // K,A,Joker (joker appended past the Ace), which is always rejected. A run
  // ascends to the high Ace, so the joker must be placed in front (Q,K,A).
  test("surplus joker goes in front of K-A, never after the Ace", () => {
    const joker = c("jok", "JOKER_RED", 14);
    const king = c("k", "HEART", 13);
    const ace = c("a", "HEART", 1);

    expect(order([king, ace, joker])).toEqual(["jok", "k", "a"]);
    // Order-independent: any input order yields the same canonical output.
    expect(order([joker, king, ace])).toEqual(["jok", "k", "a"]);
    expect(order([ace, joker, king])).toEqual(["jok", "k", "a"]);
  });

  test("surplus joker is still appended when there is room above", () => {
    const joker = c("jok", "JOKER_RED", 14);
    const five = c("f", "HEART", 5);
    const six = c("s", "HEART", 6);
    const seven = c("v", "HEART", 7);

    expect(order([five, six, seven, joker])).toEqual(["f", "s", "v", "jok"]);
  });
});

describe("AIPlayer run sorting for validation — high-Ace runs", () => {
  const ai = new AIPlayer({
    difficulty: AIDifficulty.EXPERT,
    thinkDelay: 0,
    randomness: 0,
  });

  // The validation path uses a separate sorter that received the same fix.
  const order = (cards: Card[]): string[] =>
    (ai as any).sortRunCardsForValidation(cards).map((x: Card) => x.id);

  test("surplus joker goes in front of K-A, never after the Ace", () => {
    const joker = c("jok", "JOKER_RED", 14);
    const king = c("k", "HEART", 13);
    const ace = c("a", "HEART", 1);

    expect(order([king, ace, joker])).toEqual(["jok", "k", "a"]);
  });

  test("surplus joker is still appended when there is room above", () => {
    const joker = c("jok", "JOKER_RED", 14);
    const five = c("f", "HEART", 5);
    const six = c("s", "HEART", 6);
    const seven = c("v", "HEART", 7);

    expect(order([five, six, seven, joker])).toEqual(["f", "s", "v", "jok"]);
  });
});
