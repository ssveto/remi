// shared/scoring/round-scoring.test.ts
import {
  applyPredictionScoring,
  calculateHandPenalty,
  calculateRoundScores,
  DEADWOOD_NOT_OPENED_PENALTY,
  nextPredictionStreak,
  predictionPointsForStreak,
  PREDICTION_POINTS,
} from "./round-scoring";
import type { CardData } from "../types/card-data.types";

function card(
  suit: CardData["suit"],
  value: number,
  id = `${suit}-${value}`,
): CardData {
  return { id, suit, value, isFaceUp: true };
}

describe("calculateHandPenalty", () => {
  it("charges a flat penalty to unopened players regardless of hand", () => {
    expect(calculateHandPenalty(false, [card("HEART", 13)])).toBe(
      DEADWOOD_NOT_OPENED_PENALTY,
    );
    expect(calculateHandPenalty(false, [])).toBe(DEADWOOD_NOT_OPENED_PENALTY);
  });

  it("sums card points for opened players, jokers at 25", () => {
    const hand = [card("HEART", 9), card("SPADE", 1), card("JOKER_RED", 14)];
    expect(calculateHandPenalty(true, hand)).toBe(9 + 10 + 25);
  });
});

describe("calculateRoundScores", () => {
  const players = ["a", "b", "c"];

  function hands(map: Record<string, CardData[]>): Map<string, CardData[]> {
    return new Map(Object.entries(map));
  }

  it("normal win: fixed -40 for winner, deadwood for losers", () => {
    const scores = calculateRoundScores(
      players,
      "a",
      hands({
        a: [],
        b: [card("HEART", 5)], // 5
        c: [card("SPADE", 13)], // 10
      }),
      (p) => p !== "c", // "c" never opened → flat 100
      { usedFinishingCard: false, openedAndFinished: false },
    );

    expect(scores.get("a")).toBe(-40);
    expect(scores.get("b")).toBe(5);
    expect(scores.get("c")).toBe(100);
  });

  it("finishing-card win: winner -100, losers doubled", () => {
    const scores = calculateRoundScores(
      players,
      "a",
      hands({ a: [], b: [card("HEART", 5)], c: [] }),
      () => true,
      { usedFinishingCard: true, openedAndFinished: false },
    );

    expect(scores.get("a")).toBe(-100);
    expect(scores.get("b")).toBe(10);
    expect(scores.get("c")).toBe(0);
  });

  it("open-and-finish win: winner -140, losers doubled", () => {
    const scores = calculateRoundScores(
      players,
      "a",
      hands({ a: [], b: [card("HEART", 5)], c: [] }),
      () => true,
      { usedFinishingCard: false, openedAndFinished: true },
    );

    expect(scores.get("a")).toBe(-140);
    expect(scores.get("b")).toBe(10);
  });
});

describe("prediction scoring", () => {
  it("escalates stakes by streak then caps at 10", () => {
    expect(PREDICTION_POINTS).toEqual([5, 7, 9, 10]);
    expect(predictionPointsForStreak(0)).toBe(5);
    expect(predictionPointsForStreak(1)).toBe(7);
    expect(predictionPointsForStreak(2)).toBe(9);
    expect(predictionPointsForStreak(3)).toBe(10);
    expect(predictionPointsForStreak(99)).toBe(10);
  });

  it("advances the streak on a hit (capped) and resets on a miss", () => {
    expect(nextPredictionStreak(0, true)).toBe(1);
    expect(nextPredictionStreak(2, true)).toBe(3);
    expect(nextPredictionStreak(3, true)).toBe(3);
    expect(nextPredictionStreak(3, false)).toBe(0);
  });

  it("subtracts on a correct prediction and adds on a wrong one", () => {
    const players = ["a", "b", "c"];
    const scores = new Map([
      ["a", -40],
      ["b", 30],
      ["c", 100],
    ]);

    // "a" (winner) and "b" predicted; "c" did not.
    applyPredictionScoring(
      players,
      "a",
      scores,
      new Map([
        ["a", true],
        ["b", true],
        ["c", false],
      ]),
      new Map([
        ["a", 1], // stake 7
        ["b", 0], // stake 5
      ]),
    );

    expect(scores.get("a")).toBe(-47); // -40 - 7
    expect(scores.get("b")).toBe(35); // 30 + 5
    expect(scores.get("c")).toBe(100); // untouched
  });
});
