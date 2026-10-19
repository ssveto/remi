// Round lifecycle handler coverage (moved from game-server.test.ts).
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

describe("RoundHandlers", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  it("should handle round end and schedule next round", () => {
    const h = createHandlerHarness();
    const socket = createMockSocket("socket-1");
    const room = {
      id: "ABC123",
      players: [
        { id: "socket-1", socketId: "socket-1" },
        { id: "socket-2", socketId: "socket-2" },
      ],
      hasStarted: true,
      updateActivity: jest.fn(),
    };
    const gameState = createMockGameState({
      discardCard: jest.fn().mockReturnValue({
        success: true,
        card: { id: "card-1" },
        roundOver: true,
        winner: "socket-1",
      }),
    });

    (h.roomManager.getRoom as jest.Mock).mockReturnValue(room);
    (h.roomManager.getRoomIdForPlayer as jest.Mock).mockReturnValue("ABC123");
    h.gameStates.set("ABC123", gameState as any);
    h.sockets.setMapping("socket-1", "socket-1");

    h.actionHandlers.handleDiscardCard(socket as any, {
      roomId: "ABC123",
      cardId: "card-1",
    });

    expect(gameState.handleRoundEnd).toHaveBeenCalledWith(
      "socket-1",
      false,
      false,
    );
    expect(h.io.emit).toHaveBeenCalledWith(
      SocketEvent.ROUND_ENDED,
      expect.objectContaining({
        round: 1,
        winner: expect.objectContaining({ id: "socket-1" }),
      }),
    );

    // Fast-forward to next round
    jest.advanceTimersByTime(5000);
    expect(gameState.startNewRound).toHaveBeenCalled();
  });

  it("should handle final round and game over", () => {
    const h = createHandlerHarness();
    const socket = createMockSocket("socket-1");
    const room = {
      id: "ABC123",
      players: [
        { id: "socket-1", socketId: "socket-1" },
        { id: "socket-2", socketId: "socket-2" },
      ],
      hasStarted: true,
      updateActivity: jest.fn(),
    };
    const gameState = createMockGameState({
      discardCard: jest.fn().mockReturnValue({
        success: true,
        card: { id: "card-1" },
        roundOver: true,
        winner: "socket-1",
      }),
      handleRoundEnd: jest.fn().mockReturnValue({
        roundScores: new Map(),
        cumulativeScores: new Map(),
        isFinalRound: true,
      }),
    });

    (h.roomManager.getRoom as jest.Mock).mockReturnValue(room);
    (h.roomManager.getRoomIdForPlayer as jest.Mock).mockReturnValue("ABC123");
    h.gameStates.set("ABC123", gameState as any);
    h.sockets.setMapping("socket-1", "socket-1");

    h.actionHandlers.handleDiscardCard(socket as any, {
      roomId: "ABC123",
      cardId: "card-1",
    });

    // Fast-forward game over delay
    jest.advanceTimersByTime(3000);

    expect(h.io.emit).toHaveBeenCalledWith(
      SocketEvent.GAME_OVER,
      expect.any(Object),
    );
    expect(h.gameStates.has("ABC123")).toBe(false);
  });

  describe("Start New Round (Manual)", () => {
    it("should allow host to start new round manually", () => {
      const h = createHandlerHarness();
      const socket = createMockSocket("socket-1");
      const room = {
        id: "ABC123",
        isHost: jest.fn().mockReturnValue(true),
        hasStarted: true,
        players: [{ id: "socket-1", socketId: "socket-1" }],
      };
      const gameState = createMockGameState();

      (h.roomManager.getRoom as jest.Mock).mockReturnValue(room);
      h.gameStates.set("ABC123", gameState as any);
      h.sockets.setMapping("socket-1", "socket-1");

      h.roundHandlers.handleStartNewRound(socket as any, {
        roomId: "ABC123",
      });

      expect(gameState.startNewRound).toHaveBeenCalled();
      expect(h.io.emit).toHaveBeenCalledWith(
        SocketEvent.ROUND_STARTED,
        expect.any(Object),
      );
    });

    it("should reject non-host from starting new round", () => {
      const h = createHandlerHarness();
      const socket = createMockSocket("socket-2");
      const room = {
        id: "ABC123",
        isHost: jest.fn().mockReturnValue(false),
        hasStarted: true,
      };

      (h.roomManager.getRoom as jest.Mock).mockReturnValue(room);
      h.sockets.setMapping("socket-2", "socket-2");

      h.roundHandlers.handleStartNewRound(socket as any, {
        roomId: "ABC123",
      });

      expect(socket.emit).toHaveBeenCalledWith(
        SocketEvent.ERROR,
        expect.objectContaining({ code: ErrorCode.NOT_HOST }),
      );
    });

    it("should handle start new round when game state throws", () => {
      const h = createHandlerHarness();
      const socket = createMockSocket("socket-1");
      const room = {
        id: "ABC123",
        isHost: jest.fn().mockReturnValue(true),
        hasStarted: true,
      };
      const gameState = createMockGameState({
        startNewRound: jest.fn().mockImplementation(() => {
          throw new Error("Cannot start new round");
        }),
      });

      (h.roomManager.getRoom as jest.Mock).mockReturnValue(room);
      h.gameStates.set("ABC123", gameState as any);
      h.sockets.setMapping("socket-1", "socket-1");

      h.roundHandlers.handleStartNewRound(socket as any, {
        roomId: "ABC123",
      });

      expect(h.io.to).toHaveBeenCalledWith("ABC123");
      expect(h.io.emit).toHaveBeenCalledWith(
        SocketEvent.ERROR,
        expect.objectContaining({ code: ErrorCode.INTERNAL_SERVER_ERROR }),
      );
    });
  });
});
