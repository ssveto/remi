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
    },
    discardPileSprite,
    showMessage: jest.fn(),
    getTurnNumber: jest.fn(() => 5),
    updateScores: jest.fn(),
    setCurrentPhase: jest.fn(),
    setIsMyTurn: jest.fn(),
    updatePhaseUI: jest.fn(),
  };

  const networkManager: any = {
    discardCard: jest.fn(),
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

      expect(h.networkManager.discardCard).toHaveBeenCalledWith("c1");
      expect(h.gameScene.handManager.destroyCardSafely).toHaveBeenCalledWith(
        h.cardGO,
      );
      expect(h.discardPileSprite.setFrame).toHaveBeenCalled();
      expect(h.discardPileSprite.setVisible).toHaveBeenCalledWith(true);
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
        changedPlayer: {
          id: "player-2",
          name: "Bob",
          handSize: 4,
          hasOpened: true,
          melds: [[{ id: "m1", suit: "HEART", value: 10, isFaceUp: true }]],
          isCurrentPlayer: true,
          isConnected: true,
          score: 0,
        },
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

      // A delta only carries the acting player's melds, so only that player's
      // visuals are rebuilt — not the whole table.
      expect(
        h.gameScene.meldManager.updatePlayerFromServerState,
      ).toHaveBeenCalledWith(
        1,
        delta.changedPlayer.melds,
        expect.any(Function),
      );
      expect(
        h.gameScene.meldManager.updateFromServerState,
      ).not.toHaveBeenCalled();
      expect(h.gameScene.updateScores).toHaveBeenCalled();
      // player-2 just opened -> meld view + indicator flash.
      expect(h.gameScene.meldManager.showOpponentMelds).toHaveBeenCalledWith(
        1,
        delta.changedPlayer.melds,
      );
      expect(
        h.gameScene.playerIconManager.flashMeldIndicator,
      ).toHaveBeenCalledWith(1);
      expect(h.gameScene.setCurrentPhase).toHaveBeenCalledWith("MELD");
      expect(h.gameScene.setIsMyTurn).toHaveBeenCalledWith(false);
    });

    it("ignores deltas that arrive before any full state", () => {
      (h.handler as any).currentServerState = null;
      expect(() =>
        (h.handler as any).handleGameStateDelta({
          version: 1,
          changedPlayer: { id: "player-2" },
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
        expect.stringMatching(/offline/i),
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
