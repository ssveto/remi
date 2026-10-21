// Room lifecycle handler coverage (moved from game-server.test.ts).
import {
  describe,
  expect,
  it,
  jest,
  beforeEach,
  afterEach,
} from "@jest/globals";
import { ErrorCode, SocketEvent } from "../../../../shared";
import { ServerGameState } from "../../models/ServerGameState";
import { ServerAIManager } from "../ServerAIManager";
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

describe("RoomHandlers", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  describe("Room Creation", () => {
    it("should create a room and emit events", async () => {
      const h = createHandlerHarness();
      const socket = createMockSocket("socket-1");
      const room = {
        id: "ABC123",
        toJSON: jest
          .fn()
          .mockReturnValue({ id: "ABC123", hostId: "socket-1", players: [] }),
      };
      (h.roomManager.createRoom as jest.Mock).mockReturnValue(room);

      await h.roomHandlers.handleCreateRoom(socket as any, {
        playerName: "TestHost",
        maxPlayers: 3,
        isPrivate: false,
        password: undefined,
      });

      expect(h.roomManager.createRoom).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "socket-1",
          name: "TestHost",
          isHost: true,
          isConnected: true,
        }),
        3,
        false,
        undefined,
      );
      expect(socket.join).toHaveBeenCalledWith("ABC123");
      expect(socket.emit).toHaveBeenCalledWith(
        SocketEvent.ROOM_CREATED,
        expect.objectContaining({ success: true, roomId: "ABC123" }),
      );
      expect(socket.emit).toHaveBeenCalledWith(
        SocketEvent.ROOM_UPDATED,
        expect.any(Object),
      );
    });

    it("should handle room creation errors", async () => {
      const h = createHandlerHarness();
      const socket = createMockSocket("socket-1");
      (h.roomManager.createRoom as jest.Mock).mockImplementation(() => {
        throw new Error("Database error");
      });

      await h.roomHandlers.handleCreateRoom(socket as any, {
        playerName: "TestHost",
        maxPlayers: 3,
        isPrivate: false,
      });

      expect(socket.emit).toHaveBeenCalledWith(
        SocketEvent.ERROR,
        expect.objectContaining({ code: ErrorCode.INTERNAL_SERVER_ERROR }),
      );
    });
  });

  describe("Room Joining", () => {
    it("should allow player to join a room", async () => {
      const h = createHandlerHarness();
      const socket = createMockSocket("socket-2");
      const room = {
        id: "ABC123",
        isFull: jest.fn().mockReturnValue(false),
        hasStarted: false,
        toJSON: jest.fn().mockReturnValue({
          id: "ABC123",
          players: [{ id: "socket-1" }, { id: "socket-2" }],
        }),
      };
      (h.roomManager.joinRoom as jest.Mock).mockReturnValue({
        success: true,
        room,
      });

      await h.roomHandlers.handleJoinRoom(socket as any, {
        roomId: "ABC123",
        playerName: "TestPlayer",
        password: undefined,
      });

      expect(h.roomManager.joinRoom).toHaveBeenCalledWith(
        "ABC123",
        expect.objectContaining({ name: "TestPlayer", isHost: false }),
        undefined,
      );
      expect(socket.join).toHaveBeenCalledWith("ABC123");
      expect(socket.emit).toHaveBeenCalledWith(
        SocketEvent.ROOM_JOINED,
        expect.objectContaining({ success: true, roomId: "ABC123" }),
      );
      expect(h.io.to).toHaveBeenCalledWith("ABC123");
    });

    it("should reject join with incorrect password", async () => {
      const h = createHandlerHarness();
      const socket = createMockSocket("socket-2");
      (h.roomManager.joinRoom as jest.Mock).mockReturnValue({
        success: false,
        error: "Incorrect password",
      });

      await h.roomHandlers.handleJoinRoom(socket as any, {
        roomId: "ABC123",
        playerName: "TestPlayer",
        password: "wrongpass",
      });

      expect(socket.emit).toHaveBeenCalledWith(
        SocketEvent.ERROR,
        expect.objectContaining({ code: ErrorCode.ROOM_NOT_FOUND }),
      );
    });

    it("should allow player to join a full room", async () => {
      const h = createHandlerHarness();
      const socket = createMockSocket("socket-3");
      const room = {
        id: "ABC123",
        isFull: jest.fn().mockReturnValue(true),
        hasStarted: false,
        players: [
          { id: "socket-1", name: "Host", socketId: "socket-1" },
          { id: "socket-2", name: "P2", socketId: "socket-2" },
          { id: "socket-3", name: "P3", socketId: "socket-3" },
        ],
        startGame: jest.fn(),
        isHost: jest.fn().mockReturnValue(false),
        toJSON: jest.fn().mockReturnValue({ id: "ABC123" }),
      };
      (h.roomManager.joinRoom as jest.Mock).mockReturnValue({
        success: true,
        room,
      });
      (h.roomManager.getRoom as jest.Mock).mockReturnValue(room);
      (h.roomManager.getRoomIdForPlayer as jest.Mock).mockReturnValue("ABC123");

      await h.roomHandlers.handleJoinRoom(socket as any, {
        roomId: "ABC123",
        playerName: "TestPlayer",
      });

      expect(socket.join).toHaveBeenCalledWith("ABC123");
      expect(socket.emit).toHaveBeenCalledWith(
        SocketEvent.ROOM_JOINED,
        expect.objectContaining({ success: true }),
      );
    });
  });

  describe("Leave Room", () => {
    it("should handle player leaving room", async () => {
      const h = createHandlerHarness();
      const socket = createMockSocket("socket-1");
      (h.roomManager.leaveRoom as jest.Mock).mockReturnValue({
        success: true,
        roomId: "ABC123",
      });
      const room = {
        toJSON: jest.fn().mockReturnValue({ id: "ABC123", players: [] }),
      };
      (h.roomManager.getRoom as jest.Mock).mockReturnValue(room);
      h.sockets.setMapping("socket-1", "socket-1");

      h.roomHandlers.handleLeaveRoom(socket as any, { roomId: "ABC123" });

      expect(socket.leave).toHaveBeenCalledWith("ABC123");
      expect(h.roomManager.leaveRoom).toHaveBeenCalledWith("socket-1");
    });
  });

  describe("Game Start", () => {
    it("should start game when host requests it", async () => {
      const h = createHandlerHarness();
      const socket = createMockSocket("socket-1");
      const mockGameState = createMockGameState();
      (ServerGameState as unknown as jest.Mock).mockImplementation(
        () => mockGameState,
      );
      const room = {
        id: "ABC123",
        isHost: jest.fn().mockReturnValue(true),
        hasStarted: false,
        players: [
          { id: "socket-1", name: "Host", socketId: "socket-1" },
          { id: "socket-2", name: "P2", socketId: "socket-2" },
        ],
        startGame: jest.fn(),
        toJSON: jest.fn().mockReturnValue({ id: "ABC123" }),
        getHumanConnectedPlayerCount: jest.fn().mockReturnValue(2),
        getPlayer: jest.fn().mockReturnValue({ id: "socket-1", isBot: false }),
        shouldAIControlPlayer: jest.fn().mockReturnValue(false),
      };
      (h.roomManager.getRoomIdForPlayer as jest.Mock).mockReturnValue("ABC123");
      (h.roomManager.getRoom as jest.Mock).mockReturnValue(room);
      h.sockets.setMapping("socket-1", "socket-1");

      h.roomHandlers.handleStartGame(socket as any, { totalRounds: 10 });

      expect(room.startGame).toHaveBeenCalled();
      expect(ServerGameState).toHaveBeenCalledWith(
        ["socket-1", "socket-2"],
        expect.any(Map),
        10,
        expect.any(Map),
      );
      expect(ServerAIManager).toHaveBeenCalled();
      expect(h.io.to).toHaveBeenCalledWith("ABC123");
      expect(h.io.emit.mock.calls).toContainEqual([SocketEvent.GAME_STARTED]);
      expect(h.io.emit.mock.calls).toContainEqual([
        SocketEvent.ROUND_STARTED,
        { round: 1, totalRounds: 10 },
      ]);
    });

    it("passes each bot's lobby tier through to the AI manager", async () => {
      // The link between the stored `botDifficulty` and the AI's per-seat
      // tiers. If it breaks, every bot silently plays at the default (EXPERT)
      // no matter what the host picked — which is exactly what used to happen.
      const h = createHandlerHarness();
      const socket = createMockSocket("socket-1");
      const mockGameState = createMockGameState();
      (ServerGameState as unknown as jest.Mock).mockImplementation(
        () => mockGameState,
      );
      const room = {
        id: "ABC123",
        isHost: jest.fn().mockReturnValue(true),
        hasStarted: false,
        players: [
          { id: "socket-1", name: "Host", socketId: "socket-1", isBot: false },
          {
            id: "bot-1",
            name: "Bot 1",
            isBot: true,
            botDifficulty: "EASY",
          },
          {
            id: "bot-2",
            name: "Bot 2",
            isBot: true,
            botDifficulty: "HARD",
          },
        ],
        startGame: jest.fn(),
        toJSON: jest.fn().mockReturnValue({ id: "ABC123" }),
        getHumanConnectedPlayerCount: jest.fn().mockReturnValue(1),
        getPlayer: jest.fn().mockReturnValue({ id: "socket-1", isBot: false }),
        shouldAIControlPlayer: jest.fn().mockReturnValue(false),
      };
      (h.roomManager.getRoomIdForPlayer as jest.Mock).mockReturnValue("ABC123");
      (h.roomManager.getRoom as jest.Mock).mockReturnValue(room);
      h.sockets.setMapping("socket-1", "socket-1");

      h.roomHandlers.handleStartGame(socket as any, { totalRounds: 10 });

      const results = (ServerAIManager as unknown as jest.Mock).mock.results;
      const manager = results[results.length - 1]?.value as {
        initialize: jest.Mock;
      };

      expect(manager.initialize).toHaveBeenCalledWith(
        [1, 2],
        new Map([
          [1, "EASY"],
          [2, "HARD"],
        ]),
      );
    });

    it("omits a seat whose stored tier is not a real difficulty", async () => {
      // An unrecognised value must not reach the AI manager; the seat then
      // falls back to the manager's default instead of being given junk.
      const h = createHandlerHarness();
      const socket = createMockSocket("socket-1");
      (ServerGameState as unknown as jest.Mock).mockImplementation(() =>
        createMockGameState(),
      );
      const room = {
        id: "ABC123",
        isHost: jest.fn().mockReturnValue(true),
        hasStarted: false,
        players: [
          { id: "socket-1", name: "Host", isBot: false },
          { id: "bot-1", name: "Bot 1", isBot: true, botDifficulty: "bogus" },
        ],
        startGame: jest.fn(),
        toJSON: jest.fn().mockReturnValue({ id: "ABC123" }),
        getHumanConnectedPlayerCount: jest.fn().mockReturnValue(1),
        getPlayer: jest.fn().mockReturnValue({ id: "socket-1", isBot: false }),
        shouldAIControlPlayer: jest.fn().mockReturnValue(false),
      };
      (h.roomManager.getRoomIdForPlayer as jest.Mock).mockReturnValue("ABC123");
      (h.roomManager.getRoom as jest.Mock).mockReturnValue(room);
      h.sockets.setMapping("socket-1", "socket-1");

      h.roomHandlers.handleStartGame(socket as any, { totalRounds: 10 });

      const results = (ServerAIManager as unknown as jest.Mock).mock.results;
      const manager = results[results.length - 1]?.value as {
        initialize: jest.Mock;
      };

      expect(manager.initialize).toHaveBeenCalledWith([1], new Map());
    });

    it("should reject game start from non-host", async () => {
      const h = createHandlerHarness();
      const socket = createMockSocket("socket-2");
      const room = {
        id: "ABC123",
        isHost: jest.fn().mockReturnValue(false),
      };
      (h.roomManager.getRoomIdForPlayer as jest.Mock).mockReturnValue("ABC123");
      (h.roomManager.getRoom as jest.Mock).mockReturnValue(room);
      h.sockets.setMapping("socket-2", "socket-2");

      h.roomHandlers.handleStartGame(socket as any);

      expect(socket.emit).toHaveBeenCalledWith(
        SocketEvent.ERROR,
        expect.objectContaining({ code: ErrorCode.NOT_HOST }),
      );
    });

    it("should reject game start with too few players", async () => {
      const h = createHandlerHarness();
      const socket = createMockSocket("socket-1");
      const room = {
        id: "ABC123",
        isHost: jest.fn().mockReturnValue(true),
        players: [{ id: "socket-1" }],
        startGame: jest.fn().mockReturnValue(false),
        toJSON: jest.fn().mockReturnValue({ id: "ABC123" }),
      };
      (h.roomManager.getRoomIdForPlayer as jest.Mock).mockReturnValue("ABC123");
      (h.roomManager.getRoom as jest.Mock).mockReturnValue(room);
      h.sockets.setMapping("socket-1", "socket-1");

      h.roomHandlers.handleStartGame(socket as any);

      expect(h.io.to).toHaveBeenCalledWith("ABC123");
      expect(h.io.emit).toHaveBeenCalledWith(
        SocketEvent.ERROR,
        expect.objectContaining({ code: ErrorCode.TOO_FEW_PLAYERS }),
      );
    });
  });

  describe("Disconnection", () => {
    it("should handle player disconnection during game", () => {
      const h = createHandlerHarness();
      const socket = createMockSocket("socket-1");
      const room = {
        id: "ABC123",
        hasStarted: true,
        getPlayer: jest.fn().mockReturnValue({
          id: "socket-1",
          name: "TestPlayer",
          isConnected: true,
        }),
        players: [],
        toJSON: jest.fn().mockReturnValue({ id: "ABC123", players: [] }),
      };
      const gameState = createMockGameState({
        playerOrderIds: ["socket-1"],
        currentPlayerIndexValue: 0,
        isRoundOver: jest.fn().mockReturnValue({ roundOver: false }),
      });
      (h.roomManager.getRoomIdForPlayer as jest.Mock).mockReturnValue("ABC123");
      (h.roomManager.getRoom as jest.Mock).mockReturnValue(room);
      h.gameStates.set("ABC123", gameState as any);
      h.sockets.setMapping("socket-1", "socket-1");

      h.roomHandlers.handleDisconnect(socket as any, "transport close");

      expect(gameState.setPlayerConnected).toHaveBeenCalledWith(
        "socket-1",
        false,
      );
      expect(h.io.to).toHaveBeenCalledWith("ABC123");
      expect(h.io.emit).toHaveBeenCalledWith(
        SocketEvent.PLAYER_LEFT,
        expect.objectContaining({ playerId: "socket-1", disconnected: true }),
      );
    });

    it("should remove player from room if game has not started", () => {
      const h = createHandlerHarness();
      const socket = createMockSocket("socket-1");
      const room = {
        id: "ABC123",
        hasStarted: false,
        getPlayer: jest.fn().mockReturnValue({
          id: "socket-1",
          name: "TestPlayer",
          isConnected: true,
        }),
        players: [],
        toJSON: jest.fn().mockReturnValue({ id: "ABC123", players: [] }),
      };
      const gameState = createMockGameState({
        playerOrderIds: ["socket-1"],
        currentPlayerIndexValue: 0,
        isRoundOver: jest.fn().mockReturnValue({ roundOver: true }),
      });
      (h.roomManager.getRoomIdForPlayer as jest.Mock).mockReturnValue("ABC123");
      (h.roomManager.getRoom as jest.Mock).mockReturnValue(room);
      h.gameStates.set("ABC123", gameState as any);
      h.sockets.setMapping("socket-1", "socket-1");

      h.roomHandlers.handleDisconnect(
        socket as any,
        "client namespace disconnect",
      );

      expect(h.roomManager.disconnectPlayer).toHaveBeenCalledWith("socket-1");
    });

    it("clears limiter and client-error throttle state on disconnect", () => {
      const h = createHarnessForThrottle();
      const socket = createMockSocket("bye-socket");
      h.rateLimiter.clearSocket = jest.fn();
      h.clientErrorThrottle.clearSocket = jest.fn();

      h.roomHandlers.handleDisconnect(socket as any, "transport close");

      expect(h.rateLimiter.clearSocket).toHaveBeenCalledWith("bye-socket");
      expect(h.clientErrorThrottle.clearSocket).toHaveBeenCalledWith(
        "bye-socket",
      );
    });
  });
});

function createHarnessForThrottle() {
  return createHandlerHarness();
}
