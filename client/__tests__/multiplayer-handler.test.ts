// client/__tests__/multiplayer-handler.test.ts
//
// Focused coverage for the multiplayer client handler. The older
// network_multiplayer.test.ts bundled this in but was dead/stale; the pure
// network + meld-selection pieces now live in network-manager.test.ts and
// meld-selection.test.ts. What is covered here is the MultiplayerHandler
// behaviour that has no other home, including the discard animation, whose
// duration is kept in sync with the single-player handler (150ms).
import {
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";

// MultiplayerHandler drags in Phaser-typed managers and the socket client; none
// of that is exercised here, so stub the heavy modules for a headless run.
jest.unstable_mockModule("phaser", () => ({
  __esModule: true,
  default: {},
  Scene: class {},
}));

jest.unstable_mockModule("socket.io-client", () => ({
  __esModule: true,
  io: jest.fn(),
}));

jest.unstable_mockModule("../scenes/managers", () => ({
  __esModule: true,
  HAND_LAYOUT: { ANIMATION_DURATION: 300 },
}));

let MultiplayerHandler: typeof import("../scenes/handlers/MultiplayerHandler").MultiplayerHandler;
let ErrorCode: typeof import("../../shared").ErrorCode;

beforeAll(async () => {
  ({ MultiplayerHandler } =
    await import("../scenes/handlers/MultiplayerHandler"));
  ({ ErrorCode } = await import("../../shared"));
});

const DISCARD_DURATION = 150;

function makeHarness() {
  const card = {
    id: "c1",
    suit: "HEART",
    value: 5,
    isFaceUp: true,
    serverId: "c1",
  };
  const otherCard = {
    id: "c2",
    suit: "CLUB",
    value: 7,
    isFaceUp: true,
    serverId: "c2",
  };

  const cardGO = {
    disableInteractive: jest.fn(),
    getData: jest.fn((key: string) => (key === "origX" ? 10 : 20)),
  };

  const discardPileSprite = {
    setFrame: jest.fn().mockReturnThis(),
    setVisible: jest.fn().mockReturnThis(),
  };

  const tweens = { add: jest.fn(), killTweensOf: jest.fn() };

  const gameScene: any = {
    scale: { width: 800, height: 600 },
    time: { delayedCall: jest.fn() },
    tweens,
    handManager: {
      getHandCards: jest.fn(() => []),
      getCardFrame: jest.fn(() => 0),
      removeCard: jest.fn(),
      updateHandDisplay: jest.fn(),
      updateHandDropZones: jest.fn(),
      destroyCardSafely: jest.fn(),
      reconcile: jest.fn(() => []),
    },
    meldManager: {
      updateFromServerState: jest.fn(),
      updatePlayerFromServerState: jest.fn(),
      refreshMeldViewIfOpen: jest.fn(),
      showOpponentMelds: jest.fn(),
    },
    playerIconManager: {
      updateAll: jest.fn(),
      flashMeldIndicator: jest.fn(),
      setCurrentPlayer: jest.fn(),
      pulseIcon: jest.fn(),
      highlightCardCountChange: jest.fn(),
      updatePredictions: jest.fn(),
    },
    discardPileSprite,
    showMessage: jest.fn(),
    getTurnNumber: jest.fn(() => 5),
    updateScores: jest.fn(),
    setCurrentPhase: jest.fn(),
    setIsMyTurn: jest.fn(),
    setTurnNumber: jest.fn(),
    setNumPlayers: jest.fn(),
    setTurnDeadline: jest.fn(),
    updatePhaseUI: jest.fn(),
  };

  // Gameplay actions are acknowledged. The mock records the pending ack so a
  // test can resolve it explicitly; nothing auto-succeeds.
  const pendingAcks = new Map<string, (ack: any) => void>();
  const actionMock =
    (result: Record<string, unknown> = {}) =>
    (_requestId: string, maybeAck?: (ack: any) => void) => {
      if (typeof maybeAck === "function") {
        pendingAcks.set(_requestId, maybeAck);
      }
      return true;
    };

  const networkManager: any = {
    discardCard: jest.fn(
      (requestId: string, cardId: string, ack?: (a: any) => void) => {
        if (ack) pendingAcks.set(requestId, ack);
        return true;
      },
    ),
    drawCard: jest.fn((requestId: string, ack?: (a: any) => void) => {
      if (ack) pendingAcks.set(requestId, ack);
      return true;
    }),
    drawFromDiscard: jest.fn(actionMock()),
    takeFinishingCard: jest.fn(actionMock()),
    skipMeld: jest.fn(actionMock()),
    layMelds: jest.fn(actionMock()),
    addCardToMeld: jest.fn(actionMock()),
    undoSpecialDraw: jest.fn(actionMock()),
    reorderHand: jest.fn(),
    removeAllListeners: jest.fn(),
    disconnect: jest.fn(),
    retryConnection: jest.fn(),
    rejoinRoom: jest.fn(),
    getGameState: jest.fn(),
  };

  const handler = new MultiplayerHandler(gameScene, {
    networkManager,
    myPlayerId: "player-1",
    layout: {
      DRAW_PILE: { x: 0.2, y: 0.8 },
      DISCARD_PILE: { x: 0.8, y: 0.8 },
      FINISHING_CARD: { x: 0.5, y: 0.3 },
    },
  } as any);

  // Keep the discard path free of real timers / server round-trips.
  (handler as any).startActionTimeout = jest.fn();
  (handler as any).clearActionTimeout = jest.fn();
  (handler as any).currentServerState = {
    currentPlayerId: "player-1",
    phase: "MELD",
    version: 1,
    myHand: [card, otherCard],
    discardPileTop: null,
    finishingCard: null,
    players: [
      {
        id: "player-1",
        name: "Alice",
        handSize: 2,
        hasOpened: true,
        melds: [],
        isCurrentPlayer: true,
        isConnected: true,
        score: 0,
      },
      {
        id: "player-2",
        name: "Bob",
        handSize: 3,
        hasOpened: false,
        melds: [],
        isCurrentPlayer: false,
        isConnected: true,
        score: 0,
      },
    ],
  };

  return {
    handler,
    gameScene,
    networkManager,
    pendingAcks,
    card,
    cardGO,
    tweens,
    discardPileSprite,
  };
}

describe("MultiplayerHandler", () => {
  let h: ReturnType<typeof makeHarness>;

  beforeEach(() => {
    h = makeHarness();
  });

  describe("state getters", () => {
    it("resolves the local player index and meld/opened flags from server state", () => {
      expect(h.handler.getMyPlayerIndex()).toBe(0);
      expect(h.handler.hasPlayerOpened(0)).toBe(true);
      expect(h.handler.hasPlayerOpened(1)).toBe(false);
      expect(h.handler.getPlayerMelds(0)).toEqual([]);
    });
  });

  describe("resetDrawTracking", () => {
    it("clears every draw-related flag", () => {
      (h.handler as any).drewFromDiscardId = "x";
      (h.handler as any).tookFinishingCard = true;
      (h.handler as any).drawnCardUsedInMeld = true;
      (h.handler as any).drawnFinishingCardId = "y";
      (h.handler as any).isDiscardInProgress = true;
      (h.handler as any).jokerBonusPending = true;

      (h.handler as any).resetDrawTracking();

      expect((h.handler as any).drewFromDiscardId).toBeNull();
      expect((h.handler as any).tookFinishingCard).toBe(false);
      expect((h.handler as any).drawnCardUsedInMeld).toBe(false);
      expect((h.handler as any).drawnFinishingCardId).toBeNull();
      expect((h.handler as any).isDiscardInProgress).toBe(false);
      expect((h.handler as any).jokerBonusPending).toBe(false);
    });
  });

  describe("handleDiscard", () => {
    it("slides the card to the pile in 150ms, matching single player", () => {
      const result = h.handler.handleDiscard(h.card as any, h.cardGO as any);

      expect(result).toBe(true);
      expect(h.tweens.add).toHaveBeenCalledTimes(1);
      const tween = h.tweens.add.mock.calls[0][0] as any;
      expect(tween.targets).toBe(h.cardGO);
      expect(tween.duration).toBe(DISCARD_DURATION);
      expect(tween.x).toBe(800 * 0.8);
      expect(tween.y).toBe(600 * 0.8);
    });

    it("sends the discard to the server only after the animation completes", () => {
      h.handler.handleDiscard(h.card as any, h.cardGO as any);
      const tween = h.tweens.add.mock.calls[0][0] as any;

      expect(h.networkManager.discardCard).not.toHaveBeenCalled();

      tween.onComplete();

      expect(h.networkManager.discardCard).toHaveBeenCalledWith(
        expect.any(String),
        "c1",
        expect.any(Function),
      );
      expect(h.gameScene.handManager.destroyCardSafely).toHaveBeenCalledWith(
        h.cardGO,
      );
      expect(h.discardPileSprite.setFrame).toHaveBeenCalled();
      expect(h.discardPileSprite.setVisible).toHaveBeenCalledWith(true);
    });
  });

  describe("sealed server snapshot", () => {
    it("freezes the snapshot it stores", () => {
      const state = h.handler.getServerState()!;
      expect(Object.isFrozen(state)).toBe(true);
      expect(Object.isFrozen(state.players)).toBe(true);
      expect(Object.isFrozen(state.myHand)).toBe(true);
    });

    it("replaces the hand without mutating the previous snapshot", () => {
      const before = h.handler.getServerState()!;

      (h.handler as any).handleMyHandUpdate({
        version: 2,
        drewFinishingCard: true,
        myHand: [{ id: "c9", suit: "DIAMOND", value: 3, isFaceUp: true }],
      });

      const after = h.handler.getServerState()!;

      // A new snapshot object, not a patched one.
      expect(after).not.toBe(before);
      // The old snapshot is intact evidence of what the server said before.
      expect(before.myHand!.map((c) => c.id)).toEqual(["c1", "c2"]);
      expect(after.myHand!.map((c) => c.id)).toEqual(["c9"]);
      expect(after.drewFinishingCard).toBe(true);
      expect(Object.isFrozen(after)).toBe(true);

      // The hand renders through the single reconciliation path.
      expect(h.gameScene.handManager.reconcile).toHaveBeenCalledTimes(1);
      const [cards] = h.gameScene.handManager.reconcile.mock.calls[0];
      expect(cards.map((c: any) => c.id)).toEqual(["c9"]);
    });

    it("ignores an older hand payload", () => {
      (h.handler as any).lastProcessedVersion = 10;
      (h.handler as any).handleMyHandUpdate({
        version: 9,
        drewFinishingCard: false,
        myHand: [],
      });

      expect(h.handler.getServerState()!.myHand).toHaveLength(2);
      expect(h.gameScene.handManager.reconcile).not.toHaveBeenCalled();
    });
  });

  describe("action lock", () => {
    /** Resolve the most recently sent action's ack. */
    function ackLast(ok: boolean, code?: string): void {
      const requestId = (h.handler as any).actions.pendingRequestId as string;
      const ack = h.pendingAcks.get(requestId);
      expect(ack).toBeDefined();
      ack!({ requestId, ok, code, message: code });
      h.pendingAcks.delete(requestId);
    }

    it("latches on an action and releases when the ack arrives", () => {
      (h.handler as any).handleDrawPileClick();

      expect((h.handler as any).actions.isPending).toBe(true);
      expect(h.networkManager.drawCard).toHaveBeenCalledTimes(1);

      ackLast(true);

      expect((h.handler as any).actions.canAct).toBe(true);
    });

    it("releases immediately when the server rejects the action", () => {
      (h.handler as any).handleDrawPileClick();
      ackLast(false, ErrorCode.NOT_YOUR_TURN);

      expect((h.handler as any).actions.canAct).toBe(true);
      // The rejection is shown to the player from the ack itself.
      expect(h.gameScene.showMessage).toHaveBeenCalled();
    });

    it("refuses a second action while one is pending", () => {
      (h.handler as any).handleDrawPileClick();
      (h.handler as any).handleDrawPileClick();

      expect(h.networkManager.drawCard).toHaveBeenCalledTimes(1);
    });

    it("ignores a late ack that belongs to an older action", () => {
      (h.handler as any).handleDrawPileClick();
      const staleRequestId = (h.handler as any).actions.pendingRequestId;
      ackLast(true);

      (h.handler as any).handleDrawPileClick();
      const staleAck = h.pendingAcks.get(staleRequestId);
      // A duplicate/late delivery of the first action's ack must not unlock the
      // second action.
      staleAck?.({ requestId: staleRequestId, ok: true });

      expect((h.handler as any).actions.isPending).toBe(true);
    });

    it("a state broadcast alone does not release the lock", () => {
      (h.handler as any).handleDrawPileClick();
      (h.handler as any).boardCreated = true;

      const base = h.handler.getServerState()!;
      (h.handler as any).handleGameStateUpdate({ ...base, version: 99 });

      // Only the acknowledgement for this request may unlock input.
      expect((h.handler as any).actions.isPending).toBe(true);
      ackLast(true);
      expect((h.handler as any).actions.canAct).toBe(true);
    });
  });

  describe("ack version gate", () => {
    function ackLast(ok: boolean, version?: number): void {
      const requestId = (h.handler as any).actions.pendingRequestId as string;
      const ack = h.pendingAcks.get(requestId);
      ack!({ requestId, ok, version });
      h.pendingAcks.delete(requestId);
    }

    it("never rewinds past a version an ack confirmed", () => {
      (h.handler as any).handleDrawPileClick();
      ackLast(true, 9);

      // A duplicate/late snapshot from before the action must be dropped.
      (h.handler as any).handleGameStateUpdate({
        ...h.handler.getServerState()!,
        version: 4,
      });

      expect(h.handler.getServerState()!.version).toBe(1);
      expect((h.handler as any).confirmedVersion).toBe(9);
    });

    it("accepts a snapshot at the confirmed version", () => {
      (h.handler as any).boardCreated = true;
      (h.handler as any).handleDrawPileClick();
      ackLast(true, 5);

      (h.handler as any).handleGameStateUpdate({
        ...h.handler.getServerState()!,
        version: 5,
      });

      expect(h.handler.getServerState()!.version).toBe(5);
    });

    it("resyncs when the snapshot an ack promised never arrives", () => {
      jest.useFakeTimers();
      try {
        (h.handler as any).handleDrawPileClick();
        ackLast(true, 12);

        // No state broadcast follows.
        jest.advanceTimersByTime(2000);

        expect(h.networkManager.getGameState).toHaveBeenCalled();
        expect((h.handler as any).actions.isResyncing).toBe(true);
      } finally {
        jest.useRealTimers();
      }
    });

    it("does not resync when the promised snapshot arrives in time", () => {
      jest.useFakeTimers();
      try {
        (h.handler as any).boardCreated = true;
        (h.handler as any).handleDrawPileClick();
        ackLast(true, 7);

        (h.handler as any).handleGameStateUpdate({
          ...h.handler.getServerState()!,
          version: 7,
        });
        jest.advanceTimersByTime(2000);

        expect(h.networkManager.getGameState).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });

    it("shows the ACK_TIMEOUT message when the watchdog fires", () => {
      jest.useFakeTimers();
      try {
        // Restore the real watchdog (the harness stubs it out).
        (h.handler as any).startActionTimeout = MultiplayerHandler.prototype[
          "startActionTimeout"
        ].bind(h.handler);
        (h.handler as any).handleDrawPileClick();

        jest.advanceTimersByTime(5000);

        expect(h.gameScene.showMessage).toHaveBeenCalledWith(
          expect.stringMatching(/nije potvrdio|confirm/i),
          expect.any(Number),
        );
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe("opponent meld view", () => {
    function deltaOpening(
      id: string,
      melds: Array<Array<Record<string, unknown>>>,
    ) {
      return {
        version: 2,
        currentPlayerId: id,
        phase: "MELD",
        drawPileSize: 40,
        discardPileTop: null,
        discardCardDrawnId: null,
        jokerDiscardPending: false,
        changedPlayers: [
          {
            id,
            name: id === "player-1" ? "Alice" : "Bob",
            handSize: 10,
            hasOpened: true,
            melds,
            isCurrentPlayer: true,
            isConnected: true,
            score: 0,
            predictionStreak: 0,
          },
        ],
      };
    }

    it("does not switch the view when the local player opens", () => {
      // The reported bug: laying your own melds hid the opponent you were
      // inspecting, so it looked like the view had been turned off.
      (h.handler as any).handleGameStateDelta(
        deltaOpening("player-1", [
          [
            { id: "m1", suit: "HEART", value: 5, isFaceUp: true },
            { id: "m2", suit: "HEART", value: 6, isFaceUp: true },
            { id: "m3", suit: "HEART", value: 7, isFaceUp: true },
          ],
        ]),
      );

      expect(h.gameScene.meldManager.showOpponentMelds).not.toHaveBeenCalled();
      expect(
        h.gameScene.playerIconManager.flashMeldIndicator,
      ).not.toHaveBeenCalled();
    });

    it("still announces an opponent opening", () => {
      (h.handler as any).handleGameStateDelta(
        deltaOpening("player-2", [
          [
            { id: "n1", suit: "SPADE", value: 5, isFaceUp: true },
            { id: "n2", suit: "SPADE", value: 6, isFaceUp: true },
            { id: "n3", suit: "SPADE", value: 7, isFaceUp: true },
          ],
        ]),
      );

      expect(h.gameScene.meldManager.showOpponentMelds).toHaveBeenCalledWith(
        1,
        expect.any(Array),
      );
      expect(
        h.gameScene.playerIconManager.flashMeldIndicator,
      ).toHaveBeenCalledWith(1);
    });
  });

  describe("turn deadline updates", () => {
    type Listener = (...args: unknown[]) => void;

    function registerHandlers() {
      const handlers = new Map<string, Listener>();
      h.networkManager.on = jest.fn((event: string, cb: Listener) => {
        handlers.set(event, cb);
        return h.networkManager;
      });
      h.gameScene.showConnectionOverlay = jest.fn();
      h.gameScene.hideConnectionOverlay = jest.fn();
      h.gameScene.scene = { start: jest.fn() };
      (h.handler as any).setupEventListeners();
      return handlers;
    }

    it("adopts a deadline restarted by an activity-only action", () => {
      // The server restarts the clock on a hand reorder or a chat line and
      // sends only the new deadline. The local countdown must adopt it, or it
      // reaches zero while the server is still waiting for a move.
      const handlers = registerHandlers();
      const listener = handlers.get("turnDeadline");
      expect(listener).toBeDefined();

      listener!({
        turnDeadline: 1_700_000_000_000,
        serverTime: 1_699_999_000_000,
      });

      expect(h.gameScene.setTurnDeadline).toHaveBeenCalledWith(
        1_700_000_000_000,
        1_699_999_000_000,
      );
    });

    it("clears the countdown when the server has no timer", () => {
      const handlers = registerHandlers();

      handlers.get("turnDeadline")!({
        turnDeadline: null,
        serverTime: 1_699_999_000_000,
      });

      expect(h.gameScene.setTurnDeadline).toHaveBeenCalledWith(
        null,
        1_699_999_000_000,
      );
    });
  });

  describe("resync lock", () => {
    it("is released by a delta, not only by a full snapshot", () => {
      // A chain of bot turns emits deltas only. Holding the lock until a full
      // snapshot meant the human's board stayed locked (every action rejected)
      // for the whole chain, while their turn clock was already running.
      (h.handler as any).actions.beginResync();
      expect((h.handler as any).actions.isResyncing).toBe(true);

      (h.handler as any).handleGameStateDelta({
        version: 2,
        currentPlayerId: "player-2",
        phase: "MELD",
        drawPileSize: 40,
        discardPileTop: null,
        discardCardDrawnId: null,
        jokerDiscardPending: false,
        changedPlayers: [
          {
            id: "player-2",
            name: "Bob",
            handSize: 4,
            hasOpened: true,
            melds: [],
            isCurrentPlayer: true,
            isConnected: true,
            score: 0,
            predictionStreak: 0,
          },
        ],
      });

      expect((h.handler as any).actions.canAct).toBe(true);
    });
  });

  describe("handleGameStateDelta", () => {
    it("patches the acting player and re-renders incrementally", () => {
      const delta = {
        version: 5,
        currentPlayerId: "player-2",
        phase: "MELD",
        drawPileSize: 40,
        discardPileTop: { id: "d1", suit: "SPADE", value: 9, isFaceUp: true },
        discardCardDrawnId: null,
        jokerDiscardPending: false,
        changedPlayers: [
          {
            id: "player-2",
            name: "Bob",
            handSize: 4,
            hasOpened: true,
            melds: [[{ id: "m1", suit: "HEART", value: 10, isFaceUp: true }]],
            isCurrentPlayer: true,
            isConnected: true,
            score: 0,
          },
        ],
      };

      (h.handler as any).handleGameStateDelta(delta);

      const state = h.handler.getServerState()!;
      expect(state.version).toBe(5);
      expect(state.currentPlayerId).toBe("player-2");
      expect(state.drawPileSize).toBe(40);
      expect(state.phase).toBe("MELD");

      const bob = state.players.find((p) => p.id === "player-2")!;
      expect(bob.handSize).toBe(4);
      expect(bob.hasOpened).toBe(true);
      expect(bob.isCurrentPlayer).toBe(true);
      expect(bob.melds).toHaveLength(1);
      // Previous current player is cleared.
      expect(
        state.players.find((p) => p.id === "player-1")!.isCurrentPlayer,
      ).toBe(false);
      // The local hand survives a public delta.
      expect(state.myHand).toHaveLength(2);

      // A delta only carries the players it changed, so only their visuals are
      // rebuilt — not the whole table.
      expect(
        h.gameScene.meldManager.updatePlayerFromServerState,
      ).toHaveBeenCalledWith(
        1,
        delta.changedPlayers[0].melds,
        expect.any(Function),
      );
      expect(
        h.gameScene.meldManager.updateFromServerState,
      ).not.toHaveBeenCalled();
      expect(h.gameScene.updateScores).toHaveBeenCalled();
      // player-2 just opened -> meld view + indicator flash.
      expect(h.gameScene.meldManager.showOpponentMelds).toHaveBeenCalledWith(
        1,
        delta.changedPlayers[0].melds,
      );
      expect(
        h.gameScene.playerIconManager.flashMeldIndicator,
      ).toHaveBeenCalledWith(1);
      expect(h.gameScene.setCurrentPhase).toHaveBeenCalledWith("MELD");
      expect(h.gameScene.setIsMyTurn).toHaveBeenCalledWith(false);
    });

    it("applies another player's meld when the actor added a card to it", () => {
      // Adding to an opponent's meld changes their entry, not just the actor's.
      // If that entry is dropped, the client keeps the pre-add meld and rejects
      // the second add as an invalid extension.
      const meldCard = {
        id: "m9",
        suit: "HEART" as const,
        value: 10,
        isFaceUp: true,
      };
      (h.handler as any).handleGameStateDelta({
        version: 6,
        currentPlayerId: "player-1",
        phase: "MELD",
        drawPileSize: 40,
        discardPileTop: null,
        discardCardDrawnId: null,
        jokerDiscardPending: false,
        changedPlayers: [
          {
            id: "player-1",
            name: "Alice",
            handSize: 1,
            hasOpened: true,
            melds: [],
            isCurrentPlayer: true,
            isConnected: true,
            score: 0,
            predictionStreak: 0,
          },
          {
            id: "player-2",
            name: "Bob",
            handSize: 3,
            hasOpened: true,
            melds: [[meldCard]],
            isCurrentPlayer: false,
            isConnected: true,
            score: 0,
            predictionStreak: 0,
          },
        ],
      });

      // Both entries are re-rendered incrementally.
      expect(
        h.gameScene.meldManager.updatePlayerFromServerState,
      ).toHaveBeenCalledWith(0, [], expect.any(Function));
      expect(
        h.gameScene.meldManager.updatePlayerFromServerState,
      ).toHaveBeenCalledWith(1, [[meldCard]], expect.any(Function));
      // And the store now holds the owner's updated meld for local validation.
      expect(h.handler.getServerState()!.players[1].melds).toEqual([
        [meldCard],
      ]);
    });

    it("ignores deltas that arrive before any full state", () => {
      (h.handler as any).currentServerState = null;
      expect(() =>
        (h.handler as any).handleGameStateDelta({
          version: 1,
          changedPlayers: [{ id: "player-2" }],
        }),
      ).not.toThrow();
      expect(
        h.gameScene.meldManager.updatePlayerFromServerState,
      ).not.toHaveBeenCalled();
    });
  });

  describe("handleError resync policy", () => {
    beforeEach(() => {
      h.networkManager.getGameState.mockClear();
      h.gameScene.showMessage.mockClear();
    });

    it("does not resync when the server rejects an action", () => {
      (h.handler as any).handleError({
        code: ErrorCode.NOT_YOUR_TURN,
        message: "not your turn",
      });

      // Local state is still valid; a resync would be wasted (and the endpoint
      // is rate-limited, so rejecting in a loop could spin).
      expect(h.networkManager.getGameState).not.toHaveBeenCalled();
      expect(h.gameScene.showMessage).toHaveBeenCalled();
    });

    it("does not resync on a rate-limit rejection", () => {
      (h.handler as any).handleError({
        code: ErrorCode.RATE_LIMIT_EXCEEDED,
        message: "slow down",
      });

      expect(h.networkManager.getGameState).not.toHaveBeenCalled();
    });

    it("resyncs when the client may be out of step", () => {
      (h.handler as any).handleError({
        code: ErrorCode.INVALID_GAME_STATE,
        message: "bad state",
      });

      expect(h.networkManager.getGameState).toHaveBeenCalledTimes(1);
    });
  });

  describe("snapBackCard", () => {
    it("returns the card to its origin in 150ms", () => {
      h.handler.snapBackCard(h.cardGO as any);

      expect(h.tweens.killTweensOf).toHaveBeenCalledWith(h.cardGO);
      const tween = h.tweens.add.mock.calls[0][0] as any;
      expect(tween.duration).toBe(DISCARD_DURATION);
      expect(tween.ease).toBe("Back.easeOut");
      expect(tween.x).toBe(10);
      expect(tween.y).toBe(20);
    });
  });

  describe("reconnect UX", () => {
    function registerHandlers() {
      const handlers = new Map<string, Function>();
      h.networkManager.on = jest.fn((event: string, cb: Function) => {
        handlers.set(event, cb);
        return h.networkManager;
      });
      h.gameScene.showConnectionOverlay = jest.fn();
      h.gameScene.hideConnectionOverlay = jest.fn();
      h.gameScene.scene = { start: jest.fn() };
      (h.handler as any).setupEventListeners();
      return handlers;
    }

    it("keeps the player in the game on reconnect_failed (no menu eject)", () => {
      const handlers = registerHandlers();

      handlers.get("reconnect_failed")!();

      expect(h.gameScene.scene.start).not.toHaveBeenCalled();
      expect(h.networkManager.disconnect).not.toHaveBeenCalled();
    });

    it("shows a retry banner when the connection drops or goes offline", () => {
      const handlers = registerHandlers();

      handlers.get("connection_state")!({ status: "offline" });
      expect(h.gameScene.showConnectionOverlay).toHaveBeenCalledWith(
        expect.stringMatching(/nemaš vezu|internetom/i),
        expect.any(Function),
      );

      handlers.get("connection_state")!({ status: "reconnecting", attempt: 3 });
      expect(h.gameScene.showConnectionOverlay).toHaveBeenCalledWith(
        expect.stringContaining("3"),
      );

      handlers.get("connection_state")!({ status: "connected" });
      expect(h.gameScene.hideConnectionOverlay).toHaveBeenCalled();
    });
  });
});
