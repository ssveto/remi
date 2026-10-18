// server/src/game/RemiGameStateAdapter.test.ts
//
// Wiring tests for the RemiGameStateAdapter against a *real* ServerGameState
// (no mocks). This is the bridge the server AI uses, so index<->id mapping and
// mutation delegation are the important behaviours to lock down.
import { RemiGameStateAdapter } from "./RemiGameStateAdapter";
import { ServerGameState } from "../models/ServerGameState";
import { Card } from "../../../shared/AI/card";
import { GamePhase, isJoker } from "../../../shared";

const ids = ["p1", "p2"];
const names = new Map([
  ["p1", "Player 1"],
  ["p2", "Player 2"],
]);

function newGame(): { game: ServerGameState; adapter: RemiGameStateAdapter } {
  const game = new ServerGameState(ids, names);
  const adapter = new RemiGameStateAdapter(game, ids);
  return { game, adapter };
}

function card(suit: string, value: number, id: string): Card {
  return new Card(suit as any, value, false, id);
}

function setHand(game: ServerGameState, playerId: string, cards: Card[]): void {
  const hand = (game as any).getPlayerHand(playerId);
  hand.length = 0;
  hand.push(...cards.map((c) => c.toCardData()));
}

function playTurn(game: ServerGameState, pid: string): void {
  if (game.getState(pid).phase === GamePhase.DRAW) {
    game.drawCard(pid);
  }
  game.skipMeld(pid);
  const hand = game.getState(pid).myHand ?? [];
  const discard =
    [...hand].reverse().find((c) => !isJoker(c)) ?? hand[hand.length - 1];
  game.discardCard(pid, discard.id);
}

function completeFirstCycle(game: ServerGameState): void {
  ids.forEach((pid) => playTurn(game, pid));
}

describe("RemiGameStateAdapter", () => {
  it("exposes the current player index and phase from the underlying state", () => {
    const { game, adapter } = newGame();
    expect(adapter.getCurrentPlayer()).toBe(0);
    expect(adapter.getPhase()).toBe(GamePhase.MELD);

    playTurn(game, "p1");
    expect(adapter.getCurrentPlayer()).toBe(1);
    expect(adapter.getPhase()).toBe(GamePhase.DRAW);
  });

  it("maps index-based hand access to the real player's Card objects", () => {
    const { game, adapter } = newGame();
    setHand(game, "p1", [card("HEART", 5, "H5"), card("JOKER_RED", 14, "J1")]);

    const hand = adapter.getPlayerHand(0);
    expect(hand.map((c) => c.id)).toEqual(["H5", "J1"]);
    // A fresh Card instance is returned, not the internal CardData.
    expect(hand[0]).toBeInstanceOf(Card);
  });

  it("reports the draw pile, discard pile and finishing card", () => {
    const { game, adapter } = newGame();
    const snapshot = adapter.getState();
    expect(snapshot.drawPileSize).toBeGreaterThan(0);
    // `getState()` satisfies the shared GameStateSnapshot, which requires a
    // discard-pile size alongside the top card.
    const discard = adapter.getDiscardPile();
    expect(snapshot.discardPileSize).toBe(discard.length);
    expect(snapshot.topDiscardCard).toBe(discard[discard.length - 1] ?? null);
    expect(adapter.getFinishingCard()).toBeInstanceOf(Card);
    expect(adapter.hasDrawnFinishingCard()).toBe(false);
    expect(adapter.peekDeckCard()).toBeInstanceOf(Card);
  });

  describe("mutations", () => {
    it("lays melds through the adapter and opens the player", () => {
      const { game, adapter } = newGame();
      completeFirstCycle(game);
      game.drawCard("p1");

      const tens = [
        card("HEART", 10, "H10"),
        card("DIAMOND", 10, "D10"),
        card("SPADE", 10, "S10"),
      ];
      const kings = [
        card("HEART", 13, "H13"),
        card("DIAMOND", 13, "D13"),
        card("SPADE", 13, "S13"),
      ];
      setHand(game, "p1", [...tens, ...kings, card("CLUB", 2, "C2")]);

      expect(adapter.layDownMelds(0, [tens, kings])).toBe(true);
      expect(adapter.hasPlayerOpened(0)).toBe(true);
      expect(adapter.getPlayerHand(0)).toHaveLength(1);
      expect(adapter.getPlayerMelds(0)).toHaveLength(2);
      expect(adapter.getState().playersHaveOpened).toEqual([true, false]);
    });

    it("adds a card to an existing meld", () => {
      const { game, adapter } = newGame();
      completeFirstCycle(game);
      game.drawCard("p1");

      const tens = [
        card("HEART", 10, "H10"),
        card("DIAMOND", 10, "D10"),
        card("SPADE", 10, "S10"),
      ];
      const kings = [
        card("HEART", 13, "H13"),
        card("DIAMOND", 13, "D13"),
        card("SPADE", 13, "S13"),
      ];
      const clubTen = card("CLUB", 10, "C10");
      setHand(game, "p1", [...tens, ...kings, clubTen, card("CLUB", 2, "C2")]);
      expect(adapter.layDownMelds(0, [tens, kings])).toBe(true);

      expect(adapter.addCardToMeld(0, clubTen, 0, 0)).toBe(true);
      expect(adapter.getPlayerMelds(0)[0]).toHaveLength(4);
    });

    it("discards a card and advances the turn", () => {
      const { game, adapter } = newGame();
      playTurn(game, "p1");
      game.drawCard("p2");
      setHand(game, "p2", [card("HEART", 5, "H5"), card("CLUB", 9, "C9")]);

      expect(adapter.discardCard(1, card("HEART", 5, "H5"))).toBe(true);
      expect(adapter.getCurrentPlayer()).toBe(0);
    });

    it("undoes a draw-from-discard by returning the card to the pile", () => {
      const { game, adapter } = newGame();
      completeFirstCycle(game);
      playTurn(game, "p1"); // p1 discards, p2 now drawing
      const draw = game.drawFromDiscard("p2");
      expect(draw.success).toBe(true);

      const drawnId = (game as any).discardCardDrawnId;
      expect(adapter.undoLastDrawFromDiscard(1)).toBe(true);
      expect((game as any).drewFromDiscard).toBe(false);
      const pile = (game as any).discardPile;
      expect(pile[pile.length - 1].id).toBe(drawnId);
    });

    it("forceDiscardPhase and forceMeldPhase override the phase", () => {
      const { adapter } = newGame();
      adapter.forceDiscardPhase(0);
      expect(adapter.getPhase()).toBe(GamePhase.DISCARD);

      adapter.forceMeldPhase(0);
      expect(adapter.getPhase()).toBe(GamePhase.MELD);
    });

    it("forceNextTurn advances the current player", () => {
      const { game, adapter } = newGame();
      expect(adapter.getCurrentPlayer()).toBe(0);
      adapter.forceNextTurn("test");
      expect(adapter.getCurrentPlayer()).toBe(1);
      expect(game.getState("p1").currentPlayerId).toBe("p2");
    });
  });

  it("reports the round winner when the round is over", () => {
    const { game, adapter } = newGame();
    (game as any).playersOpened.add("p1");
    setHand(game, "p1", []);

    const over = adapter.checkGameOver();
    expect(over).toBe(true);
    expect(adapter.getRoundWinner()).toBe("p1");
  });
});
