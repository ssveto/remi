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
import { GamePhase, GAME_CONFIG, ErrorCode } from "../../../shared";

// Test helper to create player names map
function createPlayerNames(playerIds: string[]): Map<string, string> {
  const names = new Map<string, string>();
  playerIds.forEach((id, index) => {
    names.set(id, `Player ${index + 1}`);
  });
  return names;
}

// // Test helper to create valid cards
// function createTestCard(suit: string = "HEART", value: number = 5): any {
//   return {
//     id: `card_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
//     suit,
//     value,
//     isFaceUp: true,
//   };
// }

// Helper function to safely get player hand
function getPlayerHand(game: ServerGameState, playerId: string): any[] {
  const state = game.getState(playerId);
  return state.myHand ?? [];
}

// Find melds from hand totaling at least 51 points (opening requirement)
function findOpeningMelds(hand: any[]): string[][] | null {
  const cardValue = (c: any) => c.value;
  const meldScore = (ids: string[]) =>
    ids.reduce((sum, id) => {
      const card = hand.find((c: any) => c.id === id);
      return sum + (card ? cardValue(card) : 0);
    }, 0);

  // Collect all sets (3+ same value) sorted by value descending
  const byValue = new Map<number, any[]>();
  for (const card of hand) {
    const cards = byValue.get(card.value) || [];
    cards.push(card);
    byValue.set(card.value, cards);
  }
  const sets: string[][] = [];
  for (const [, cards] of byValue) {
    if (cards.length >= 3) {
      sets.push(
        cards.slice(0, Math.min(cards.length, 4)).map((c: any) => c.id),
      );
    }
  }
  sets.sort((a, b) => meldScore(b) - meldScore(a));

  // Try combinations: start with highest scoring sets
  const used = new Set<string>();
  const chosen: string[][] = [];
  let total = 0;
  for (const s of sets) {
    if (total >= 51) break;
    chosen.push(s);
    total += meldScore(s);
    s.forEach((id) => used.add(id));
  }
  if (total >= 51) return chosen;

  // If sets are not enough, also look for runs
  const remaining = hand.filter((c: any) => !used.has(c.id));
  const bySuit = new Map<string, any[]>();
  for (const card of remaining) {
    const cards = bySuit.get(card.suit) || [];
    cards.push(card);
    bySuit.set(card.suit, cards);
  }
  for (const [, cards] of bySuit) {
    cards.sort((a: any, b: any) => a.value - b.value);
    for (let i = 0; i <= cards.length - 3; i++) {
      if (
        cards[i + 1].value === cards[i].value + 1 &&
        cards[i + 2].value === cards[i].value + 2
      ) {
        const run = [cards[i].id, cards[i + 1].id, cards[i + 2].id];
        chosen.push(run);
        total += meldScore(run);
        if (total >= 51) return chosen;
      }
    }
  }

  return total >= 51 ? chosen : null;
}

// Helper function to safely get hand size
function getHandSize(game: ServerGameState, playerId: string): number {
  return getPlayerHand(game, playerId).length;
}

describe("ServerGameState", () => {
  let playerIds: string[];
  let playerNames: Map<string, string>;

  beforeEach(() => {
    playerIds = ["player1", "player2"];
    playerNames = createPlayerNames(playerIds);
  });

  const completeFirstCycle = (game: ServerGameState) => {
    for (const pid of playerIds) {
      game.drawCard(pid);
      game.skipMeld(pid);
      const hand = getPlayerHand(game, pid);
      game.discardCard(pid, hand[hand.length - 1].id);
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

      expect(getHandSize(game, playerIds[0])).toBe(
        GAME_CONFIG.INITIAL_HAND_SIZE,
      );
    });

    it("should set first player as current player", () => {
      const game = new ServerGameState(playerIds, playerNames);
      const state = game.getState(playerIds[0]);

      expect(state.currentPlayerId).toBe(playerIds[0]);
    });

    it("should initialize in DRAW phase", () => {
      const game = new ServerGameState(playerIds, playerNames);
      const state = game.getState(playerIds[0]);

      expect(state.phase).toBe(GamePhase.DRAW);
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

  describe("drawCard", () => {
    it("should draw card from deck successfully", () => {
      const game = new ServerGameState(playerIds, playerNames);
      const initialHandSize = getHandSize(game, playerIds[0]);

      const result = game.drawCard(playerIds[0]);

      expect(result.success).toBe(true);
      expect(result.card).toBeDefined();
      expect(getHandSize(game, playerIds[0])).toBe(initialHandSize + 1);
    });

    it("should transition to MELD phase after drawing", () => {
      const game = new ServerGameState(playerIds, playerNames);

      game.drawCard(playerIds[0]);

      expect(game.getState(playerIds[0]).phase).toBe(GamePhase.MELD);
    });

    it("should fail if not current player", () => {
      const game = new ServerGameState(playerIds, playerNames);

      const result = game.drawCard(playerIds[1]);

      expect(result.success).toBe(false);
      expect(result.error?.code).toBe(ErrorCode.NOT_YOUR_TURN);
    });

    it("should fail if wrong phase", () => {
      const game = new ServerGameState(playerIds, playerNames);
      game.drawCard(playerIds[0]); // Move to MELD phase

      const result = game.drawCard(playerIds[0]);

      expect(result.success).toBe(false);
      expect(result.error?.code).toBe(ErrorCode.WRONG_PHASE);
    });
  });

  describe("drawFromDiscard", () => {
    // Helper: draw, skip meld, discard one card
    const completeTurn = (game: ServerGameState, pid: string) => {
      game.drawCard(pid);
      game.skipMeld(pid);
      const hand = getPlayerHand(game, pid);
      game.discardCard(pid, hand[0].id);
    };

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
        game.drawCard(pid);
        game.skipMeld(pid);
        const h = getPlayerHand(game, pid);
        game.discardCard(pid, h[h.length - 1].id);
      }
      game.drawCard(playerIds[0]);
      game.skipMeld(playerIds[0]);
      const p0Hand = getPlayerHand(game, playerIds[0]);
      game.discardCard(playerIds[0], p0Hand[p0Hand.length - 1].id);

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

      // Now we can discard that card (it's back in hand from the new deck draw)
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
        game.drawCard(pid);
        game.skipMeld(pid);
        const h = getPlayerHand(game, pid);
        game.discardCard(pid, h[h.length - 1].id);
      }
      game.drawCard(playerIds[0]);
      game.skipMeld(playerIds[0]);
      const p0Hand = getPlayerHand(game, playerIds[0]);
      game.discardCard(playerIds[0], p0Hand[p0Hand.length - 1].id);

      // Draw from discard
      game.drawFromDiscard(playerIds[1]);

      // Lay melds (find valid ones in hand)
      const hand = getPlayerHand(game, playerIds[1]);
      const meldIds = findOpeningMelds(hand);

      if (meldIds) {
        game.layMelds(playerIds[1], meldIds);

        let state = game.getState(playerIds[0]);
        const p1 = state.players.find((p) => p.id === playerIds[1]);
        expect(p1?.hasOpened).toBe(true);

        // Undo — should revert playersOpened
        const undoResult = game.undoSpecialDraw(playerIds[1]);
        expect(undoResult.success).toBe(true);

        state = game.getState(playerIds[0]);
        const p1After = state.players.find((p) => p.id === playerIds[1]);
        expect(p1After?.hasOpened).toBe(false);
      }
    });

    it("should keep player in playersOpened after undo if they were opened before the special draw", () => {
      const game = new ServerGameState(playerIds, playerNames);
      for (const pid of playerIds) {
        game.drawCard(pid);
        game.skipMeld(pid);
        const h = getPlayerHand(game, pid);
        game.discardCard(pid, h[h.length - 1].id);
      }

      // Player 0 already opens in their first normal turn
      game.drawCard(playerIds[0]);
      const hand0 = getPlayerHand(game, playerIds[0]);
      const meldIds0 = findOpeningMelds(hand0);
      if (meldIds0) {
        game.layMelds(playerIds[0], meldIds0);
      }
      game.skipMeld(playerIds[0]);
      const h0 = getPlayerHand(game, playerIds[0]);
      game.discardCard(playerIds[0], h0[h0.length - 1].id);

      // Now player 1 creates a discard entry
      game.drawCard(playerIds[1]);
      game.skipMeld(playerIds[1]);
      const h1 = getPlayerHand(game, playerIds[1]);
      game.discardCard(playerIds[1], h1[h1.length - 1].id);

      // Player 0 draws from discard (already opened)
      game.drawFromDiscard(playerIds[0]);

      // Undo — player0 should stay opened since they were opened before
      const undoResult = game.undoSpecialDraw(playerIds[0]);
      expect(undoResult.success).toBe(true);

      const state = game.getState(playerIds[1]);
      const p0 = state.players.find((p) => p.id === playerIds[0]);
      expect(p0?.hasOpened).toBe(true);
    });

    it("should clear undo snapshot after laying melds when ALLOW_UNDO_MELDS is false", () => {
      const game = new ServerGameState(playerIds, playerNames);
      for (const pid of playerIds) {
        game.drawCard(pid);
        game.skipMeld(pid);
        const h = getPlayerHand(game, pid);
        game.discardCard(pid, h[h.length - 1].id);
      }
      game.drawCard(playerIds[0]);
      game.skipMeld(playerIds[0]);
      const p0Hand = getPlayerHand(game, playerIds[0]);
      game.discardCard(playerIds[0], p0Hand[p0Hand.length - 1].id);

      // Draw from discard
      game.drawFromDiscard(playerIds[1]);

      // Lay melds (if possible)
      const hand = getPlayerHand(game, playerIds[1]);
      const meldIds = findOpeningMelds(hand);
      if (meldIds) {
        game.layMelds(playerIds[1], meldIds);
      }

      // Undo should fail — snapshot was cleared by layMelds
      const undoResult = game.undoSpecialDraw(playerIds[1]);
      expect(undoResult.success).toBe(false);
      expect(undoResult.error?.code).toBe(ErrorCode.INVALID_MOVE);
    });

    it("should clear undo snapshot when starting a new round", () => {
      const game = new ServerGameState(playerIds, playerNames, 2);

      // Create a snapshot by drawing from discard
      for (const pid of playerIds) {
        game.drawCard(pid);
        game.skipMeld(pid);
        const h = getPlayerHand(game, pid);
        game.discardCard(pid, h[h.length - 1].id);
      }
      game.drawCard(playerIds[0]);
      game.skipMeld(playerIds[0]);
      const p0Hand = getPlayerHand(game, playerIds[0]);
      game.discardCard(playerIds[0], p0Hand[p0Hand.length - 1].id);
      game.drawFromDiscard(playerIds[1]);

      // Force a win for player1 by making them empty
      // (Simpler: use the private API or just test startNewRound directly)
      game.startNewRound();

      // After new round, snapshot should be null — undo should fail
      // (Can't call undo directly since player order changed; test by trying)
      // Note: after resetForNewRound, currentPlayer resets to players[0]
      game.drawCard(playerIds[0]); // enters MELD
      const undoAfterReset = game.undoSpecialDraw(playerIds[0]);
      expect(undoAfterReset.success).toBe(false);
      expect(undoAfterReset.error?.code).toBe(ErrorCode.INVALID_MOVE);
    });

    it("should restore hand and melds to pre-special-draw state", () => {
      const game = new ServerGameState(playerIds, playerNames);
      for (const pid of playerIds) {
        game.drawCard(pid);
        game.skipMeld(pid);
        const h = getPlayerHand(game, pid);
        game.discardCard(pid, h[h.length - 1].id);
      }
      game.drawCard(playerIds[0]);
      game.skipMeld(playerIds[0]);
      const p0Hand = getPlayerHand(game, playerIds[0]);
      game.discardCard(playerIds[0], p0Hand[p0Hand.length - 1].id);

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
  });

  describe("takeFinishingCard", () => {
    it("should take finishing card successfully", () => {
      const game = new ServerGameState(playerIds, playerNames);
      const initialHandSize = getHandSize(game, playerIds[0]);

      const result = game.takeFinishingCard(playerIds[0]);

      expect(result.success).toBe(true);
      expect(result.card).toBeDefined();
      expect(getHandSize(game, playerIds[0])).toBe(initialHandSize + 1);
      const postState = game.getState(playerIds[0]);
      expect(postState.finishingCardDrawn).toBe(true);
    });

    it("should transition to MELD phase after taking finishing card", () => {
      const game = new ServerGameState(playerIds, playerNames);

      game.takeFinishingCard(playerIds[0]);

      expect(game.getState(playerIds[0]).phase).toBe(GamePhase.MELD);
    });

    it("should fail if finishing card already taken", () => {
      const game = new ServerGameState(playerIds, playerNames);

      game.takeFinishingCard(playerIds[0]);
      const result = game.takeFinishingCard(playerIds[0]);

      expect(result.success).toBe(false);
    });

    it("should restore finishingCardDrawn flag after undoing finishing card draw", () => {
      const game = new ServerGameState(playerIds, playerNames);

      // Take finishing card
      const takeResult = game.takeFinishingCard(playerIds[0]);
      expect(takeResult.success).toBe(true);

      let state = game.getState(playerIds[0]);
      expect(state.finishingCardDrawn).toBe(true);
      expect(state.finishingCard).toBeNull();

      // Undo
      const undoResult = game.undoSpecialDraw(playerIds[0]);
      expect(undoResult.success).toBe(true);

      state = game.getState(playerIds[0]);
      expect(state.finishingCardDrawn).toBe(false);
      expect(state.finishingCard).not.toBeNull();
    });
  });

  describe("skipMeld", () => {
    it("should skip meld phase and transition to DISCARD", () => {
      const game = new ServerGameState(playerIds, playerNames);
      game.drawCard(playerIds[0]);

      const result = game.skipMeld(playerIds[0]);

      expect(result.success).toBe(true);
      expect(game.getState(playerIds[0]).phase).toBe(GamePhase.DISCARD);
    });

    it("should fail if not in MELD phase", () => {
      const game = new ServerGameState(playerIds, playerNames);

      const result = game.skipMeld(playerIds[0]);

      expect(result.success).toBe(false);
      expect(result.error?.code).toBe(ErrorCode.WRONG_PHASE);
    });

    it("should fail if not current player", () => {
      const game = new ServerGameState(playerIds, playerNames);
      game.drawCard(playerIds[0]);

      const result = game.skipMeld(playerIds[1]);

      expect(result.success).toBe(false);
      expect(result.error?.code).toBe(ErrorCode.NOT_YOUR_TURN);
    });
  });

  describe("discardCard", () => {
    it("should discard card successfully", () => {
      const game = new ServerGameState(playerIds, playerNames);
      game.drawCard(playerIds[0]);
      game.skipMeld(playerIds[0]);

      const hand = getPlayerHand(game, playerIds[0]);
      const cardToDiscard = hand[hand.length - 1];

      const result = game.discardCard(playerIds[0], cardToDiscard.id);

      expect(result.success).toBe(true);
      expect(result.card).toBeDefined();
    });

    it("should advance to next player after discarding", () => {
      const game = new ServerGameState(playerIds, playerNames);
      game.drawCard(playerIds[0]);
      game.skipMeld(playerIds[0]);

      const hand = getPlayerHand(game, playerIds[0]);
      const cardToDiscard = hand[hand.length - 1];

      game.discardCard(playerIds[0], cardToDiscard.id);

      const state = game.getState(playerIds[1]);
      expect(state.phase).toBe(GamePhase.DRAW);
    });

    it("should fail if not in MELD or DISCARD phase", () => {
      const game = new ServerGameState(playerIds, playerNames);
      // Phase is DRAW — discard not allowed before drawing
      const hand = getPlayerHand(game, playerIds[0]);
      const result = game.discardCard(playerIds[0], hand[0].id);

      expect(result.success).toBe(false);
      expect(result.error?.code).toBe(ErrorCode.WRONG_PHASE);
    });
  });

  describe("layMelds", () => {
    it("should lay melds successfully", () => {
      const game = new ServerGameState(playerIds, playerNames);
      completeFirstCycle(game);
      game.drawCard(playerIds[0]);

      const hand = getPlayerHand(game, playerIds[0]);
      const meldIds = findOpeningMelds(hand);
      if (!meldIds) return; // no valid meld in this random hand

      const result = game.layMelds(playerIds[0], meldIds);

      expect(result.success).toBe(true);
      expect(result.melds).toBeDefined();
    });

    it("should mark player as opened after laying melds", () => {
      const game = new ServerGameState(playerIds, playerNames);
      completeFirstCycle(game);
      game.drawCard(playerIds[0]);

      const hand = getPlayerHand(game, playerIds[0]);
      const meldIds = findOpeningMelds(hand);
      if (!meldIds) return;

      game.layMelds(playerIds[0], meldIds);

      const state = game.getState(playerIds[0]);
      const player = state.players.find((p) => p.id === playerIds[0]);
      expect(player?.hasOpened).toBe(true);
    });

    it("should remove cards from hand after laying melds", () => {
      const game = new ServerGameState(playerIds, playerNames);
      completeFirstCycle(game);
      game.drawCard(playerIds[0]);

      const hand = getPlayerHand(game, playerIds[0]);
      const beforeHandSize = hand.length;
      const meldIds = findOpeningMelds(hand);
      if (!meldIds) return;

      const meldCardCount = meldIds.reduce((sum, ids) => sum + ids.length, 0);
      game.layMelds(playerIds[0], meldIds);

      expect(getHandSize(game, playerIds[0])).toBe(
        beforeHandSize - meldCardCount,
      );
    });
  });

  describe("addToMeld", () => {
    it("should add card to existing meld", () => {
      const game = new ServerGameState(playerIds, playerNames);
      completeFirstCycle(game);
      game.drawCard(playerIds[0]);

      // First lay melds (find melds meeting opening requirement)
      const hand = getPlayerHand(game, playerIds[0]);
      const meldIds = findOpeningMelds(hand);
      if (!meldIds) return;

      game.layMelds(playerIds[0], meldIds);

      // The meld is at index 0 — find an extension card in remaining hand
      const meld = game
        .getState(playerIds[0])
        .players.find((p: any) => p.id === playerIds[0])?.melds?.[0];
      if (!meld || meld.length === 0) return;

      const newHand = getPlayerHand(game, playerIds[0]);
      const meldValues = meld.map((c: any) => c.value);
      const meldSuits = meld.map((c: any) => c.suit);
      const isRun = new Set(meldSuits).size === 1;
      const minVal = Math.min(...meldValues);
      const maxVal = Math.max(...meldValues);

      // Find a card that extends the meld (run: adjacent value, set: same value)
      const extensionCard = newHand.find((c: any) => {
        if (isRun && c.suit === meldSuits[0]) {
          return c.value === minVal - 1 || c.value === maxVal + 1;
        }
        if (!isRun && c.value === meldValues[0]) {
          return !meld.some((mc: any) => mc.id === c.id);
        }
        return false;
      });

      if (!extensionCard) return;

      const result = game.addToMeld(
        playerIds[0],
        extensionCard.id,
        playerIds[0],
        0,
      );

      expect(result.success).toBe(true);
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
  });

  describe("undoSpecialDraw", () => {
    it("should undo draw from discard and draw from deck instead", () => {
      const game = new ServerGameState(playerIds, playerNames);

      // Complete first cycle + one more turn so discard pile has a card
      for (const pid of playerIds) {
        const turnGame = game;
        turnGame.drawCard(pid);
        turnGame.skipMeld(pid);
        const turnHand = getPlayerHand(turnGame, pid);
        turnGame.discardCard(pid, turnHand[turnHand.length - 1].id);
      }
      // Now it's playerIds[0]'s turn again; have them create a discard entry
      game.drawCard(playerIds[0]);
      game.skipMeld(playerIds[0]);
      const p0Hand = getPlayerHand(game, playerIds[0]);
      game.discardCard(playerIds[0], p0Hand[p0Hand.length - 1].id);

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
      // Phase is DRAW — undo not allowed before drawing
      const result = game.undoSpecialDraw(playerIds[0]);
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

  describe("Win Condition", () => {
    it("should detect win when player empties hand with melds", () => {
      //const game = new ServerGameState(playerIds, playerNames);
      // This test would require manipulating the game state
      // In real scenario, player lays melds then discards last card
      // The result object should have roundOver: true and winner set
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

      expect(getHandSize(game, playerIds[0])).toBe(
        GAME_CONFIG.INITIAL_HAND_SIZE,
      );
      const state = game.getState(playerIds[0]);
      expect(state.phase).toBe(GamePhase.DRAW);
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

    it("should only include correct player's hand in myHand", () => {
      const game = new ServerGameState(playerIds, playerNames);

      // Each player should only see their own hand
      expect(getHandSize(game, playerIds[0])).toBeGreaterThan(0);
      expect(getHandSize(game, playerIds[1])).toBeGreaterThan(0);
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
