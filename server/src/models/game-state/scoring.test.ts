import { describe, expect, it } from "@jest/globals";
import {
  type CardData,
  DEADWOOD_NOT_OPENED_PENALTY,
  calculateHandPenalty,
} from "../../../../shared";
import {
  applyPredictionScoringForRound,
  calculateDeadwood,
  scoreRoundEnd,
} from "./scoring";

function card(id: string, suit: CardData["suit"], value: number): CardData {
  return { id, suit, value, isFaceUp: true };
}

const hand = (value: number) => [card(`c${value}`, "HEART", value)];

describe("scoreRoundEnd", () => {
  it("scores the winner and penalises losers", () => {
    const playerOrder = ["p1", "p2"];
    const hands = new Map<string, readonly CardData[]>([
      ["p1", hand(5)],
      ["p2", hand(7)],
    ]);

    const scores = scoreRoundEnd({
      playerOrder,
      winnerId: "p1",
      hands,
      hasOpened: () => true,
      usedFinishingCard: false,
      openedAndFinished: false,
    });

    expect(scores.get("p1")).toBe(-40);
    expect(scores.get("p2")).toBe(calculateHandPenalty(true, hand(7)));
  });

  it("pays the not-opened flat penalty", () => {
    const scores = scoreRoundEnd({
      playerOrder: ["p1", "p2"],
      winnerId: "p1",
      hands: new Map([["p2", hand(7)]]),
      hasOpened: () => false,
      usedFinishingCard: false,
      openedAndFinished: false,
    });

    expect(scores.get("p2")).toBe(DEADWOOD_NOT_OPENED_PENALTY);
  });

  it("doubles loser penalties when the winner used the finishing card", () => {
    const scores = scoreRoundEnd({
      playerOrder: ["p1", "p2"],
      winnerId: "p1",
      hands: new Map([["p2", hand(7)]]),
      hasOpened: () => true,
      usedFinishingCard: true,
      openedAndFinished: false,
    });

    expect(scores.get("p1")).toBe(-100);
    expect(scores.get("p2")).toBe(calculateHandPenalty(true, hand(7)) * 2);
  });

  it("scores the open-and-finish bonus", () => {
    const scores = scoreRoundEnd({
      playerOrder: ["p1", "p2"],
      winnerId: "p1",
      hands: new Map([["p2", hand(7)]]),
      hasOpened: () => true,
      usedFinishingCard: true,
      openedAndFinished: true,
    });

    expect(scores.get("p1")).toBe(-140);
    expect(scores.get("p2")).toBe(calculateHandPenalty(true, hand(7)) * 2);
  });
});

describe("calculateDeadwood", () => {
  it("returns the flat penalty for an unopened player", () => {
    expect(calculateDeadwood(false, hand(7))).toBe(DEADWOOD_NOT_OPENED_PENALTY);
  });

  it("sums card points for an opened player", () => {
    expect(calculateDeadwood(true, hand(7))).toBe(
      calculateHandPenalty(true, hand(7)),
    );
  });
});

describe("applyPredictionScoringForRound", () => {
  it("rewards a correct prediction and advances the streak", () => {
    const roundScores = new Map([["p1", -40]]);
    const streaks = new Map([["p1", 0]]);

    applyPredictionScoringForRound({
      playerOrder: ["p1"],
      winnerId: "p1",
      roundScores,
      roundPredictions: new Map([["p1", true]]),
      predictionStreaks: streaks,
    });

    expect(roundScores.get("p1")).toBe(-45);
    expect(streaks.get("p1")).toBe(1);
  });

  it("punishes a wrong prediction and resets the streak", () => {
    const roundScores = new Map([["p1", 20]]);
    const streaks = new Map([["p1", 2]]);

    applyPredictionScoringForRound({
      playerOrder: ["p1"],
      winnerId: "p2",
      roundScores,
      roundPredictions: new Map([["p1", true]]),
      predictionStreaks: streaks,
    });

    expect(roundScores.get("p1")).toBe(29);
    expect(streaks.get("p1")).toBe(0);
  });

  it("leaves non-predictors untouched", () => {
    const roundScores = new Map([["p1", 20]]);
    const streaks = new Map([["p1", 3]]);

    applyPredictionScoringForRound({
      playerOrder: ["p1"],
      winnerId: "p1",
      roundScores,
      roundPredictions: new Map([["p1", false]]),
      predictionStreaks: streaks,
    });

    expect(roundScores.get("p1")).toBe(20);
    expect(streaks.get("p1")).toBe(3);
  });
});
