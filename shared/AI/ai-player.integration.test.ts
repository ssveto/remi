// shared/AI/ai-player.integration.test.ts
//
// Exercise AIPlayer against the real Remi engine (no mocks) so the two halves
// of the shared engine are validated together: solution search, meld
// determination, discard selection, and a bounded self-play game that must
// reach GAME_OVER without throwing.
import { AIPlayer, AIDifficulty } from "./ai-player";
import { Remi } from "./remi";
import { Card } from "./card";
import { MeldValidator } from "../validation/meld-validator";
import { GamePhase } from "../types/game-state.types";
import type { Suit } from "../types/card-data.types";

function card(suit: Suit, value: number, id?: string): Card {
  return new Card(suit, value, true, id);
}

function makeAI(): AIPlayer {
  return new AIPlayer({
    difficulty: AIDifficulty.EXPERT,
    thinkDelay: 0,
    randomness: 0,
  });
}

/** Advance to player 0's second cycle and install a deterministic hand. */
function remiInTurn(hand: Card[], opened: boolean[] = [false, false]): Remi {
  const remi = new Remi();
  remi.newGame(2);
  remi.endTurn();
  remi.endTurn();
  remi.restoreTurnState({
    hand,
    melds: [],
    phase: GamePhase.MELD,
    finishingCard: null,
    discardCard: null,
    playersHaveOpened: opened,
  });
  return remi;
}

describe("AIPlayer on the real Remi engine", () => {
  it("declines the discard pile during the first cycle", async () => {
    const remi = new Remi();
    remi.newGame(2);
    expect(await makeAI().shouldDrawFromDiscard(remi, 0)).toBe(false);
  });

  it("declines the finishing card unless on a fresh 14-card hand", async () => {
    const remi = new Remi();
    remi.newGame(2);
    // Starting player holds 15 cards.
    expect(await makeAI().shouldTakeFinishingCard(remi, 0)).toBe(false);

    // After taking it, it is unavailable again.
    remi.discardCard(0, remi.getPlayerHand(0)[0]);
    expect(remi.takeFinishingCard(1)).toBe(true);
    expect(await makeAI().shouldTakeFinishingCard(remi, 1)).toBe(false);
  });

  it("plans melds and a discard drawn only from the hand", async () => {
    const remi = remiInTurn([
      card("HEART", 10, "h10"),
      card("DIAMOND", 10, "d10"),
      card("SPADE", 10, "s10"),
      card("CLUB", 10, "c10"),
      card("HEART", 11, "h11"),
      card("HEART", 12, "h12"),
      card("HEART", 13, "h13"),
      card("CLUB", 2, "spare"),
    ]);

    const plan = await makeAI().planMeldAndDiscard(remi, 0);

    const handIds = new Set(remi.getPlayerHand(0).map((c) => c.id));
    expect(handIds.has(plan.cardToDiscard.id)).toBe(true);
    for (const meld of plan.meldsToLay) {
      for (const c of meld) expect(handIds.has(c.id)).toBe(true);
    }

    // The hand holds a 51+ point opening, so the AI should lay melds.
    expect(plan.meldsToLay.length).toBeGreaterThanOrEqual(1);
    const meldedIds = new Set(plan.meldsToLay.flat().map((c) => c.id));
    // The discard is never one of the melded cards.
    expect(meldedIds.has(plan.cardToDiscard.id)).toBe(false);
  });

  it("plans the same melds from a shuffled hand (positional runs ignored)", async () => {
    // Identical card set to the previous test, deliberately shuffled so the
    // 11-12-13 run is no longer physically consecutive. Order-sensitive
    // enumeration used to miss it; structured generation must not.
    const remi = remiInTurn([
      card("HEART", 13, "h13"),
      card("CLUB", 2, "spare"),
      card("DIAMOND", 10, "d10"),
      card("HEART", 11, "h11"),
      card("CLUB", 10, "c10"),
      card("SPADE", 10, "s10"),
      card("HEART", 12, "h12"),
      card("HEART", 10, "h10"),
    ]);

    const plan = await makeAI().planMeldAndDiscard(remi, 0);

    const handIds = new Set(remi.getPlayerHand(0).map((c) => c.id));
    expect(plan.meldsToLay.length).toBeGreaterThanOrEqual(1);
    for (const meld of plan.meldsToLay) {
      expect(
        MeldValidator.isValidSet(meld) || MeldValidator.isValidRun(meld),
      ).toBe(true);
      for (const c of meld) expect(handIds.has(c.id)).toBe(true);
    }

    // The hand holds a 51+ point opening, so laying should be legal.
    expect(remi.layDownMelds(0, plan.meldsToLay)).toBe(true);
    expect(remi.hasPlayerOpened(0)).toBe(true);
  });

  it("never chooses to discard a joker when a regular card is available", async () => {
    const remi = remiInTurn([
      card("HEART", 2, "h2"),
      card("DIAMOND", 5, "d5"),
      card("CLUB", 8, "c8"),
      card("SPADE", 11, "s11"),
      card("JOKER_RED", 14, "joker"),
      card("CLUB", 3, "c3"),
    ]);

    const plan = await makeAI().planMeldAndDiscard(remi, 0);
    expect(plan.cardToDiscard.suit).not.toBe("JOKER_RED");
    expect(plan.cardToDiscard.suit).not.toBe("JOKER_BLACK");
  });

  it("plans an opening it can convert into a win (deterministic end-to-end)", async () => {
    const remi = remiInTurn([
      card("HEART", 10, "h10"),
      card("DIAMOND", 10, "d10"),
      card("SPADE", 10, "s10"),
      card("CLUB", 10, "c10"),
      card("HEART", 11, "h11"),
      card("HEART", 12, "h12"),
      card("HEART", 13, "h13"),
      card("CLUB", 2, "spare"),
    ]);

    const plan = await makeAI().planMeldAndDiscard(remi, 0);
    expect(remi.layDownMelds(0, plan.meldsToLay)).toBe(true);
    expect(remi.hasPlayerOpened(0)).toBe(true);
    expect(remi.getPlayerHand(0)).toHaveLength(1);

    expect(remi.discardCard(0, plan.cardToDiscard)).toBe(true);
    expect(remi.getPhase()).toBe(GamePhase.GAME_OVER);
  });

  it("self-plays many turns without throwing or stalling", async () => {
    const remi = new Remi();
    remi.newGame(2);
    const ai = makeAI();

    const startTurn = remi.getState().turnNumber;
    let guard = 0;
    while (
      guard++ < 800 &&
      remi.getPhase() !== GamePhase.GAME_OVER &&
      remi.getState().turnNumber - startTurn < 12
    ) {
      const p = remi.getCurrentPlayer();
      const phase = remi.getPhase();

      if (phase === GamePhase.DRAW) {
        if (
          (await ai.shouldTakeFinishingCard(remi, p)) &&
          remi.takeFinishingCard(p)
        ) {
          continue;
        }
        remi.drawCard(p);
      } else if (phase === GamePhase.MELD) {
        const plan = await ai.planMeldAndDiscard(remi, p);
        if (plan.meldsToLay.length > 0) {
          remi.layDownMelds(p, plan.meldsToLay);
        }
        if (!remi.discardCard(p, plan.cardToDiscard)) {
          // Defensive: fall back to any regular card so the turn ends.
          const fallback = remi
            .getPlayerHand(p)
            .find((c) => c.suit !== "JOKER_RED" && c.suit !== "JOKER_BLACK");
          if (!fallback || !remi.discardCard(p, fallback)) break; // deadlock guard
        }
      } else {
        break;
      }
    }

    // The loop must terminate on its own, never via the deadlock guard, and
    // never by exhausting its ceiling. Either outcome is fine: the bot may play
    // the round out (GAME_OVER) or the twelve-turn window may close first. An
    // earlier version asserted exactly twelve turns, which started failing once
    // the AI got strong enough to finish the round sooner — the property worth
    // pinning is "no stall", not a turn count.
    expect(guard).toBeLessThan(800);
    const advanced = remi.getState().turnNumber - startTurn;
    expect(remi.getPhase() === GamePhase.GAME_OVER || advanced >= 12).toBe(
      true,
    );
    expect(advanced).toBeGreaterThan(0);
  });
});
