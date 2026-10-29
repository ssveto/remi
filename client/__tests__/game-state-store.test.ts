// client/__tests__/game-state-store.test.ts
//
// The server snapshot is the client's only source of truth. It used to be
// edited in place (`currentServerState.myHand = ...`), which mixed versions.
// These tests pin the immutable replacement behaviour and the derived view.
import { describe, expect, it } from "@jest/globals";
import type {
  GameStateDelta,
  GameStateUpdate,
  PlayerState,
} from "../../shared/types/socket-events";
import {
  GameStateStore,
  deriveGameView,
  sealGameState,
} from "../managers/game-state-store";

function player(overrides: Partial<PlayerState> = {}): PlayerState {
  return {
    id: "p1",
    name: "Alice",
    handSize: 2,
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
    phase: "MELD" as GameStateUpdate["phase"],
    cumulativeScores: [],
    currentRound: 1,
    totalRounds: 3,
    players: [
      player(),
      player({
        id: "p2",
        name: "Bob",
        handSize: 3,
        isCurrentPlayer: false,
      }),
    ],
    drawPileSize: 40,
    discardPileTop: {
      id: "discard-1",
      suit: "SPADE",
      value: 9,
      isFaceUp: true,
    },
    finishingCard: null,
    finishingCardDrawn: false,
    predictionRevealed: false,
    turnNumber: 5,
    gameStartTime: 0,
    version: 2,
    myHand: [
      { id: "c1", suit: "HEART", value: 5, isFaceUp: true },
      { id: "c2", suit: "CLUB", value: 7, isFaceUp: true },
    ],
    ...overrides,
  };
}

describe("sealGameState", () => {
  it("freezes the snapshot, its players, melds and hand", () => {
    const sealed = sealGameState(
      state({
        players: [
          player({
            melds: [[{ id: "m1", suit: "HEART", value: 10, isFaceUp: true }]],
          }),
        ],
      }),
    );

    expect(Object.isFrozen(sealed)).toBe(true);
    expect(Object.isFrozen(sealed.players)).toBe(true);
    expect(Object.isFrozen(sealed.players[0])).toBe(true);
    expect(Object.isFrozen(sealed.players[0].melds)).toBe(true);
    expect(Object.isFrozen(sealed.players[0].melds[0])).toBe(true);
    expect(Object.isFrozen(sealed.players[0].melds[0][0])).toBe(true);
    expect(Object.isFrozen(sealed.myHand)).toBe(true);
    expect(Object.isFrozen(sealed.myHand![0])).toBe(true);
    expect(Object.isFrozen(sealed.discardPileTop)).toBe(true);
  });

  it("rejects the in-place mutation that used to corrupt the snapshot", () => {
    const sealed = sealGameState(state());

    expect(() => {
      (sealed.players[0] as PlayerState).handSize = 99;
    }).toThrow();
    expect(() => {
      sealed.myHand!.push({
        id: "c3",
        suit: "HEART",
        value: 2,
        isFaceUp: true,
      });
    }).toThrow();
    expect(() => {
      (sealed as GameStateUpdate).phase = "DRAW" as GameStateUpdate["phase"];
    }).toThrow();
  });
});

describe("GameStateStore", () => {
  it("holds a sealed snapshot and version", () => {
    const store = new GameStateStore();
    store.replace(state({ version: 12 }));

    expect(store.snapshot?.version).toBe(12);
    expect(store.version).toBe(12);
    expect(Object.isFrozen(store.snapshot)).toBe(true);
  });

  it("clears back to no state", () => {
    const store = new GameStateStore();
    store.replace(state());
    store.clear();
    expect(store.snapshot).toBeNull();
    expect(store.version).toBe(0);
  });

  it("patches only the acting player on a delta", () => {
    const store = new GameStateStore();
    store.replace(state({ version: 3 }));

    const delta: GameStateDelta = {
      version: 4,
      currentPlayerId: "p2",
      phase: "MELD" as GameStateDelta["phase"],
      drawPileSize: 39,
      discardPileTop: { id: "d2", suit: "CLUB", value: 4, isFaceUp: true },
      discardCardDrawnId: null,
      jokerDiscardPending: false,
      changedPlayers: [
        player({
          id: "p2",
          name: "Bob",
          handSize: 4,
          hasOpened: true,
          isCurrentPlayer: true,
          melds: [[{ id: "m2", suit: "SPADE", value: 3, isFaceUp: true }]],
        }),
      ],
    };

    const next = store.applyDelta(delta)!;

    expect(next.version).toBe(4);
    expect(next.currentPlayerId).toBe("p2");
    expect(next.players.find((p) => p.id === "p2")!.isCurrentPlayer).toBe(true);
    expect(next.players.find((p) => p.id === "p1")!.isCurrentPlayer).toBe(
      false,
    );
    // A public delta never touches the private hand.
    expect(next.myHand).toHaveLength(2);
    // Version tracking follows.
    expect(store.version).toBe(4);
  });

  it("patches every player a delta changed", () => {
    const store = new GameStateStore();
    store.replace(state({ version: 3 }));

    // Adding to another player's meld changes the actor's hand size *and* the
    // meld owner's melds. Both must land in the snapshot, otherwise the next
    // add is validated against a meld that does not contain the previous card.
    const next = store.applyDelta({
      version: 4,
      currentPlayerId: "p1",
      phase: "MELD" as GameStateDelta["phase"],
      drawPileSize: 39,
      discardPileTop: null,
      discardCardDrawnId: null,
      jokerDiscardPending: false,
      changedPlayers: [
        player({ id: "p1", handSize: 1 }),
        player({
          id: "p2",
          isCurrentPlayer: false,
          hasOpened: true,
          melds: [[{ id: "m1", suit: "HEART", value: 5, isFaceUp: true }]],
        }),
      ],
    })!;

    expect(next.players.find((p) => p.id === "p1")!.handSize).toBe(1);
    expect(next.players.find((p) => p.id === "p2")!.melds).toHaveLength(1);
    expect(next.players.find((p) => p.id === "p2")!.hasOpened).toBe(true);
  });

  it("ignores deltas before any full snapshot", () => {
    const store = new GameStateStore();
    expect(store.applyDelta({ version: 1 } as GameStateDelta)).toBeNull();
    expect(store.snapshot).toBeNull();
  });

  it("replaces the hand without mutating the previous snapshot", () => {
    const store = new GameStateStore();
    const previous = store.replace(state({ version: 3 }))!;

    const next = store.setMyHand(
      [{ id: "c9", suit: "DIAMOND", value: 11, isFaceUp: true }],
      true,
      4,
    )!;

    expect(next.myHand!.map((c) => c.id)).toEqual(["c9"]);
    expect(next.drewFinishingCard).toBe(true);
    expect(next.version).toBe(4);
    // The earlier snapshot is untouched evidence of the prior version.
    expect(previous.myHand!.map((c) => c.id)).toEqual(["c1", "c2"]);
  });

  it("removes a card optimistically for a discard", () => {
    const store = new GameStateStore();
    store.replace(state());

    const next = store.removeCardFromHand("c1")!;
    expect(next.myHand!.map((c) => c.id)).toEqual(["c2"]);
  });

  it("retains the current phase when only the hand changes", () => {
    const store = new GameStateStore();
    store.replace(state({ phase: "DISCARD" as GameStateUpdate["phase"] }));
    const next = store.setMyHand([], false)!;
    expect(next.phase).toBe("DISCARD");
  });
});

describe("deriveGameView", () => {
  it("projects the local player's seat, turn and hand", () => {
    const view = deriveGameView(state(), "p2")!;

    expect(view.myIndex).toBe(1);
    expect(view.me?.name).toBe("Bob");
    expect(view.isMyTurn).toBe(false);
    expect(view.currentPlayerId).toBe("p1");
    expect(view.phase).toBe("MELD");
    expect(view.myHand.map((c) => c.id)).toEqual(["c1", "c2"]);
  });

  it("reports -1 and no player before the seat is known", () => {
    const view = deriveGameView(state(), "ghost")!;
    expect(view.myIndex).toBe(-1);
    expect(view.me).toBeNull();
  });

  it("returns null without a snapshot", () => {
    expect(deriveGameView(null, "p1")).toBeNull();
  });
});
