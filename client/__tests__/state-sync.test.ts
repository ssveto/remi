// client/__tests__/state-sync.test.ts
//
// StateSync / StateChangeTracker are pure (no Phaser, no DOM) but drive every
// visual update in multiplayer. The change-detection logic is subtle
// (order-independent hand and meld comparison), so it is covered directly.
import { describe, expect, it } from "@jest/globals";
import { StateSync, StateChangeTracker } from "../managers/state-sync";
import { Card } from "../lib/card";
import type {
  CardData,
  GameStateUpdate,
  PlayerState,
} from "../../shared/types/socket-events";
import { GamePhase } from "../../shared/types/game-state.types";

function card(id: string, suit: CardData["suit"], value: number): CardData {
  return { id, suit, value, isFaceUp: true };
}

function player(overrides: Partial<PlayerState> = {}): PlayerState {
  return {
    id: "p1",
    name: "Alice",
    handSize: 3,
    hasOpened: false,
    melds: [],
    isCurrentPlayer: true,
    isConnected: true,
    score: 0,
    predictionStreak: 0,
    ...overrides,
  };
}

function state(overrides: Partial<GameStateUpdate> = {}): GameStateUpdate {
  return {
    currentPlayerId: "p1",
    currentPlayerName: "Alice",
    phase: GamePhase.DRAW,
    cumulativeScores: [],
    currentRound: 1,
    totalRounds: 10,
    players: [player()],
    drawPileSize: 40,
    discardPileTop: null,
    finishingCard: null,
    finishingCardDrawn: false,
    predictionRevealed: false,
    turnNumber: 1,
    gameStartTime: 0,
    myHand: [],
    version: 1,
    ...overrides,
  };
}

describe("StateSync", () => {
  it("serverCardToClient preserves suit, value, face, and id", () => {
    const server = card("HEART-10", "HEART", 10);
    const result = StateSync.serverCardToClient(server);

    expect(result).toBeInstanceOf(Card);
    expect(result.suit).toBe("HEART");
    expect(result.value).toBe(10);
    expect(result.isFaceUp).toBe(true);
    expect(result.id).toBe("HEART-10");
    expect(result.serverId).toBe("HEART-10");
  });

  it("serverCardsToClient maps an array in order, preserving card identity", () => {
    const serverCards = [
      card("a", "HEART", 3),
      card("b", "CLUB", 11),
      card("c", "JOKER_RED", 0),
    ];
    const result = StateSync.serverCardsToClient(serverCards);

    expect(result).toHaveLength(3);
    expect(result.every((c) => c instanceof Card)).toBe(true);
    expect(result.map((c) => c.id)).toEqual(["a", "b", "c"]);
  });

  it("isMyTurn compares the current player id", () => {
    const s = state({ currentPlayerId: "p2" });
    expect(StateSync.isMyTurn(s, "p2")).toBe(true);
    expect(StateSync.isMyTurn(s, "p1")).toBe(false);
  });
});

describe("StateChangeTracker", () => {
  it("reports every dimension changed on the first observation", () => {
    const tracker = new StateChangeTracker();
    expect(tracker.detectChanges(state())).toEqual({
      phaseChanged: true,
      turnChanged: true,
      handChanged: true,
      meldsChanged: true,
      discardChanged: true,
    });
  });

  it("reports no changes for an identical consecutive state", () => {
    const tracker = new StateChangeTracker();
    tracker.detectChanges(state());
    expect(tracker.detectChanges(state())).toEqual({
      phaseChanged: false,
      turnChanged: false,
      handChanged: false,
      meldsChanged: false,
      discardChanged: false,
    });
  });

  it("flags only the phase when the phase alone changes", () => {
    const tracker = new StateChangeTracker();
    tracker.detectChanges(state({ phase: GamePhase.DRAW }));
    const changes = tracker.detectChanges(state({ phase: GamePhase.MELD }));
    expect(changes).toEqual({
      phaseChanged: true,
      turnChanged: false,
      handChanged: false,
      meldsChanged: false,
      discardChanged: false,
    });
  });

  it("flags only the turn when the current player changes", () => {
    const tracker = new StateChangeTracker();
    tracker.detectChanges(state({ currentPlayerId: "p1" }));
    const changes = tracker.detectChanges(
      state({ currentPlayerId: "p2", currentPlayerName: "Bob" }),
    );
    expect(changes.turnChanged).toBe(true);
    expect(changes.phaseChanged).toBe(false);
    expect(changes.handChanged).toBe(false);
  });

  it("treats a reordered hand (same card ids) as unchanged", () => {
    const tracker = new StateChangeTracker();
    tracker.detectChanges(
      state({ myHand: [card("a", "HEART", 3), card("b", "CLUB", 4)] }),
    );
    const changes = tracker.detectChanges(
      state({ myHand: [card("b", "CLUB", 4), card("a", "HEART", 3)] }),
    );
    expect(changes.handChanged).toBe(false);
  });

  it("flags a hand change when a card is added or removed", () => {
    const tracker = new StateChangeTracker();
    tracker.detectChanges(
      state({ myHand: [card("a", "HEART", 3), card("b", "CLUB", 4)] }),
    );
    const added = tracker.detectChanges(
      state({
        myHand: [
          card("a", "HEART", 3),
          card("b", "CLUB", 4),
          card("c", "SPADE", 5),
        ],
      }),
    );
    expect(added.handChanged).toBe(true);
  });

  it("treats melds with the same cards in a different order as unchanged", () => {
    const tracker = new StateChangeTracker();
    const meld = [
      card("a", "HEART", 5),
      card("b", "HEART", 6),
      card("c", "HEART", 7),
    ];
    tracker.detectChanges(state({ players: [player({ melds: [meld] })] }));
    const changes = tracker.detectChanges(
      state({
        players: [
          player({
            melds: [
              [
                card("c", "HEART", 7),
                card("a", "HEART", 5),
                card("b", "HEART", 6),
              ],
            ],
          }),
        ],
      }),
    );
    expect(changes.meldsChanged).toBe(false);
  });

  it("flags melds changed when a card is added to a meld", () => {
    const tracker = new StateChangeTracker();
    tracker.detectChanges(
      state({
        players: [
          player({
            melds: [
              [
                card("a", "HEART", 5),
                card("b", "HEART", 6),
                card("c", "HEART", 7),
              ],
            ],
          }),
        ],
      }),
    );
    const changes = tracker.detectChanges(
      state({
        players: [
          player({
            melds: [
              [
                card("a", "HEART", 5),
                card("b", "HEART", 6),
                card("c", "HEART", 7),
                card("d", "HEART", 8),
              ],
            ],
          }),
        ],
      }),
    );
    expect(changes.meldsChanged).toBe(true);
  });

  it("flags melds changed when a player appears for the first time", () => {
    const tracker = new StateChangeTracker();
    tracker.detectChanges(state({ players: [player({ id: "p1" })] }));
    const changes = tracker.detectChanges(
      state({
        players: [
          player({ id: "p1" }),
          player({ id: "p2", name: "Bob", melds: [[card("x", "CLUB", 9)]] }),
        ],
      }),
    );
    expect(changes.meldsChanged).toBe(true);
  });

  it("detects a new top discard and ignores an unchanged top discard", () => {
    const tracker = new StateChangeTracker();
    tracker.detectChanges(state({ discardPileTop: card("d1", "HEART", 4) }));
    expect(
      tracker.detectChanges(state({ discardPileTop: card("d1", "HEART", 4) }))
        .discardChanged,
    ).toBe(false);
    expect(
      tracker.detectChanges(state({ discardPileTop: card("d2", "SPADE", 9) }))
        .discardChanged,
    ).toBe(true);
  });

  it("treats two empty discard piles as unchanged", () => {
    const tracker = new StateChangeTracker();
    tracker.detectChanges(state({ discardPileTop: null }));
    expect(
      tracker.detectChanges(state({ discardPileTop: null })).discardChanged,
    ).toBe(false);
  });

  it("reset() makes the next state look brand new", () => {
    const tracker = new StateChangeTracker();
    tracker.detectChanges(state());
    tracker.reset();
    expect(tracker.detectChanges(state())).toEqual({
      phaseChanged: true,
      turnChanged: true,
      handChanged: true,
      meldsChanged: true,
      discardChanged: true,
    });
  });
});
