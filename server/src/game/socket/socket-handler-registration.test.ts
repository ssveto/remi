// Socket wiring coverage: registration order, GET_ROOMS and REJOIN_ROOM.
// (moved from game-server.test.ts)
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
import { registerSocketHandlers } from "./socket-handler-registration";

jest.mock("../../room-manager");
jest.mock("../../models/ServerGameState");
jest.mock("../ServerAIManager", () => ({
  ServerAIManager: jest.fn().mockImplementation(() => ({
    initialize: jest.fn(),
    runTurn: jest.fn(),
    notifyOpponentAction: jest.fn(),
  })),
}));

function wire(h: ReturnType<typeof createHandlerHarness>) {
  registerSocketHandlers({
    io: h.io as never,
    rateLimiter: h.rateLimiter,
    clientErrorThrottle: h.clientErrorThrottle,
    roomManager: h.roomManager,
    gameStates: h.gameStates,
    sessionStore: h.sessionStore as never,
    sockets: h.sockets,
    broadcaster: h.broadcaster,
    timers: h.timers,
    emitError: (socket, error) =>
      h.broadcaster.emitToSocket(socket, SocketEvent.ERROR, error),
    getGameContext: h.getGameContext,
    checkAndRunAITurn: h.checkAndRunAITurn,
    handlers: {
      handleCreateRoom: (socket, data) =>
        h.roomHandlers.handleCreateRoom(socket, data),
      handleJoinRoom: (socket, data) =>
        h.roomHandlers.handleJoinRoom(socket, data),
      handleLeaveRoom: (socket, data, callback) =>
        h.roomHandlers.handleLeaveRoom(socket, data, callback),
      handleStartGame: (socket, data) =>
        h.roomHandlers.handleStartGame(socket, data),
      handleStartNewRound: (socket, data) =>
        h.roundHandlers.handleStartNewRound(socket, data),
      handleDrawCard: (socket, data) =>
        h.actionHandlers.handleDrawCard(socket, data),
      handleDrawFromDiscard: (socket, data) =>
        h.actionHandlers.handleDrawFromDiscard(socket, data),
      handleTakeFinishingCard: (socket, data) =>
        h.actionHandlers.handleTakeFinishingCard(socket, data),
      handleDiscardCard: (socket, data) =>
        h.actionHandlers.handleDiscardCard(socket, data),
      handleLayMelds: (socket, data) =>
        h.actionHandlers.handleLayMelds(socket, data),
      handleSkipMeld: (socket, data) =>
        h.actionHandlers.handleSkipMeld(socket, data),
      handleAddToMeld: (socket, data) =>
        h.actionHandlers.handleAddToMeld(socket, data),
      handleReorderHand: (socket, data) =>
        h.actionHandlers.handleReorderHand(socket, data),
      handleUndoSpecialDraw: (socket, data) =>
        h.actionHandlers.handleUndoSpecialDraw(socket, data),
      handleChatMessage: (socket, data) =>
        h.actionHandlers.handleChatMessage(socket, data),
      handleDisconnect: (socket, reason) =>
        h.roomHandlers.handleDisconnect(socket, reason),
    },
  });

  const call = (h.io.on as jest.Mock).mock.calls.find(
    ([event]) => event === "connection",
  );
  return call![1] as (socket: ReturnType<typeof createMockSocket>) => void;
}

function handlerFor(
  socket: ReturnType<typeof createMockSocket>,
  event: string,
) {
  return socket.on.mock.calls.find(([name]) => name === event)?.[1] as
    ((...args: unknown[]) => unknown) | undefined;
}

describe("registerSocketHandlers", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  it("registers every event in the original order", () => {
    const h = createHandlerHarness();
    const connection = wire(h);
    const socket = createMockSocket("socket-1");

    connection(socket);

    expect(socket.on.mock.calls.map(([event]) => event)).toEqual([
      "error",
      "disconnect",
      SocketEvent.CREATE_ROOM,
      SocketEvent.JOIN_ROOM,
      SocketEvent.LEAVE_ROOM,
      SocketEvent.START_GAME,
      SocketEvent.START_NEW_ROUND,
      SocketEvent.GET_ROOMS,
      SocketEvent.JOIN_LOBBY,
      SocketEvent.LEAVE_LOBBY,
      SocketEvent.REJOIN_ROOM,
      SocketEvent.ADD_BOT,
      SocketEvent.REMOVE_BOT,
      SocketEvent.GET_GAME_STATE,
      SocketEvent.PREDICT_WIN,
      SocketEvent.DRAW_CARD,
      SocketEvent.DRAW_FROM_DISCARD,
      SocketEvent.TAKE_FINISHING_CARD,
      SocketEvent.DISCARD_CARD,
      SocketEvent.LAY_MELDS,
      SocketEvent.SKIP_MELD,
      SocketEvent.ADD_TO_MELD,
      SocketEvent.REORDER_HAND,
      SocketEvent.UNDO_SPECIAL_DRAW,
      SocketEvent.CHAT_MESSAGE,
      SocketEvent.VOICE_CLIP,
    ]);
  });

  describe("Get Rooms", () => {
    it("should return room list to requester only", async () => {
      const h = createHandlerHarness();
      const connection = wire(h);
      const socket = createMockSocket("socket-1");
      const emit = socket.emit;
      const rooms = [
        {
          id: "ABC",
          hostName: "Host1",
          playerCount: 2,
          maxPlayers: 3,
          hasStarted: false,
          createdAt: Date.now(),
        },
      ];
      (h.roomManager.getPublicRooms as jest.Mock).mockReturnValue(rooms);
      connection(socket);

      const getRoomsHandler = handlerFor(socket, SocketEvent.GET_ROOMS);
      await getRoomsHandler!();

      expect(h.roomManager.getPublicRooms).toHaveBeenCalled();
      expect(emit).toHaveBeenCalledWith(SocketEvent.ROOM_LIST, rooms);
      expect(h.io.to).not.toHaveBeenCalled();
    });
  });

  describe("Reconnection", () => {
    it("should handle successful reconnection", async () => {
      const h = createHandlerHarness();
      const connection = wire(h);
      const socket = createMockSocket("new-socket-id");
      const emit = socket.emit;
      const room = {
        id: "ABC123",
        getPlayer: jest.fn().mockReturnValue({
          id: "player-1",
          name: "TestPlayer",
          socketId: "old-socket-id",
          isConnected: false,
        }),
        players: [{ id: "player-1", name: "TestPlayer" }],
        toJSON: jest.fn().mockReturnValue({ id: "ABC123" }),
        getHumanConnectedPlayerCount: jest.fn().mockReturnValue(1),
        shouldAIControlPlayer: jest.fn().mockReturnValue(false),
      };
      const gameState = createMockGameState({
        playerOrderIds: ["player-1"],
        currentPlayerIndexValue: 0,
      });

      (h.roomManager.getRoom as jest.Mock).mockReturnValue(room);
      (h.roomManager.rejoinRoom as jest.Mock).mockReturnValue({
        success: true,
      });
      (h.roomManager.getRoomIdForPlayer as jest.Mock).mockReturnValue("ABC123");
      (h.io.sockets.sockets.get as jest.Mock).mockReturnValue(socket);
      h.gameStates.set("ABC123", gameState as any);
      // Guest rejoin is validated against a stored session token
      h.sessionStore.issue("player-1", "ABC123", "token-123");
      connection(socket);

      const reconnectHandler = handlerFor(socket, SocketEvent.REJOIN_ROOM);
      await reconnectHandler!({
        roomId: "ABC123",
        playerId: "player-1",
        playerName: "TestPlayer",
        sessionToken: "token-123",
      });

      expect(socket.join).toHaveBeenCalledWith("ABC123");
      expect(gameState.setPlayerConnected).toHaveBeenCalledWith(
        "player-1",
        true,
      );
      expect(h.io.to).toHaveBeenCalledWith("ABC123");
      expect(emit).toHaveBeenCalledWith(
        SocketEvent.PLAYER_RECONNECTED,
        expect.objectContaining({ playerId: "player-1" }),
      );
      // The private per-player hand update is sent over the socket
      expect(emit).toHaveBeenCalledWith(
        SocketEvent.MY_HAND_UPDATE,
        expect.any(Object),
      );
    });

    it("should reject reconnection to non-existent room", async () => {
      const h = createHandlerHarness();
      const connection = wire(h);
      const socket = createMockSocket("socket-1");
      const emit = socket.emit;
      (h.roomManager.getRoom as jest.Mock).mockReturnValue(undefined);
      connection(socket);

      const reconnectHandler = handlerFor(socket, SocketEvent.REJOIN_ROOM);
      await reconnectHandler!({
        roomId: "ABC123",
        playerId: "player-1",
        playerName: "TestPlayer",
      });

      expect(emit).toHaveBeenCalledWith(
        SocketEvent.ERROR,
        expect.objectContaining({ code: ErrorCode.ROOM_NOT_FOUND }),
      );
    });
  });
});
