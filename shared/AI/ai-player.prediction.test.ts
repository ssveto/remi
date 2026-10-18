// shared/AI/ai-player.prediction.test.ts
//
// Covers the AI's "should I bet that I'll win this round?" heuristic. It hangs
// off the same meld solver used for opening decisions, so a hand that can open
// strongly should bet and a hand that cannot should not.
import { Remi } from "./remi";
import { Card } from "./card";
import { AIPlayer, AIDifficulty } from "./ai-player";
import { GamePhase } from "../types/game-state.types";
import type { Suit } from "../types/card-data.types";

function card(suit: Suit, value: number): Card {
  return new Card(suit, value, true, `${suit}_${value}`);
}

/** 14-card hand that opens with a 45-point run plus a 30-point king set. */
function strongHand(): Card[] {
  return [
    card("SPADE", 5),
    card("SPADE", 6),
    card("SPADE", 7),
    card("SPADE", 8),
    card("SPADE", 9),
    card("SPADE", 10),
    card("HEART", 13),
    card("DIAMOND", 13),
    card("CLUB", 13),
    card("HEART", 2),
    card("CLUB", 3),
    card("DIAMOND", 4),
    card("SPADE", 2),
    card("HEART", 3),
  ];
}

/** 14-card hand with no meld of three or more. */
function weakHand(): Card[] {
  return [
    card("HEART", 2),
    card("SPADE", 2),
    card("HEART", 5),
    card("SPADE", 5),
    card("CLUB", 9),
    card("DIAMOND", 9),
    card("HEART", 12),
    card("SPADE", 12),
    card("CLUB", 4),
    card("DIAMOND", 6),
    card("HEART", 7),
    card("SPADE", 8),
    card("CLUB", 10),
    card("DIAMOND", 11),
  ];
}

function remiWithHand(hand: Card[]): Remi {
  const remi = new Remi();
  remi.newGame(2);
  remi.restoreTurnState({
    hand,
    melds: [],
    phase: GamePhase.MELD,
    finishingCard: null,
    discardCard: null,
  });
  return remi;
}

describe("AIPlayer.shouldPredictWin", () => {
  const ai = new AIPlayer({
    difficulty: AIDifficulty.EXPERT,
    thinkDelay: 0,
    randomness: 0,
  });

  it("bets on a hand with a strong opening", async () => {
    const remi = remiWithHand(strongHand());
    await expect(ai.shouldPredictWin(remi, 0)).resolves.toBe(true);
  });

  it("declines on a hand that cannot open", async () => {
    const remi = remiWithHand(weakHand());
    await expect(ai.shouldPredictWin(remi, 0)).resolves.toBe(false);
  });

  it("does not bet once the hand is past the full-hand window", async () => {
    const remi = remiWithHand([card("SPADE", 5), card("SPADE", 6)]);
    await expect(ai.shouldPredictWin(remi, 0)).resolves.toBe(false);
  });
});
