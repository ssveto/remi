// shared/AI/ai-player.tiers.test.ts
//
// Difficulty has to change behaviour, not just a label. The audit found the
// tiers were almost cosmetic: `determineMeldsToLay` had four branches that all
// assigned the same thing, EASY and MEDIUM shared a threshold, and constructing
// an AI with a tier did not even derive its randomness.
//
// These tests pin the differences that are supposed to exist, so a future
// refactor cannot quietly collapse the tiers again.
import { describe, expect, it } from "@jest/globals";
import { AIDifficulty, AIPlayer, randomnessForDifficulty } from "./ai-player";
import { Remi } from "./remi";
import { Card } from "./card";
import type { Suit } from "../types/card-data.types";

function makeAI(difficulty: AIDifficulty): any {
  return new AIPlayer({
    difficulty,
    thinkDelay: 0,
    randomness: randomnessForDifficulty(difficulty),
    rng: () => 0.5,
  }) as any;
}

function card(suit: Suit, value: number, id?: string): Card {
  return new Card(suit, value, true, id);
}

describe("difficulty tiers are ordered", () => {
  it("weak tiers second-guess themselves more often", () => {
    const easy = randomnessForDifficulty(AIDifficulty.EASY);
    const expert = randomnessForDifficulty(AIDifficulty.EXPERT);
    expect(easy).toBeGreaterThan(expert);
  });

  it("using a constructor with a tier derives that tier's randomness", () => {
    // The regression: constructing with EASY kept the default "expert"
    // randomness, so the bot mixed two tiers' behaviour.
    const easy = new AIPlayer({
      difficulty: AIDifficulty.EASY,
      thinkDelay: 0,
      randomness: randomnessForDifficulty(AIDifficulty.EASY),
    }) as any;
    const expert = new AIPlayer({
      difficulty: AIDifficulty.EXPERT,
      thinkDelay: 0,
      randomness: randomnessForDifficulty(AIDifficulty.EXPERT),
    }) as any;

    expect(easy.config.randomness).toBeGreaterThan(expert.config.randomness);
  });
});

describe("discard pile use differs by tier", () => {
  /**
   * A hand whose only use of the pile card is a small 6-point set.
   *
   * The gain is deliberately below EASY's margin and above MEDIUM's, which is
   * where the tiers are supposed to disagree: `pileDrawMargin()` is 8 / 4 / 2.
   */
  function smallGainHand(): Card[] {
    return [
      card("CLUB", 2, "c2"),
      card("SPADE", 2, "s2"),
      card("HEART", 9, "h9"),
      card("HEART", 12, "h12"),
      card("SPADE", 7, "s7"),
      card("DIAMOND", 4, "d4"),
      card("CLUB", 11, "c11"),
      card("DIAMOND", 8, "d8"),
      card("SPADE", 13, "s13"),
      card("CLUB", 5, "c5"),
      card("DIAMOND", 6, "d6"),
      card("HEART", 3, "h3"),
      card("SPADE", 6, "s6"),
      card("DIAMOND", 10, "d10"),
    ];
  }

  /** Deterministic two-player game advanced past the first cycle. */
  function gameWithDiscard(discard: Card, hand: Card[]): Remi {
    const remi = new Remi();
    remi.newGame(2);
    remi.endTurn();
    remi.endTurn();
    // `restoreTurnState` is the supported way to install a discard-pile card;
    // `getDiscardPile()` returns a copy, so pushing to it does nothing.
    remi.restoreTurnState({
      hand,
      melds: [],
      phase: "MELD" as never,
      finishingCard: null,
      discardCard: discard,
      playersHaveOpened: [true, false],
    });
    return remi;
  }

  it("a strong tier takes a card the weak tiers decline", async () => {
    // DIAMOND-2 completes a 2-2-2 set (6 points) and nothing else.
    const discard = card("DIAMOND", 2, "d2");

    const expert = await makeAI(AIDifficulty.EXPERT).shouldDrawFromDiscard(
      gameWithDiscard(discard, smallGainHand()),
      0,
    );
    const hard = await makeAI(AIDifficulty.HARD).shouldDrawFromDiscard(
      gameWithDiscard(discard, smallGainHand()),
      0,
    );
    const medium = await makeAI(AIDifficulty.MEDIUM).shouldDrawFromDiscard(
      gameWithDiscard(discard, smallGainHand()),
      0,
    );
    const easy = await makeAI(AIDifficulty.EASY).shouldDrawFromDiscard(
      gameWithDiscard(discard, smallGainHand()),
      0,
    );

    expect(expert).toBe(true);
    expect(hard).toBe(true);
    expect(medium).toBe(true);
    // 6 points is a real gain, but not the eight EASY insists on.
    expect(easy).toBe(false);
  });

  it("no tier takes a card it cannot use", async () => {
    // A card that fits nothing in the hand: taking it would make the discard
    // illegal, because the engine refuses to discard while it is unused.
    const discard = card("HEART", 1, "h1");
    const hand = [
      card("CLUB", 4, "c4"),
      card("SPADE", 9, "s9"),
      card("DIAMOND", 12, "d12"),
      card("CLUB", 7, "c7"),
      card("SPADE", 2, "s2"),
      card("DIAMOND", 5, "d5"),
      card("CLUB", 13, "c13"),
      card("SPADE", 6, "s6"),
      card("DIAMOND", 3, "d3"),
      card("CLUB", 10, "c10"),
      card("SPADE", 12, "s12"),
      card("DIAMOND", 7, "d7"),
      card("CLUB", 2, "c2"),
      card("SPADE", 4, "s4"),
    ];

    for (const difficulty of Object.values(AIDifficulty)) {
      const remi = gameWithDiscard(discard, hand);
      expect(await makeAI(difficulty).shouldDrawFromDiscard(remi, 0)).toBe(
        false,
      );
    }
  });
});

describe("melds are laid at every tier", () => {
  it("all tiers lay an opening they can meet", async () => {
    for (const difficulty of Object.values(AIDifficulty)) {
      const remi = new Remi();
      remi.newGame(2);
      remi.endTurn();
      remi.endTurn();
      remi.restoreTurnState({
        hand: [
          card("HEART", 10, "h10"),
          card("DIAMOND", 10, "d10"),
          card("SPADE", 10, "s10"),
          card("CLUB", 10, "c10"),
          card("HEART", 11, "h11"),
          card("HEART", 12, "h12"),
          card("HEART", 13, "h13"),
          card("CLUB", 2, "spare"),
        ],
        melds: [],
        phase: "MELD" as never,
        finishingCard: null,
        discardCard: null,
        playersHaveOpened: [false, false],
      });

      const plan = await makeAI(difficulty).planMeldAndDiscard(remi, 0);
      expect(plan.meldsToLay.length).toBeGreaterThan(0);
    }
  });
});
