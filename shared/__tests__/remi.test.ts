import { GameEventType } from "../AI/game-event";
import { Remi } from "../AI/remi";
import { GamePhase } from "../types/game-state.types";

describe("Remi engine (single-player)", () => {
  describe("newGame", () => {
    it("rotates the starting player when given startingPlayer", () => {
      const remi = new Remi();
      remi.newGame(4, 2);
      expect(remi.getState().currentPlayer).toBe(2);
    });

    it("deals 14 cards each, plus the extra starting draw, and selects a finishing card", () => {
      const remi = new Remi();
      remi.newGame(3);
      const state = remi.getState();
      // The starting player (index 0) receives one extra card.
      expect(state.handSizes).toEqual([15, 14, 14]);
      expect(remi.getFinishingCard()).not.toBeNull();
    });
  });

  describe("deck exhaustion (B1)", () => {
    it("recycles the discard pile instead of running out of cards", () => {
      const remi = new Remi();
      remi.newGame(2);
      const initialDrawPile = remi.getState().drawPileSize;
      let draws = 0;

      // Drive whole turns (draw when in DRAW, then discard) until we have drawn
      // more than the opening deck size — which can only happen via a recycle.
      for (let i = 0; i < 2000 && draws <= initialDrawPile + 2; i++) {
        const state = remi.getState();
        if (state.phase === GamePhase.GAME_OVER) break;
        const player = state.currentPlayer;

        if (state.phase === GamePhase.DRAW) {
          if (!remi.drawCard(player)) break;
          draws++;
        }

        const hand = remi.getPlayerHand(player);
        if (hand.length === 0) break;
        const discard = hand.find((c) => !c.isJoker) ?? hand[0];
        remi.discardCard(player, discard);
      }

      expect(draws).toBeGreaterThan(initialDrawPile);
    });
  });

  describe("scoring flags (B4)", () => {
    it("reports usedFinishingCard and openedAndFinished on GAME_OVER", () => {
      const remi = new Remi();
      const events: any[] = [];
      remi.on(GameEventType.GAME_OVER, (e) => events.push(e));
      remi.newGame(2);

      // The starting player already drew, so discard to pass the turn.
      const starter = remi.getCurrentPlayer();
      const starterHand = remi.getPlayerHand(starter);
      remi.discardCard(
        starter,
        starterHand.find((c) => !c.isJoker)!,
      );

      const next = remi.getCurrentPlayer();
      expect(remi.getState().phase).toBe(GamePhase.DRAW);
      expect(remi.takeFinishingCard(next)).toBe(true);

      // endGame is TS-private; reach it to exercise the GAME_OVER payload.
      (remi as any).endGame(next);

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        type: GameEventType.GAME_OVER,
        winner: next,
        usedFinishingCard: true,
        openedAndFinished: false,
      });
      expect(Array.isArray(events[0].scores)).toBe(true);
      expect(remi.getState().phase).toBe(GamePhase.GAME_OVER);
    });
  });
});
