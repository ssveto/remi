// shared/AI/ai-player.legality.test.ts
//
// Every plan a bot returns must be *legal*: the engine has to accept the draw,
// the melds and the discard, in that order, with no rescue. This is the
// invariant whose absence let EASY strand a turn on 969 of 970 discard-pile
// draws (it took a card it would never lay off, then could not discard while
// that card was unused).
//
// The suite drives the real engine, so a regression shows up as a rejected
// move rather than as a subtly worse bot.
import { afterEach, describe, expect, it } from "@jest/globals";
import { AIPlayer, AIDifficulty } from "./ai-player";
import { Remi } from "./remi";
import { GamePhase } from "../types/game-state.types";

/**
 * Seed `Math.random`, which the deck shuffle uses.
 *
 * Without this the suite depends on whatever hands the shuffle produced and a
 * failure cannot be reproduced. The bot's own RNG is fixed separately, so a
 * seed pins the entire run.
 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const realRandom = Math.random;
afterEach(() => {
  Math.random = realRandom;
});

function makeAI(difficulty: AIDifficulty): AIPlayer {
  return new AIPlayer({
    difficulty,
    thinkDelay: 0,
    randomness: 0,
    // Deterministic: a failure here must be reproducible.
    rng: () => 0.5,
  });
}

interface Tally {
  turns: number;
  pileDraws: number;
  rejectedDiscards: number;
  rejectedMelds: number;
  rejectedDraws: number;
}

/**
 * Play whole rounds, applying each plan exactly as the server does: draw, lay
 * melds, lay off, discard. Any rejection is a bug in the planner.
 */
async function playRounds(
  difficulty: AIDifficulty,
  rounds: number,
  seed = 1,
): Promise<Tally> {
  Math.random = mulberry32(seed);
  const tally: Tally = {
    turns: 0,
    pileDraws: 0,
    rejectedDiscards: 0,
    rejectedMelds: 0,
    rejectedDraws: 0,
  };

  for (let round = 0; round < rounds; round++) {
    const remi = new Remi();
    remi.newGame(4);
    // A new AI per round: this test is about legality, not about long-run state.
    const ais = Array.from({ length: 4 }, () => makeAI(difficulty));

    for (let guard = 0; guard < 2500; guard++) {
      if (remi.getPhase() === GamePhase.GAME_OVER) break;
      const player = remi.getCurrentPlayer();
      const ai = ais[player];

      if (remi.getPhase() === GamePhase.DRAW) {
        // The dealer already holds the extra card, so there is nothing to draw.
        if (remi.getPlayerHand(player).length >= 15) {
          remi.endTurn();
          continue;
        }
        if (
          (await ai.shouldTakeFinishingCard(remi, player)) &&
          remi.takeFinishingCard(player)
        ) {
          continue;
        }

        const fromDiscard = await ai.shouldDrawFromDiscard(remi, player);
        if (fromDiscard) tally.pileDraws++;
        const drawn = fromDiscard
          ? remi.drawFromDiscard(player)
          : remi.drawCard(player);
        if (!drawn) {
          tally.rejectedDraws++;
          remi.endTurn();
        }
        continue;
      }

      tally.turns++;
      const plan = await ai.planMeldAndDiscard(remi, player);

      if (plan.meldsToLay.length > 0) {
        if (!remi.layDownMelds(player, plan.meldsToLay)) tally.rejectedMelds++;
      }
      for (const addition of plan.cardsToAddToMelds ?? []) {
        const meld = remi.getPlayerMelds(addition.meldOwner)[
          addition.meldIndex
        ];
        if (!meld) continue;
        remi.addCardToMeld(
          player,
          addition.card,
          addition.meldOwner,
          addition.meldIndex,
        );
      }

      if (!remi.discardCard(player, plan.cardToDiscard)) {
        tally.rejectedDiscards++;
        // Keep the round moving so the tally can finish.
        const hand = remi.getPlayerHand(player);
        const regular = hand.find((c) => !c.isJoker);
        if (!regular || !remi.discardCard(player, regular)) remi.endTurn();
      }
    }
  }

  return tally;
}

describe("AI plans are legal on the real engine", () => {
  for (const difficulty of Object.values(AIDifficulty)) {
    it(`${difficulty}: never produces a rejected move`, async () => {
      const tally = await playRounds(difficulty, 3);

      expect(tally.turns).toBeGreaterThan(10);
      expect(tally.rejectedMelds).toBe(0);
      expect(tally.rejectedDiscards).toBe(0);
      // A refused draw is the engine's own end-of-pile rule (the shoe can run
      // out near the end of a round) and is not a planning failure — the server
      // answers it with forceNextTurn. Deliberately not asserted here.
    }, 60_000);
  }

  it("EASY still uses the discard pile it takes from", async () => {
    // The regression this guards: EASY accepted a pile card it could only lay
    // off, never laid it off, and then could not discard at all. It must now
    // take the card *and* place it.
    const tally = await playRounds(AIDifficulty.EASY, 3);
    expect(tally.pileDraws).toBeGreaterThan(0);
    expect(tally.rejectedDiscards).toBe(0);
  }, 60_000);
});
