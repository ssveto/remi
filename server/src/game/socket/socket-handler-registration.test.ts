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
    noteClientActivity: jest.fn(),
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
      handleDrawCard: (socket, data, reply) =>
        h.actionHandlers.handleDrawCard(socket, data, reply),
      handleDrawFromDiscard: (socket, data, reply) =>
        h.actionHandlers.handleDrawFromDiscard(socket, data, reply),
      handleTakeFinishingCard: (socket, data, reply) =>
        h.actionHandlers.handleTakeFinishingCard(socket, data, reply),
      handleDiscardCard: (socket, data, reply) =>
        h.actionHandlers.handleDiscardCard(socket, data, reply),
      handleLayMelds: (socket, data, reply) =>
        h.actionHandlers.handleLayMelds(socket, data, reply),
      handleSkipMeld: (socket, data, reply) =>
        h.actionHandlers.handleSkipMeld(socket, data, reply),
      handleAddToMeld: (socket, data, reply) =>
        h.actionHandlers.handleAddToMeld(socket, data, reply),
      handleReorderHand: (socket, data, reply) =>
        h.actionHandlers.handleReorderHand(socket, data, reply),
      handleUndoSpecialDraw: (socket, data, reply) =>
        h.actionHandlers.handleUndoSpecialDraw(socket, data, reply),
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

  describe("gameplay acknowledgements", () => {
    /**
     * The regression this guards: every gameplay handler was registered as
     * `(socket, data) => handler(socket, data)`, dropping the ack callback
     * socket.io passes as the second argument. The wrapper therefore had no
     * callback to answer, the client never got an ack, and it held its action
     * lock until the 5s watchdog force-resynced. Every human move took five
     * seconds and was reported as "still in process".
     */
    function readySocket() {
      const h = createHandlerHarness();
      const connection = wire(h);
      const socket = createMockSocket("socket-1");
      const room = {
        id: "ABC123",
        players: [{ id: "socket-1", socketId: "socket-1" }],
        updateActivity: jest.fn(),
        getPlayer: jest.fn(() => ({ id: "socket-1", isBot: false })),
        shouldAIControlPlayer: jest.fn(() => false),
        getHumanConnectedPlayerCount: jest.fn(() => 1),
        toJSON: jest.fn(() => ({ id: "ABC123" })),
      };
      const gameState = createMockGameState();
      (h.roomManager.getRoom as jest.Mock).mockReturnValue(room);
      (h.roomManager.getRoomIdForPlayer as jest.Mock).mockReturnValue("ABC123");
      h.gameStates.set("ABC123", gameState as never);
      h.sockets.setMapping("socket-1", "socket-1");
      connection(socket);
      return { h, socket, gameState };
    }

    it("answers drawCard with an ack carrying the request id", async () => {
      const { socket } = readySocket();
      const draw = handlerFor(socket, SocketEvent.DRAW_CARD)!;
      const ack = jest.fn();

      await draw({ requestId: "req-draw" }, ack);

      expect(ack).toHaveBeenCalledTimes(1);
      expect(ack).toHaveBeenCalledWith(
        expect.objectContaining({ requestId: "req-draw", ok: true }),
      );
    });

    it("answers discardCard with an ack", async () => {
      const { socket } = readySocket();
      const discard = handlerFor(socket, SocketEvent.DISCARD_CARD)!;
      const ack = jest.fn();

      await discard({ requestId: "req-discard", cardId: "card-1" }, ack);

      expect(ack).toHaveBeenCalledWith(
        expect.objectContaining({ requestId: "req-discard", ok: true }),
      );
    });

    it("answers a rejected move too, so the client can release its lock", async () => {
      const { h, socket, gameState } = readySocket();
      (gameState.drawCard as jest.Mock).mockReturnValue({
        success: false,
        error: { code: ErrorCode.NOT_YOUR_TURN, message: "nope" },
      });
      const draw = handlerFor(socket, SocketEvent.DRAW_CARD)!;
      const ack = jest.fn();

      await draw({ requestId: "req-bad" }, ack);

      expect(ack).toHaveBeenCalledWith(
        expect.objectContaining({
          requestId: "req-bad",
          ok: false,
          code: ErrorCode.NOT_YOUR_TURN,
        }),
      );
      // And it did not silently vanish into a room broadcast.
      expect(h.io.to).not.toHaveBeenCalledWith("ABC123");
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
      // One atomic snapshot (public state + private hand) is sent to the
      // rejoining player instead of a room-wide broadcast plus a client resync.
      expect(emit).toHaveBeenCalledWith(
        SocketEvent.GAME_SYNC,
        expect.objectContaining({
          // One encoded, authoritative snapshot: it rebuilds the client's card
          // dictionary, so sender and receiver cannot drift.
          format: "d1",
          full: true,
          myHandIds: [],
        }),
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
