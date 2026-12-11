/**
 * ServerGameState Unit Tests
 *
 * Tests cover:
 * - Constructor initialization
 * - Card drawing (from deck, from discard)
 * - Card discarding
 * - Meld operations (laying melds, adding to melds)
 * - Phase transitions
 * - Score/deadwood calculation
 * - Win condition detection
 * - Round management
 * - Undo functionality
 */

import { ServerGameState } from "./ServerGameState";
import { GamePhase, GAME_CONFIG, ErrorCode, isJoker } from "../../../shared";

// Test helper to create player names map
function createPlayerNames(playerIds: string[]): Map<string, string> {
  const names = new Map<string, string>();
  playerIds.forEach((id, index) => {
    names.set(id, `Player ${index + 1}`);
  });
  return names;
}

// Helper to create card data
function card(suit: string, value: number, id = `${suit}-${value}`): any {
  return { id, suit, value, isFaceUp: true };
}

// Overwrite a player's hand with known cards so tests are deterministic
function setHand(game: ServerGameState, playerId: string, cards: any[]): void {
  const hand = (game as any).getPlayerHand(playerId);
  hand.length = 0;
  hand.push(...cards);
}

// Helper function to safely get player hand
function getPlayerHand(game: ServerGameState, playerId: string): any[] {
  const state = game.getState(playerId);
  return state.myHand ?? [];
}

// Helper function to safely get hand size
function getHandSize(game: ServerGameState, playerId: string): number {
  return getPlayerHand(game, playerId).length;
}

describe("turn deadline", () => {
  it("omits the deadline until the turn controller publishes one", () => {
    const game = new ServerGameState(
      ["p1", "p2"],
      createPlayerNames(["p1", "p2"]),
    );

    expect(game.getPublicState().turnDeadline).toBeUndefined();
    expect(game.getPublicState().serverTime).toEqual(expect.any(Number));
  });

  it("publishes the deadline in full state and in deltas", () => {
    const game = new ServerGameState(
      ["p1", "p2"],
      createPlayerNames(["p1", "p2"]),
    );
    const deadline = Date.now() + GAME_CONFIG.TURN_TIMEOUT;

    game.setTurnDeadline(deadline);

    expect(game.getPublicState().turnDeadline).toBe(deadline);
    expect(game.getPublicDeltaFor("p1").turnDeadline).toBe(deadline);
    expect(game.getTurnDeadline()).toBe(deadline);
  });

  it("clears the deadline when the turn passes to an AI seat", () => {
    const game = new ServerGameState(
      ["p1", "p2"],
      createPlayerNames(["p1", "p2"]),
    );
    game.setTurnDeadline(Date.now() + 1000);

    game.setTurnDeadline(null);

    expect(game.getPublicState().turnDeadline).toBeUndefined();
    expect(game.getPublicDeltaFor("p1").turnDeadline).toBeUndefined();
  });
});

describe("ServerGameState", () => {
  let playerIds: string[];
  let playerNames: Map<string, string>;

  beforeEach(() => {
    playerIds = ["player1", "player2"];
    playerNames = createPlayerNames(playerIds);
  });

  const completeTurn = (game: ServerGameState, pid: string): void => {
    if (game.getState(pid).phase === GamePhase.DRAW) {
      game.drawCard(pid);
    }
    game.skipMeld(pid);
    const hand = getPlayerHand(game, pid);
    const card =
      [...hand].reverse().find((c: any) => !isJoker(c)) ??
      hand[hand.length - 1];
    game.discardCard(pid, card.id);
  };

  const completeFirstCycle = (game: ServerGameState) => {
    for (const pid of playerIds) {
      completeTurn(game, pid);
    }
  };

  describe("Constructor & Initialization", () => {
    it("should initialize with correct game metadata", () => {
      const game = new ServerGameState(playerIds, playerNames);

      expect(game.getCurrentRound()).toBe(1);
      expect(game.getTotalRounds()).toBe(10);
    });

    it("should initialize with custom number of rounds", () => {
      const game = new ServerGameState(playerIds, playerNames, 5);

      expect(game.getTotalRounds()).toBe(5);
    });

    it("should deal initial hands to all players", () => {
      const game = new ServerGameState(playerIds, playerNames);

      // Starting player gets the extra "first draw" card
      expect(getHandSize(game, playerIds[0])).toBe(
        GAME_CONFIG.STARTING_PLAYER_HAND_SIZE,
      );
      expect(getHandSize(game, playerIds[1])).toBe(
        GAME_CONFIG.INITIAL_HAND_SIZE,
      );
    });

    it("should set first player as current player", () => {
      const game = new ServerGameState(playerIds, playerNames);
      const state = game.getState(playerIds[0]);

      expect(state.currentPlayerId).toBe(playerIds[0]);
    });

    it("should initialize in MELD phase (starting player already drew)", () => {
      const game = new ServerGameState(playerIds, playerNames);
      const state = game.getState(playerIds[0]);

      expect(state.phase).toBe(GamePhase.MELD);
    });

    it("should have a visible finishing card", () => {
      const game = new ServerGameState(playerIds, playerNames);
      const state = game.getState(playerIds[0]);

      expect(state.finishingCard).not.toBeNull();
      expect(state.finishingCardDrawn).toBe(false);
    });

    it("should initialize cumulative scores to 0", () => {
      const game = new ServerGameState(playerIds, playerNames);
      const scores = game.getCumulativeScores();

      playerIds.forEach((id) => {
        expect(scores.get(id)).toBe(0);
      });
    });
  });

  describe("diagnostic accessors", () => {
    it("getVersion starts at 1 and grows as the game mutates", () => {
      const game = new ServerGameState(playerIds, playerNames);

      expect(game.getVersion()).toBe(1);
      completeTurn(game, playerIds[0]);
      expect(game.getVersion()).toBeGreaterThan(1);
    });

    it("getHandSizes and getOpenedPlayerIds reflect current state", () => {
      const game = new ServerGameState(playerIds, playerNames);

      expect(game.getHandSizes()).toEqual({
        [playerIds[0]]: GAME_CONFIG.STARTING_PLAYER_HAND_SIZE,
        [playerIds[1]]: GAME_CONFIG.INITIAL_HAND_SIZE,
      });
      expect(game.getOpenedPlayerIds()).toEqual([]);
    });
  });

  describe("drawCard", () => {
    it("should draw card from deck successfully", () => {
      const game = new ServerGameState(playerIds, playerNames);
      // Player 0's first turn starts in MELD (already drew); advance to player 1
      completeTurn(game, playerIds[0]);
      const initialHandSize = getHandSize(game, playerIds[1]);

      const result = game.drawCard(playerIds[1]);

      expect(result.success).toBe(true);
      expect(result.card).toBeDefined();
      expect(getHandSize(game, playerIds[1])).toBe(initialHandSize + 1);
    });

    it("should transition to MELD phase after drawing", () => {
      const game = new ServerGameState(playerIds, playerNames);
      completeTurn(game, playerIds[0]);

      game.drawCard(playerIds[1]);

      expect(game.getState(playerIds[1]).phase).toBe(GamePhase.MELD);
    });

    it("should fail if not current player", () => {
      const game = new ServerGameState(playerIds, playerNames);

      const result = game.drawCard(playerIds[1]);

      expect(result.success).toBe(false);
      expect(result.error?.code).toBe(ErrorCode.NOT_YOUR_TURN);
    });

    it("should fail if wrong phase", () => {
      const game = new ServerGameState(playerIds, playerNames);
      completeTurn(game, playerIds[0]);
      game.drawCard(playerIds[1]); // Move to MELD phase

      const result = game.drawCard(playerIds[1]);

      expect(result.success).toBe(false);
      expect(result.error?.code).toBe(ErrorCode.WRONG_PHASE);
    });
  });

  describe("deck recycle metric guard", () => {
    it("counts a reshuffle when the draw pile is empty", () => {
      const game = new ServerGameState(playerIds, playerNames, 1);
      const g = game as any;

      g.drawPile = [];
      g.discardPile = [
        { id: "d1", suit: "HEART", value: 5, isFaceUp: true },
        { id: "d2", suit: "CLUB", value: 6, isFaceUp: true },
      ];

      expect(game.getDeckRecycleCount()).toBe(0);
      g.shuffleDiscardIntoDeck();

      expect(game.getDeckRecycleCount()).toBe(1);
      // Top discard card is preserved; the rest move to the draw pile.
      expect(g.discardPile).toHaveLength(1);
      expect(g.drawPile).toHaveLength(1);
    });

    it("does not count and does not throw when the discard pile is empty", () => {
      const game = new ServerGameState(playerIds, playerNames, 1);
      const g = game as any;
      g.drawPile = [];
      g.discardPile = [];

      expect(() => g.shuffleDiscardIntoDeck()).not.toThrow();
      expect(game.getDeckRecycleCount()).toBe(0);
    });

    it("resets the counter on a new round", () => {
      const game = new ServerGameState(playerIds, playerNames, 5);
      const g = game as any;
      g.drawPile = [];
      g.discardPile = [
        { id: "d1", suit: "HEART", value: 5, isFaceUp: true },
        { id: "d2", suit: "CLUB", value: 6, isFaceUp: true },
      ];
      g.shuffleDiscardIntoDeck();
      expect(game.getDeckRecycleCount()).toBe(1);

      game.startNewRound();
      expect(game.getDeckRecycleCount()).toBe(0);
    });
  });

  describe("drawFromDiscard", () => {
    it("should block drawing from discard during first cycle", () => {
      const game = new ServerGameState(playerIds, playerNames);
      const result = game.drawFromDiscard(playerIds[0]);
      expect(result.success).toBe(false);
    });

    it("should draw from discard pile successfully after first cycle", () => {
      const game = new ServerGameState(playerIds, playerNames);

      // Complete first cycle for all players (turnNumber becomes players.length)
      for (const pid of playerIds) {
        completeTurn(game, pid);
      }

      // Current player is back to playerIds[0]; have them create a discard pile
      completeTurn(game, playerIds[0]);

      // Now it's playerIds[1]'s turn; discard pile has a card
      const result = game.drawFromDiscard(playerIds[1]);

      expect(result.success).toBe(true);
      expect(result.card).toBeDefined();
    });

    it("should save undo snapshot when drawing from discard", () => {
      const game = new ServerGameState(playerIds, playerNames);

      // Complete first cycle
      for (const pid of playerIds) {
        completeTurn(game, pid);
      }
      completeTurn(game, playerIds[0]);

      const result = game.drawFromDiscard(playerIds[1]);
      expect(result.success).toBe(true);

      const undoResult = game.undoSpecialDraw(playerIds[1]);
      expect(undoResult.success).toBe(true);
    });

    it("should reset drewFromDiscard flag so the drawn card can be discarded after undo", () => {
      const game = new ServerGameState(playerIds, playerNames);

      // Complete first cycle to populate discard pile
      for (const pid of playerIds) {
        completeTurn(game, pid);
      }
      completeTurn(game, playerIds[0]);

      // Player 1 draws from discard
      const drawResult = game.drawFromDiscard(playerIds[1]);
      expect(drawResult.success).toBe(true);

      // Try to discard the same card — should be blocked
      const discardAttempt = game.discardCard(
        playerIds[1],
        drawResult.card!.id,
      );
      expect(discardAttempt.success).toBe(false);

      // Undo
      const undoResult = game.undoSpecialDraw(playerIds[1]);
      expect(undoResult.success).toBe(true);

      // The drawn-from-discard card is no longer restricted after undo
      const newHand = getPlayerHand(game, playerIds[1]);
      const cardToDiscard = newHand.find((c) => c.id === drawResult.card!.id);
      if (cardToDiscard) {
        const finalDiscard = game.discardCard(playerIds[1], cardToDiscard.id);
        expect(finalDiscard.success).toBe(true);
      }
    });

    it("should remove player from playersOpened after undo if they only opened after the special draw", () => {
      const game = new ServerGameState(playerIds, playerNames);
      for (const pid of playerIds) {
        completeTurn(game, pid);
      }
      completeTurn(game, playerIds[0]);

      // Draw from discard
      game.drawFromDiscard(playerIds[1]);

      // Player only opens after the special draw this turn
      (game as any).playersOpened.add(playerIds[1]);
      let state = game.getState(playerIds[0]);
      const p1 = state.players.find((p) => p.id === playerIds[1]);
      expect(p1?.hasOpened).toBe(true);

      // Undo — should revert playersOpened
      const undoResult = game.undoSpecialDraw(playerIds[1]);
      expect(undoResult.success).toBe(true);

      state = game.getState(playerIds[0]);
      const p1After = state.players.find((p) => p.id === playerIds[1]);
      expect(p1After?.hasOpened).toBe(false);
    });

    it("should keep player in playersOpened after undo if they were opened before the special draw", () => {
      const game = new ServerGameState(playerIds, playerNames);
      for (const pid of playerIds) {
        completeTurn(game, pid);
      }
      completeTurn(game, playerIds[0]);

      // Player 0 is already opened before drawing from discard
      (game as any).playersOpened.add(playerIds[0]);

      // Player 1 creates a discard entry
      completeTurn(game, playerIds[1]);

      // Player 0 draws from discard (already opened)
      game.drawFromDiscard(playerIds[0]);

      // Undo — player0 should stay opened since they were opened before
      const undoResult = game.undoSpecialDraw(playerIds[0]);
      expect(undoResult.success).toBe(true);

      const state = game.getState(playerIds[1]);
      const p0 = state.players.find((p) => p.id === playerIds[0]);
      expect(p0?.hasOpened).toBe(true);
    });

    it("should allow undo after laying melds (snapshot is not cleared by layMelds)", () => {
      const game = new ServerGameState(playerIds, playerNames);
      for (const pid of playerIds) {
        completeTurn(game, pid);
      }
      completeTurn(game, playerIds[0]);

      // Draw from discard
      game.drawFromDiscard(playerIds[1]);

      // Lay a deterministic opening meld; the undo snapshot must survive it
      const tens = [card("HEART", 10), card("DIAMOND", 10), card("SPADE", 10)];
      const kings = [card("HEART", 13), card("DIAMOND", 13), card("SPADE", 13)];
      setHand(game, playerIds[1], [...tens, ...kings, card("CLUB", 2)]);
      const laid = game.layMelds(playerIds[1], [
        tens.map((c) => c.id),
        kings.map((c) => c.id),
      ]);
      expect(laid.success).toBe(true);

      // Undo still succeeds — the undo snapshot survives layMelds
      const undoResult = game.undoSpecialDraw(playerIds[1]);
      expect(undoResult.success).toBe(true);
    });

    it("should clear undo snapshot when starting a new round", () => {
      const game = new ServerGameState(playerIds, playerNames, 2);

      // Create a snapshot by drawing from discard
      for (const pid of playerIds) {
        completeTurn(game, pid);
      }
      completeTurn(game, playerIds[0]);
      game.drawFromDiscard(playerIds[1]);

      game.startNewRound();

      // After the reset, the round-2 current player has no snapshot
      const undoAfterReset = game.undoSpecialDraw(playerIds[1]);
      expect(undoAfterReset.success).toBe(false);
      expect(undoAfterReset.error?.code).toBe(ErrorCode.INVALID_MOVE);
    });

    it("should restore hand and melds to pre-special-draw state", () => {
      const game = new ServerGameState(playerIds, playerNames);
      for (const pid of playerIds) {
        completeTurn(game, pid);
      }
      completeTurn(game, playerIds[0]);

      const handBefore = [...getPlayerHand(game, playerIds[1])];

      game.drawFromDiscard(playerIds[1]);

      const handAfterDraw = getPlayerHand(game, playerIds[1]);
      expect(handAfterDraw.length).toBe(handBefore.length + 1);

      // Undo
      game.undoSpecialDraw(playerIds[1]);

      const handAfter = getPlayerHand(game, playerIds[1]);
      expect(handAfter.length).toBe(handBefore.length + 1); // +1 because deck draw
      // The drawn-from-discard card should be gone; a new deck card should be present
      // Original hand cards should still be there
      handBefore.forEach((c) => {
        expect(handAfter.some((hc) => hc.id === c.id)).toBe(true);
      });
    });

    it("rejects a discard after drawing from discard, then undo restores the pile and draws from the deck", () => {
      const game = new ServerGameState(playerIds, playerNames);
      const raw = game as any;
      for (const pid of playerIds) {
        completeTurn(game, pid);
      }
      completeTurn(game, playerIds[0]);

      const pileBefore = raw.discardPile.length;
      const drawPileBefore = raw.drawPile.length;
      const handBefore = getHandSize(game, playerIds[1]);

      const drawResult = game.drawFromDiscard(playerIds[1]);
      expect(drawResult.success).toBe(true);
      const drawnId = drawResult.card!.id;
      expect(raw.drewFromDiscard).toBe(true);

      // Any discard is rejected while the constraint is active.
      const hand = getPlayerHand(game, playerIds[1]);
      const regular = hand.find((c: any) => !isJoker(c) && c.id !== drawnId)!;
      const rejected = game.discardCard(playerIds[1], regular.id);
      expect(rejected.success).toBe(false);
      expect(rejected.error?.code).toBe(ErrorCode.INVALID_MOVE);

      // Reverse: the card returns to the top of the discard pile...
      const undoResult = game.undoSpecialDraw(playerIds[1]);
      expect(undoResult.success).toBe(true);
      expect(undoResult.newCard).toBeDefined();
      expect(undoResult.newCard!.id).not.toBe(drawnId);
      expect(raw.discardPile).toHaveLength(pileBefore);
      expect(raw.discardPile[raw.discardPile.length - 1].id).toBe(drawnId);
      expect(raw.drewFromDiscard).toBe(false);

      // ...and the player draws from the deck instead (pile shrinks by one).
      expect(raw.drawPile).toHaveLength(drawPileBefore - 1);
      expect(getHandSize(game, playerIds[1])).toBe(handBefore + 1);
    });
  });

  describe("takeFinishingCard", () => {
    it("should take finishing card successfully", () => {
      const game = new ServerGameState(playerIds, playerNames);
      // Player 0's first turn starts in MELD; advance to player 1's DRAW phase
      completeTurn(game, playerIds[0]);
      const initialHandSize = getHandSize(game, playerIds[1]);

      const result = game.takeFinishingCard(playerIds[1]);

      expect(result.success).toBe(true);
      expect(result.card).toBeDefined();
      expect(getHandSize(game, playerIds[1])).toBe(initialHandSize + 1);
      const postState = game.getState(playerIds[1]);
      expect(postState.finishingCardDrawn).toBe(true);
    });

    it("should transition to MELD phase after taking finishing card", () => {
      const game = new ServerGameState(playerIds, playerNames);
      completeTurn(game, playerIds[0]);

      game.takeFinishingCard(playerIds[1]);

      expect(game.getState(playerIds[1]).phase).toBe(GamePhase.MELD);
    });

    it("should fail if finishing card already taken", () => {
      const game = new ServerGameState(playerIds, playerNames);
      completeTurn(game, playerIds[0]);

      game.takeFinishingCard(playerIds[1]);
      const result = game.takeFinishingCard(playerIds[1]);

      expect(result.success).toBe(false);
    });

    it("should restore finishingCardDrawn flag after undoing finishing card draw", () => {
      const game = new ServerGameState(playerIds, playerNames);
      completeTurn(game, playerIds[0]);

      // Take finishing card
      const takeResult = game.takeFinishingCard(playerIds[1]);
      expect(takeResult.success).toBe(true);

      let state = game.getState(playerIds[1]);
      expect(state.finishingCardDrawn).toBe(true);
      expect(state.finishingCard).toBeNull();

      // Undo
      const undoResult = game.undoSpecialDraw(playerIds[1]);
      expect(undoResult.success).toBe(true);

      state = game.getState(playerIds[1]);
      expect(state.finishingCardDrawn).toBe(false);
      expect(state.finishingCard).not.toBeNull();
    });
  });

  describe("skipMeld", () => {
    it("should skip meld phase and transition to DISCARD", () => {
      const game = new ServerGameState(playerIds, playerNames);
      completeTurn(game, playerIds[0]);
      game.drawCard(playerIds[1]);

      const result = game.skipMeld(playerIds[1]);

      expect(result.success).toBe(true);
      expect(game.getState(playerIds[1]).phase).toBe(GamePhase.DISCARD);
    });

    it("should fail if not in MELD phase", () => {
      const game = new ServerGameState(playerIds, playerNames);
      completeTurn(game, playerIds[0]); // playerIds[1] is now in DRAW phase

      const result = game.skipMeld(playerIds[1]);

      expect(result.success).toBe(false);
      expect(result.error?.code).toBe(ErrorCode.WRONG_PHASE);
    });

    it("should fail if not current player", () => {
      const game = new ServerGameState(playerIds, playerNames);

      const result = game.skipMeld(playerIds[1]);

      expect(result.success).toBe(false);
      expect(result.error?.code).toBe(ErrorCode.NOT_YOUR_TURN);
    });
  });

  describe("discardCard", () => {
    it("should discard card successfully", () => {
      const game = new ServerGameState(playerIds, playerNames);
      completeTurn(game, playerIds[0]);
      game.drawCard(playerIds[1]);
      game.skipMeld(playerIds[1]);

      const hand = getPlayerHand(game, playerIds[1]);
      const cardToDiscard =
        [...hand].reverse().find((c: any) => !isJoker(c)) ??
        hand[hand.length - 1];

      const result = game.discardCard(playerIds[1], cardToDiscard.id);

      expect(result.success).toBe(true);
      expect(result.card).toBeDefined();
    });

    it("should advance to next player after discarding", () => {
      const game = new ServerGameState(playerIds, playerNames);
      completeTurn(game, playerIds[0]);
      game.drawCard(playerIds[1]);
      game.skipMeld(playerIds[1]);

      const hand = getPlayerHand(game, playerIds[1]);
      const cardToDiscard =
        [...hand].reverse().find((c: any) => !isJoker(c)) ??
        hand[hand.length - 1];

      game.discardCard(playerIds[1], cardToDiscard.id);

      const state = game.getState(playerIds[0]);
      expect(state.phase).toBe(GamePhase.DRAW);
    });

    it("should fail if not in MELD or DISCARD phase", () => {
      const game = new ServerGameState(playerIds, playerNames);
      // Player 0's first turn starts in MELD; advance to player 1's DRAW phase
      completeTurn(game, playerIds[0]);
      const hand = getPlayerHand(game, playerIds[1]);
      const result = game.discardCard(playerIds[1], hand[0].id);

      expect(result.success).toBe(false);
      expect(result.error?.code).toBe(ErrorCode.WRONG_PHASE);
    });

    it("rejects discarding a regular card that would leave a lone joker", () => {
      const game = new ServerGameState(playerIds, playerNames);
      const raw = game as any;
      raw.playersOpened.add(playerIds[0]);

      const regular = { id: "reg-1", suit: "HEART", value: 5, isFaceUp: true };
      const joker = {
        id: "joker-only",
        suit: "JOKER_RED",
        value: 14,
        isFaceUp: true,
      };
      setHand(game, playerIds[0], [regular, joker]);

      const result = game.discardCard(playerIds[0], regular.id);

      expect(result.success).toBe(false);
      expect(result.error?.code).toBe(ErrorCode.JOKER_LAST_CARD);
      // Card stays in hand and never lands on the discard pile.
      expect(getHandSize(game, playerIds[0])).toBe(2);
      expect(raw.discardPile).toHaveLength(0);
    });

    it("forces a bonus discard with only two cards and can go out", () => {
      const game = new ServerGameState(playerIds, playerNames);
      const raw = game as any;
      raw.playersOpened.add(playerIds[0]);

      const regular = { id: "reg-1", suit: "HEART", value: 5, isFaceUp: true };
      const joker = {
        id: "joker-only",
        suit: "JOKER_RED",
        value: 14,
        isFaceUp: true,
      };
      setHand(game, playerIds[0], [regular, joker]);

      // Two cards: discarding the joker leaves one card, so the bonus discard
      // is forced and the turn stays with the player.
      const jokerDiscard = game.discardCard(playerIds[0], joker.id);
      expect(jokerDiscard.success).toBe(true);
      expect(jokerDiscard.jokerDiscardBonus).toBe(true);
      expect(raw.jokerDiscardPending).toBe(true);
      expect(getHandSize(game, playerIds[0])).toBe(1);
      expect(game.getState(playerIds[0]).currentPlayerId).toBe(playerIds[0]);

      // The bonus discard sheds the last card and wins the round.
      const bonus = game.discardCard(playerIds[0], regular.id);
      expect(bonus.success).toBe(true);
      expect(bonus.roundOver).toBe(true);
      expect(bonus.winner).toBe(playerIds[0]);
      expect(raw.jokerDiscardPending).toBe(false);
      expect(getHandSize(game, playerIds[0])).toBe(0);
    });

    it("allows discarding a regular when the hand keeps two cards", () => {
      const game = new ServerGameState(playerIds, playerNames);
      const raw = game as any;
      raw.playersOpened.add(playerIds[0]);

      const r1 = { id: "reg-1", suit: "HEART", value: 5, isFaceUp: true };
      const r2 = { id: "reg-2", suit: "HEART", value: 6, isFaceUp: true };
      const joker = {
        id: "joker-only",
        suit: "JOKER_RED",
        value: 14,
        isFaceUp: true,
      };
      setHand(game, playerIds[0], [r1, r2, joker]);

      const result = game.discardCard(playerIds[0], r1.id);

      expect(result.success).toBe(true);
      expect(getHandSize(game, playerIds[0])).toBe(2);
    });

    it("rejects discarding the last regular card while jokers remain", () => {
      const game = new ServerGameState(playerIds, playerNames);
      const raw = game as any;
      raw.playersOpened.add(playerIds[0]);

      const reg = { id: "reg-1", suit: "HEART", value: 5, isFaceUp: true };
      const j1 = { id: "j1", suit: "JOKER_RED", value: 14, isFaceUp: true };
      const j2 = { id: "j2", suit: "JOKER_BLACK", value: 14, isFaceUp: true };
      setHand(game, playerIds[0], [reg, j1, j2]);

      // Discarding the only regular card would leave [joker, joker] -> rejected,
      // so a hand can never become all-jokers.
      const result = game.discardCard(playerIds[0], reg.id);
      expect(result.success).toBe(false);
      expect(result.error?.code).toBe(ErrorCode.JOKER_LAST_CARD);
      expect(getHandSize(game, playerIds[0])).toBe(3);
      expect(raw.discardPile).toHaveLength(0);
    });

    it("treats a joker discard as ordinary on a full 15-card hand", () => {
      const game = new ServerGameState(playerIds, playerNames);
      const raw = game as any;
      raw.playersOpened.add(playerIds[0]);

      const cards = Array.from({ length: 14 }, (_, i) => ({
        id: `r${i}`,
        suit: "HEART",
        value: (i % 13) + 1,
        isFaceUp: true,
      }));
      const joker = { id: "j15", suit: "JOKER_RED", value: 14, isFaceUp: true };
      setHand(game, playerIds[0], [...cards, joker]);

      const result = game.discardCard(playerIds[0], joker.id);
      expect(result.success).toBe(true);
      expect(result.jokerDiscardBonus).toBeUndefined();
      expect(raw.jokerDiscardPending).toBe(false);
    });

    it("rejects a bonus discard that would leave a lone joker but allows the other joker", () => {
      const game = new ServerGameState(playerIds, playerNames);
      const raw = game as any;
      raw.playersOpened.add(playerIds[0]);

      const j1 = { id: "j1", suit: "JOKER_RED", value: 14, isFaceUp: true };
      const reg = { id: "reg-1", suit: "HEART", value: 5, isFaceUp: true };
      const j2 = { id: "j2", suit: "JOKER_BLACK", value: 14, isFaceUp: true };
      setHand(game, playerIds[0], [j1, reg, j2]);

      // Discard a joker -> bonus discard pending, hand is now [reg, j2].
      const jokerDiscard = game.discardCard(playerIds[0], j1.id);
      expect(jokerDiscard.success).toBe(true);
      expect(jokerDiscard.jokerDiscardBonus).toBe(true);

      // The bonus discard of the regular would leave a lone joker -> rejected,
      // and neither the hand, the pile, nor the pending flag may change.
      const pileBefore = raw.discardPile.length;
      const rejected = game.discardCard(playerIds[0], reg.id);
      expect(rejected.success).toBe(false);
      expect(rejected.error?.code).toBe(ErrorCode.JOKER_LAST_CARD);
      expect(getHandSize(game, playerIds[0])).toBe(2);
      expect(raw.discardPile).toHaveLength(pileBefore);
      expect(raw.jokerDiscardPending).toBe(true);

      // Bonus-discarding the other joker is fine and ends the turn.
      const allowed = game.discardCard(playerIds[0], j2.id);
      expect(allowed.success).toBe(true);
      expect(raw.jokerDiscardPending).toBe(false);
    });

    it("applies the lone-joker rejection to unopened players too", () => {
      const game = new ServerGameState(playerIds, playerNames);
      // playerIds[0] has NOT opened.
      const regular = { id: "reg-1", suit: "HEART", value: 5, isFaceUp: true };
      const joker = {
        id: "joker-1",
        suit: "JOKER_RED",
        value: 14,
        isFaceUp: true,
      };
      setHand(game, playerIds[0], [regular, joker]);

      const rejected = game.discardCard(playerIds[0], regular.id);
      expect(rejected.success).toBe(false);
      expect(rejected.error?.code).toBe(ErrorCode.JOKER_LAST_CARD);

      // The joker itself may go; it leaves the regular, not a lone joker.
      const allowed = game.discardCard(playerIds[0], joker.id);
      expect(allowed.success).toBe(true);
    });
  });

  describe("forceDiscardForTimeout", () => {
    it("should auto-draw and force-discard when stalled in DRAW phase", () => {
      const game = new ServerGameState(playerIds, playerNames);
      // Advance so playerIds[1] is current and in DRAW phase
      completeTurn(game, playerIds[0]);
      const handBefore = getHandSize(game, playerIds[1]);

      const result = game.forceDiscardForTimeout(playerIds[1]);

      // Drew a card (14→15) then force-discarded it back down; turn advanced
      expect(result.success).toBe(true);
      expect(getHandSize(game, playerIds[1])).toBe(handBefore);
      const state = game.getState(playerIds[1]);
      expect(state.currentPlayerId).toBe(playerIds[0]);
      expect(state.phase).toBe(GamePhase.DRAW);
    });

    it("should cancel a pending joker bonus and end the turn", () => {
      const game = new ServerGameState(playerIds, playerNames);
      const raw = game as any;

      // Only an opened player gets the joker bonus discard.
      raw.playersOpened.add(playerIds[0]);

      // Opened player with a normal-sized (4-card) hand holding a joker.
      const jokerCard = {
        id: "j1",
        suit: "JOKER_RED",
        value: 14,
        isFaceUp: true,
      };
      setHand(game, playerIds[0], [
        jokerCard,
        { id: "r1", suit: "HEART", value: 5, isFaceUp: true },
        { id: "r2", suit: "HEART", value: 6, isFaceUp: true },
        { id: "r3", suit: "HEART", value: 7, isFaceUp: true },
      ]);
      const discardResult = game.discardCard(playerIds[0], jokerCard.id);
      expect(discardResult.jokerDiscardBonus).toBe(true);
      expect(raw.jokerDiscardPending).toBe(true);

      // Stall: the timeout force-discard must clear the pending flag and advance
      const result = game.forceDiscardForTimeout(playerIds[0]);
      expect(result.success).toBe(true);
      expect(raw.jokerDiscardPending).toBe(false);
      expect(game.getState(playerIds[0]).currentPlayerId).toBe(playerIds[1]);
    });

    it("should treat a joker discard as ordinary for an unopened player", () => {
      const game = new ServerGameState(playerIds, playerNames);
      const raw = game as any;

      // playerIds[0] has NOT opened.
      const hand = getPlayerHand(game, playerIds[0]);
      let jokerCard = hand.find((c) => isJoker(c));
      if (!jokerCard) {
        jokerCard = {
          id: "j-unopened",
          suit: "JOKER_RED",
          value: 14,
          isFaceUp: true,
        };
        hand.push(jokerCard);
      }

      const result = game.discardCard(playerIds[0], jokerCard.id);
      expect(result.success).toBe(true);
      expect(result.jokerDiscardBonus).toBeUndefined();
      expect(raw.jokerDiscardPending).toBe(false);
      // Ordinary discard → turn advanced.
      expect(game.getState(playerIds[0]).currentPlayerId).toBe(playerIds[1]);
    });

    it("should reject discarding a joker as the last card of an opened player", () => {
      const game = new ServerGameState(playerIds, playerNames);
      const raw = game as any;
      raw.playersOpened.add(playerIds[0]);

      // Force down to a single joker.
      const joker = {
        id: "j-only",
        suit: "JOKER_RED",
        value: 14,
        isFaceUp: true,
      };
      setHand(game, playerIds[0], [joker]);

      const result = game.discardCard(playerIds[0], joker.id);
      expect(result.success).toBe(false);
      expect(raw.jokerDiscardPending).toBe(false);
      // Card returned to hand and not left on the discard pile.
      expect(getHandSize(game, playerIds[0])).toBe(1);
      expect(raw.discardPile).toHaveLength(0);
    });

    it("should clear the drew-from-discard constraint and advance", () => {
      const game = new ServerGameState(playerIds, playerNames);
      for (const pid of playerIds) {
        completeTurn(game, pid);
      }
      completeTurn(game, playerIds[0]);

      const drawResult = game.drawFromDiscard(playerIds[1]);
      expect(drawResult.success).toBe(true);
      expect((game as any).drewFromDiscard).toBe(true);

      // Stall: the timeout must bypass the "use the drawn card first" rule
      const result = game.forceDiscardForTimeout(playerIds[1]);
      expect(result.success).toBe(true);
      expect((game as any).drewFromDiscard).toBe(false);
      expect(game.getState(playerIds[1]).currentPlayerId).toBe(playerIds[0]);
    });

    it("should report a round win when the forced discard empties an opened hand", () => {
      const game = new ServerGameState(playerIds, playerNames);
      const raw = game as any;
      raw.playersOpened.add(playerIds[0]);

      // Force playerIds[0] down to a single card
      const hand = getPlayerHand(game, playerIds[0]);
      hand.length = 0;
      hand.push({ id: "only-card", suit: "HEART", value: 7, isFaceUp: true });

      const result = game.forceDiscardForTimeout(playerIds[0]);
      expect(result.success).toBe(true);
      expect(result.roundOver).toBe(true);
      expect(result.winner).toBe(playerIds[0]);
    });

    it("should refuse to force-advance a non-current player", () => {
      const game = new ServerGameState(playerIds, playerNames);

      const result = game.forceDiscardForTimeout(playerIds[1]);

      expect(result.success).toBe(false);
    });
  });

  describe("layMelds", () => {
    it("lays valid melds, opens the player, removes the cards, and stays in MELD", () => {
      const game = new ServerGameState(playerIds, playerNames);
      completeFirstCycle(game);
      game.drawCard(playerIds[0]);

      // Deterministic hand: a 10-set + a K-set (60 opening points) plus a spare.
      // canLayMelds forbids laying every card in hand, hence the spare.
      const tens = [card("HEART", 10), card("DIAMOND", 10), card("SPADE", 10)];
      const kings = [card("HEART", 13), card("DIAMOND", 13), card("SPADE", 13)];
      setHand(game, playerIds[0], [...tens, ...kings, card("CLUB", 2)]);

      const meldIds = [tens.map((c) => c.id), kings.map((c) => c.id)];
      const result = game.layMelds(playerIds[0], meldIds);

      expect(result.success).toBe(true);
      expect(result.melds).toHaveLength(2);
      expect(getHandSize(game, playerIds[0])).toBe(1);
      expect(game.getOpenedPlayerIds()).toEqual([playerIds[0]]);
      // Still in MELD phase: the player must discard to end the turn
      expect(game.getState(playerIds[0]).phase).toBe(GamePhase.MELD);
    });

    it("rejects melding away the last regular card while jokers remain", () => {
      const game = new ServerGameState(playerIds, playerNames);
      completeFirstCycle(game);
      game.drawCard(playerIds[0]);

      const run = [card("HEART", 5), card("HEART", 6), card("HEART", 7)];
      setHand(game, playerIds[0], [...run, card("JOKER_RED", 14)]);
      (game as any).playersOpened.add(playerIds[0]); // already opened

      // Melding the run would leave only the joker in hand -> rejected.
      const result = game.layMelds(playerIds[0], [run.map((c) => c.id)]);

      expect(result.success).toBe(false);
      expect(result.error?.code).toBe(ErrorCode.JOKER_LAST_CARD);
      expect(getHandSize(game, playerIds[0])).toBe(4);
    });
  });

  describe("addToMeld", () => {
    it("adds a matching card to an existing meld", () => {
      const game = new ServerGameState(playerIds, playerNames);
      completeFirstCycle(game);
      game.drawCard(playerIds[0]);

      // Open with a 10-set + K-set, holding a CLUB 10 to complete the 10-set.
      const tens = [card("HEART", 10), card("DIAMOND", 10), card("SPADE", 10)];
      const kings = [card("HEART", 13), card("DIAMOND", 13), card("SPADE", 13)];
      setHand(game, playerIds[0], [
        ...tens,
        ...kings,
        card("CLUB", 10),
        card("CLUB", 2),
      ]);

      const laid = game.layMelds(playerIds[0], [
        tens.map((c) => c.id),
        kings.map((c) => c.id),
      ]);
      expect(laid.success).toBe(true);

      const result = game.addToMeld(playerIds[0], "CLUB-10", playerIds[0], 0);

      expect(result.success).toBe(true);
    });

    it("rejects adding the last regular card to a meld", () => {
      const game = new ServerGameState(playerIds, playerNames);
      completeFirstCycle(game);
      game.drawCard(playerIds[0]);

      const tens = [card("HEART", 10), card("DIAMOND", 10), card("SPADE", 10)];
      const spare = card("CLUB", 10);
      setHand(game, playerIds[0], [...tens, spare, card("JOKER_RED", 14)]);
      (game as any).playersOpened.add(playerIds[0]);

      const laid = game.layMelds(playerIds[0], [tens.map((c) => c.id)]);
      expect(laid.success).toBe(true);

      // Hand is now [CLUB 10, joker]; adding CLUB 10 would leave only the joker.
      const result = game.addToMeld(playerIds[0], spare.id, playerIds[0], 0);

      expect(result.success).toBe(false);
      expect(result.error?.code).toBe(ErrorCode.JOKER_LAST_CARD);
      expect(getHandSize(game, playerIds[0])).toBe(2);
    });

    it("should fail if card not in hand", () => {
      const game = new ServerGameState(playerIds, playerNames);
      game.drawCard(playerIds[0]);

      const result = game.addToMeld(
        playerIds[0],
        "non-existent-card",
        playerIds[0],
        0,
      );

      expect(result.success).toBe(false);
      expect(result.error?.code).toBe(ErrorCode.CARD_NOT_IN_HAND);
    });

    it("puts an added joker at the end when the hand extends past it", () => {
      const game = new ServerGameState(playerIds, playerNames);
      completeFirstCycle(game);
      game.drawCard(playerIds[0]);

      const run = [card("HEART", 6), card("HEART", 7), card("HEART", 8)];
      const joker = card("JOKER_RED", 14);
      // The 10 is playable right after a joker representing the 9.
      setHand(game, playerIds[0], [joker, card("HEART", 10), card("CLUB", 2)]);
      (game as any).playersOpened.add(playerIds[0]);
      (game as any).getPlayerMelds(playerIds[0]).push([...run]);

      const result = game.addToMeld(playerIds[0], joker.id, playerIds[0], 0);

      expect(result.success).toBe(true);
      expect(
        (game as any).getPlayerMelds(playerIds[0])[0].map((c: any) => c.id),
      ).toEqual([...run.map((c) => c.id), joker.id]);
    });

    it("puts an added joker at the start when the hand extends below it", () => {
      const game = new ServerGameState(playerIds, playerNames);
      completeFirstCycle(game);
      game.drawCard(playerIds[0]);

      const run = [card("HEART", 6), card("HEART", 7), card("HEART", 8)];
      const joker = card("JOKER_RED", 14);
      // The 4 is playable right before a joker representing the 5.
      setHand(game, playerIds[0], [joker, card("HEART", 4), card("CLUB", 2)]);
      (game as any).playersOpened.add(playerIds[0]);
      (game as any).getPlayerMelds(playerIds[0]).push([...run]);

      const result = game.addToMeld(playerIds[0], joker.id, playerIds[0], 0);

      expect(result.success).toBe(true);
      expect(
        (game as any).getPlayerMelds(playerIds[0])[0].map((c: any) => c.id),
      ).toEqual([joker.id, ...run.map((c) => c.id)]);
    });
  });

  describe("undoSpecialDraw", () => {
    it("should undo draw from discard and draw from deck instead", () => {
      const game = new ServerGameState(playerIds, playerNames);

      // Complete first cycle + one more turn so discard pile has a card
      for (const pid of playerIds) {
        completeTurn(game, pid);
      }
      completeTurn(game, playerIds[0]);

      // Current player is playerIds[1]; draw from discard
      const drawResult = game.drawFromDiscard(playerIds[1]);
      expect(drawResult.success).toBe(true);

      // Undo
      const undoResult = game.undoSpecialDraw(playerIds[1]);

      expect(undoResult.success).toBe(true);
      expect(undoResult.newCard).toBeDefined();
    });

    it("should fail if no undo snapshot available", () => {
      const game = new ServerGameState(playerIds, playerNames);

      const result = game.undoSpecialDraw(playerIds[0]);

      expect(result.success).toBe(false);
    });

    it("should fail if not in MELD phase", () => {
      const game = new ServerGameState(playerIds, playerNames);
      completeTurn(game, playerIds[0]); // playerIds[1] is now in DRAW phase

      const result = game.undoSpecialDraw(playerIds[1]);
      expect(result.success).toBe(false);
      expect(result.error?.code).toBe(ErrorCode.WRONG_PHASE);
    });
  });

  describe("reorderHand", () => {
    it("should reorder cards in hand", () => {
      const game = new ServerGameState(playerIds, playerNames);

      const result = game.reorderHand(playerIds[0], 0, 5);

      expect(result.success).toBe(true);
    });

    it("should fail if invalid indices", () => {
      const game = new ServerGameState(playerIds, playerNames);

      const result = game.reorderHand(playerIds[0], -1, 0);

      expect(result.success).toBe(false);
    });
  });

  describe("setPlayerConnected", () => {
    it("should update player connection status", () => {
      const game = new ServerGameState(playerIds, playerNames);

      game.setPlayerConnected(playerIds[0], false);

      const state = game.getState(playerIds[1]);
      const player = state.players.find((p) => p.id === playerIds[0]);
      expect(player?.isConnected).toBe(false);
    });
  });

  describe("Round Management", () => {
    it("should start new round when current round ends", () => {
      const game = new ServerGameState(playerIds, playerNames);
      const initialRound = game.getCurrentRound();

      game.startNewRound();

      expect(game.getCurrentRound()).toBe(initialRound + 1);
    });

    it("should throw error when starting round after game is over", () => {
      const game = new ServerGameState(playerIds, playerNames, 1);
      game.startNewRound(); // currentRound 1 → 2

      expect(() => game.startNewRound()).toThrow();
    });

    it("should reset game state for new round", () => {
      const game = new ServerGameState(playerIds, playerNames);
      game.startNewRound();

      // Round 2 rotates the starting player (and the extra draw card) to playerIds[1]
      expect(getHandSize(game, playerIds[0])).toBe(
        GAME_CONFIG.INITIAL_HAND_SIZE,
      );
      expect(getHandSize(game, playerIds[1])).toBe(
        GAME_CONFIG.STARTING_PLAYER_HAND_SIZE,
      );
      const state = game.getState(playerIds[1]);
      expect(state.phase).toBe(GamePhase.MELD);
      expect(state.finishingCardDrawn).toBe(false);
    });

    it("should report correct round info", () => {
      const game = new ServerGameState(playerIds, playerNames, 5);

      expect(game.getCurrentRound()).toBe(1);
      expect(game.getTotalRounds()).toBe(5);
      expect(game.isFinalRound()).toBe(false);
    });
  });

  describe("getState", () => {
    it("should return correct game state for specific player", () => {
      const game = new ServerGameState(playerIds, playerNames);
      const state = game.getState(playerIds[0]);

      expect(state.myHand).toBeDefined();
      expect(state.players).toBeDefined();
      expect(state.drawPileSize).toBeGreaterThan(0);
      expect(state.discardPileTop).toBeDefined();
    });

    it("only exposes the requesting player's own hand in myHand", () => {
      const game = new ServerGameState(playerIds, playerNames);
      const p0Hand = getPlayerHand(game, playerIds[0]);
      const p1CardIds = new Set(
        getPlayerHand(game, playerIds[1]).map((c: any) => c.id),
      );

      const state0 = game.getState(playerIds[0]);

      expect(state0.myHand).toBeDefined();
      const myHand = state0.myHand ?? [];
      expect(myHand.map((c: any) => c.id)).toEqual(
        p0Hand.map((c: any) => c.id),
      );
      // No card from the opponent's hand leaks into player 0's view
      expect(myHand.some((c: any) => p1CardIds.has(c.id))).toBe(false);
    });
  });

  describe("public payload size", () => {
    it("grows as melds are laid and added to, within a sane per-broadcast ceiling", () => {
      const game = new ServerGameState(playerIds, playerNames);
      completeFirstCycle(game);
      game.drawCard(playerIds[0]);

      const emptySize = JSON.stringify(game.getPublicState()).length;

      // Deterministic hand: a 10-set + K-set (60 opening points) plus a spare
      // CLUB 10 to extend the first meld afterwards.
      const tens = [card("HEART", 10), card("DIAMOND", 10), card("SPADE", 10)];
      const kings = [card("HEART", 13), card("DIAMOND", 13), card("SPADE", 13)];
      setHand(game, playerIds[0], [
        ...tens,
        ...kings,
        card("CLUB", 10),
        card("CLUB", 2),
      ]);

      const laid = game.layMelds(playerIds[0], [
        tens.map((c) => c.id),
        kings.map((c) => c.id),
      ]);
      expect(laid.success).toBe(true);

      const withMelds = JSON.stringify(game.getPublicState()).length;

      const added = game.addToMeld(playerIds[0], "CLUB-10", playerIds[0], 0);
      expect(added.success).toBe(true);

      const withAddedCard = JSON.stringify(game.getPublicState()).length;

      // Every meld is serialized into the public update today (T2-2 target),
      // so payload size tracks meld size. This guards against unnoticed bloat.
      expect(withMelds).toBeGreaterThan(emptySize);
      expect(withAddedCard).toBeGreaterThan(withMelds);
      expect(withAddedCard).toBeLessThan(4000);
    });
  });

  describe("getGameStats", () => {
    it("should return game statistics", () => {
      const game = new ServerGameState(playerIds, playerNames);
      const stats = game.getGameStats(playerIds[0]);

      expect(stats).toHaveProperty("winner");
      expect(stats).toHaveProperty("finalScores");
      expect(stats).toHaveProperty("roundResults");
      expect(stats).toHaveProperty("totalRounds");
    });
  });

  describe("getRoundResults", () => {
    it("should return empty array before any rounds complete", () => {
      const game = new ServerGameState(playerIds, playerNames);
      const results = game.getRoundResults();

      expect(results).toEqual([]);
    });
  });

  describe("handleRoundEnd", () => {
    it("should calculate round scores correctly", () => {
      const game = new ServerGameState(playerIds, playerNames);

      const result = game.handleRoundEnd(playerIds[0]);

      expect(result).toHaveProperty("roundScores");
      expect(result).toHaveProperty("cumulativeScores");
      expect(result).toHaveProperty("isFinalRound");
    });

    it("should return correct isFinalRound based on total rounds", () => {
      const game = new ServerGameState(playerIds, playerNames, 1);
      const result = game.handleRoundEnd(playerIds[0]);

      expect(result.isFinalRound).toBe(true);
    });
  });
});
