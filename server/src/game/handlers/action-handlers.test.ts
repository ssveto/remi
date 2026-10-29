// Gameplay action handler coverage (moved from game-server.test.ts).
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import { ErrorCode, SocketEvent } from "../../../../shared";
import {
  createHandlerHarness,
  createMockGameState,
  createMockSocket,
} from "../../test-support/game-server-harness";

jest.mock("../../room-manager");
jest.mock("../../models/ServerGameState");
jest.mock("../ServerAIManager", () => ({
  ServerAIManager: jest.fn().mockImplementation(() => ({
    initialize: jest.fn(),
    runTurn: jest.fn(),
    notifyOpponentAction: jest.fn(),
  })),
}));

function setupGameContext(
  h: ReturnType<typeof createHandlerHarness>,
  socket: ReturnType<typeof createMockSocket>,
  playerId: string,
  roomId: string,
  gameState = createMockGameState(),
) {
  const room = {
    id: roomId,
    players: [
      { id: playerId, socketId: socket.id },
      { id: "socket-2", socketId: "socket-2" },
    ],
    updateActivity: jest.fn(),
    getHumanConnectedPlayerCount: jest.fn().mockReturnValue(2),
    getPlayer: jest.fn().mockReturnValue({ id: playerId, isBot: false }),
    shouldAIControlPlayer: jest.fn().mockReturnValue(false),
    toJSON: jest.fn().mockReturnValue({ id: roomId }),
  };

  (h.roomManager.getRoom as jest.Mock).mockReturnValue(room);
  (h.roomManager.getRoomIdForPlayer as jest.Mock).mockReturnValue(roomId);
  h.gameStates.set(roomId, gameState as any);
  h.sockets.setMapping(socket.id, playerId);
  (h.io.sockets.sockets.get as any).mockImplementation((id: string) =>
    id === socket.id ? socket : createMockSocket(id),
  );

  return { room, gameState };
}

describe("ActionHandlers", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  describe("Draw Card", () => {
    it("should handle draw card action", () => {
      const h = createHandlerHarness();
      const socket = createMockSocket("socket-1");
      const { gameState } = setupGameContext(h, socket, "socket-1", "ABC123");

      h.actionHandlers.handleDrawCard(socket as any, {});

      expect(gameState.drawCard).toHaveBeenCalledWith("socket-1");
      // A draw changes only shared scalars and the actor's hand size/phase, so
      // it goes out as a delta plus a hand update — not a full snapshot.
      expect(gameState.getPublicDeltaFor).toHaveBeenCalledWith("socket-1", []);
      expect(gameState.getPublicState).not.toHaveBeenCalled();
    });

    it("should emit error on invalid draw", () => {
      const h = createHandlerHarness();
      const socket = createMockSocket("socket-1");
      const { gameState } = setupGameContext(h, socket, "socket-1", "ABC123");
      (gameState.drawCard as jest.Mock).mockReturnValue({
        success: false,
        error: { code: ErrorCode.WRONG_PHASE, message: "Not draw phase" },
      });

      h.actionHandlers.handleDrawCard(socket as any, {});

      expect(socket.emit).toHaveBeenCalledWith(
        SocketEvent.ERROR,
        expect.objectContaining({ code: ErrorCode.WRONG_PHASE }),
      );
    });
  });

  describe("Draw From Discard", () => {
    it("should handle draw from discard", () => {
      const h = createHandlerHarness();
      const socket = createMockSocket("socket-1");
      const { gameState } = setupGameContext(h, socket, "socket-1", "ABC123");

      h.actionHandlers.handleDrawFromDiscard(socket as any, {});

      expect(gameState.drawFromDiscard).toHaveBeenCalledWith("socket-1");
    });
  });

  describe("Take Finishing Card", () => {
    it("should handle taking finishing card", () => {
      const h = createHandlerHarness();
      const socket = createMockSocket("socket-1");
      const { gameState } = setupGameContext(h, socket, "socket-1", "ABC123");

      h.actionHandlers.handleTakeFinishingCard(socket as any, {});

      expect(gameState.takeFinishingCard).toHaveBeenCalledWith("socket-1");
    });
  });

  describe("Discard Card", () => {
    it("should handle discard and continue game", () => {
      const h = createHandlerHarness();
      const socket = createMockSocket("socket-1");
      const { gameState } = setupGameContext(h, socket, "socket-1", "ABC123");

      h.actionHandlers.handleDiscardCard(socket as any, {
        cardId: "card-1",
      });

      expect(gameState.discardCard).toHaveBeenCalledWith("socket-1", "card-1");
      expect(gameState.getPublicState).toHaveBeenCalled();
    });
  });

  describe("Lay Melds", () => {
    it("should handle laying melds", () => {
      const h = createHandlerHarness();
      const socket = createMockSocket("socket-1");
      const { gameState } = setupGameContext(h, socket, "socket-1", "ABC123");

      h.actionHandlers.handleLayMelds(socket as any, {
        melds: [["card-1", "card-2", "card-3"]],
      });

      expect(gameState.layMelds).toHaveBeenCalledWith("socket-1", [
        ["card-1", "card-2", "card-3"],
      ]);
    });

    it("should emit error on invalid melds", () => {
      const h = createHandlerHarness();
      const socket = createMockSocket("socket-1");
      const { gameState } = setupGameContext(h, socket, "socket-1", "ABC123");
      (gameState.layMelds as jest.Mock).mockReturnValue({
        success: false,
        error: { code: ErrorCode.INVALID_MELD, message: "Invalid meld" },
      });

      h.actionHandlers.handleLayMelds(socket as any, {
        melds: [["invalid"]],
      });

      expect(socket.emit).toHaveBeenCalledWith(
        SocketEvent.ERROR,
        expect.objectContaining({ code: ErrorCode.INVALID_MELD }),
      );
    });
  });

  describe("Skip Meld", () => {
    it("should handle skip meld phase", () => {
      const h = createHandlerHarness();
      const socket = createMockSocket("socket-1");
      const { gameState } = setupGameContext(h, socket, "socket-1", "ABC123");

      h.actionHandlers.handleSkipMeld(socket as any, {});

      expect(gameState.skipMeld).toHaveBeenCalledWith("socket-1");
      expect(h.io.to).toHaveBeenCalledWith("ABC123");
      expect(h.io.emit).toHaveBeenCalledWith(
        SocketEvent.MELD_PHASE_SKIPPED,
        expect.objectContaining({ playerId: "socket-1" }),
      );
    });
  });

  describe("Add To Meld", () => {
    it("should handle adding card to existing meld", () => {
      const h = createHandlerHarness();
      const socket = createMockSocket("socket-1");
      const { gameState } = setupGameContext(h, socket, "socket-1", "ABC123");

      h.actionHandlers.handleAddToMeld(
        socket as any,
        {
          cardId: "card-1",
          meldOwner: "socket-2",
          meldIndex: 0,
        } as never,
      );

      expect(gameState.addToMeld).toHaveBeenCalledWith(
        "socket-1",
        "card-1",
        "socket-2",
        0,
      );
      // The owner's entry changed too (their melds grew), so the same patch
      // must carry both players or their board stays stale until turn end.
      expect(gameState.getPublicDeltaFor).toHaveBeenCalledWith("socket-1", [
        "socket-2",
      ]);
    });

    it("does not repeat the actor when adding to their own meld", () => {
      const h = createHandlerHarness();
      const socket = createMockSocket("socket-1");
      const { gameState } = setupGameContext(h, socket, "socket-1", "ABC123");

      h.actionHandlers.handleAddToMeld(
        socket as any,
        {
          cardId: "card-1",
          meldOwner: "socket-1",
          meldIndex: 0,
        } as never,
      );

      expect(gameState.getPublicDeltaFor).toHaveBeenCalledWith("socket-1", []);
    });
  });

  describe("Reorder Hand", () => {
    it("should handle hand reordering and send a hand-only update to the player", () => {
      const h = createHandlerHarness();
      const socket = createMockSocket("socket-1");
      const { gameState } = setupGameContext(h, socket, "socket-1", "ABC123");

      h.actionHandlers.handleReorderHand(socket as any, {
        fromIndex: 0,
        toIndex: 5,
      });

      expect(gameState.reorderHand).toHaveBeenCalledWith("socket-1", 0, 5);
      // Reorder only affects the caller's hand, so it must not rebuild the
      // full public state (getPublicState) for the room.
      expect(socket.emit).toHaveBeenCalledWith(
        SocketEvent.MY_HAND_UPDATE,
        expect.objectContaining({ version: 1 }),
      );
      expect(gameState.getPublicState).not.toHaveBeenCalled();
      // Should NOT broadcast to all players
      expect(h.io.to).not.toHaveBeenCalled();
    });
  });

  describe("Undo Special Draw", () => {
    it("should handle undo special draw", () => {
      const h = createHandlerHarness();
      const socket = createMockSocket("socket-1");
      const { gameState } = setupGameContext(h, socket, "socket-1", "ABC123");

      h.actionHandlers.handleUndoSpecialDraw(socket as any, {});

      expect(gameState.undoSpecialDraw).toHaveBeenCalledWith("socket-1");
      expect(socket.emit).toHaveBeenCalledWith(
        SocketEvent.UNDO_CONFIRMED,
        expect.objectContaining({ type: "DRAW_FROM_DISCARD" }),
      );
    });
  });

  describe("Chat Messages", () => {
    it("should broadcast chat messages to room", () => {
      const h = createHandlerHarness();
      const socket = createMockSocket("socket-1");
      const room = {
        id: "ABC123",
        getPlayer: jest.fn().mockReturnValue({
          id: "socket-1",
          name: "TestPlayer",
        }),
      };
      (h.roomManager.getRoom as jest.Mock).mockReturnValue(room);
      (h.roomManager.getRoomIdForPlayer as jest.Mock).mockReturnValue("ABC123");
      h.sockets.setMapping("socket-1", "socket-1");

      h.actionHandlers.handleChatMessage(socket as any, {
        message: "Hello!",
      });

      expect(h.io.to).toHaveBeenCalledWith("ABC123");
      expect(h.io.emit).toHaveBeenCalledWith(
        SocketEvent.CHAT_MESSAGE,
        expect.objectContaining({
          playerName: "TestPlayer",
          message: "Hello!",
          timestamp: expect.any(Number),
        }),
      );
    });
  });

  describe("Error Handling", () => {
    it("should handle game action when player not found", () => {
      const h = createHandlerHarness();
      const socket = createMockSocket("socket-1");

      h.actionHandlers.handleDrawCard(socket as any, {});

      expect(socket.emit).toHaveBeenCalledWith(
        SocketEvent.ERROR,
        expect.objectContaining({ code: ErrorCode.PLAYER_NOT_FOUND }),
      );
    });

    it("should handle game action when game not started", () => {
      const h = createHandlerHarness();
      const socket = createMockSocket("socket-1");
      h.sockets.setMapping("socket-1", "socket-1");
      (h.roomManager.getRoomIdForPlayer as jest.Mock).mockReturnValue("ABC123");
      // Don't add game state

      h.actionHandlers.handleDrawCard(socket as any, {});

      expect(socket.emit).toHaveBeenCalledWith(
        SocketEvent.ERROR,
        expect.objectContaining({ code: ErrorCode.GAME_NOT_STARTED }),
      );
    });
  });
});
