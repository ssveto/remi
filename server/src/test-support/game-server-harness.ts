import type { Server, Socket } from "socket.io";
import { SocketEvent, createError } from "../../../shared";
import type { RoomManager } from "../room-manager";
import type { ServerGameState } from "../models/ServerGameState";
import { SocketRegistry } from "../game/socket/socket-registry";
import { TimerRegistry } from "../game/turn/timer-registry";
import { TurnDiagnostics } from "../game/turn/turn-diagnostics";
import { GameBroadcaster } from "../game/broadcast/game-broadcaster";
import { ProtocolMetrics } from "../game/protocol-metrics";
import { RoomHandlers } from "../game/handlers/room-handlers";
import { ActionHandlers } from "../game/handlers/action-handlers";
import { RoundHandlers } from "../game/handlers/round-handlers";
import { TurnController } from "../game/handlers/turn-controller";
import { createGameContextResolver } from "../game/handlers/game-context";
import {
  ClientErrorThrottle,
  SocketRateLimiter,
} from "../game/socket-rate-limiter";
import logger from "../utils/logger";

export function createMockSocket(id = "socket-1") {
  return {
    id,
    join: jest.fn(),
    leave: jest.fn(),
    emit: jest.fn(),
    on: jest.fn(),
    disconnect: jest.fn(),
    to: jest.fn().mockReturnThis(),
    data: {} as Record<string, unknown>,
  };
}

export function createMockIO() {
  return {
    on: jest.fn(),
    to: jest.fn().mockReturnThis(),
    emit: jest.fn(),
    sockets: { sockets: { get: jest.fn() } },
  };
}

export function createMockRoomManager() {
  return {
    createRoom: jest.fn(),
    joinRoom: jest.fn(),
    rejoinRoom: jest.fn(),
    leaveRoom: jest.fn(),
    addBot: jest.fn(),
    removeBot: jest.fn(),
    getRoom: jest.fn(),
    getRoomIdForPlayer: jest.fn(),
    getPublicRooms: jest.fn().mockReturnValue([]),
    getStats: jest.fn().mockReturnValue({}),
    disconnectPlayer: jest.fn(),
    destroy: jest.fn(),
    setOnRoomDeleted: jest.fn(),
  };
}

export function createMockGameState(overrides: Record<string, unknown> = {}) {
  return {
    playerOrderIds: ["socket-1", "socket-2"],
    currentPlayerIndexValue: 0,
    drawCard: jest.fn().mockReturnValue({
      success: true,
      card: { id: "card-1", suit: "HEART", value: 5 },
    }),
    drawFromDiscard: jest.fn().mockReturnValue({
      success: true,
      card: { id: "card-1", suit: "HEART", value: 5 },
    }),
    takeFinishingCard: jest.fn().mockReturnValue({
      success: true,
      card: { id: "card-1", suit: "HEART", value: 5 },
    }),
    discardCard: jest.fn().mockReturnValue({
      success: true,
      card: { id: "card-1", suit: "HEART", value: 5 },
      roundOver: false,
    }),
    layMelds: jest.fn().mockReturnValue({ success: true, melds: [] }),
    skipMeld: jest.fn().mockReturnValue({ success: true }),
    addToMeld: jest.fn().mockReturnValue({
      success: true,
      card: { id: "card-1", suit: "HEART", value: 5 },
    }),
    reorderHand: jest.fn().mockReturnValue({ success: true }),
    undoSpecialDraw: jest.fn().mockReturnValue({
      success: true,
      newCard: { id: "card-1", suit: "HEART", value: 5 },
      undoType: "DISCARD",
    }),
    hasPlayerOpened: jest.fn().mockReturnValue(false),
    getPublicState: jest.fn().mockReturnValue({
      version: 1,
      currentPlayerId: "socket-1",
      phase: "MELD",
      players: [],
      drawPileSize: 50,
      discardPileTop: null,
      finishingCard: null,
    }),
    getPrivateState: jest.fn().mockReturnValue({
      myHand: [],
      drewFinishingCard: false,
    }),
    getPublicDeltaFor: jest.fn().mockReturnValue({
      version: 1,
      currentPlayerId: "socket-1",
      phase: "MELD",
      drawPileSize: 50,
      discardPileTop: null,
      discardCardDrawnId: null,
      jokerDiscardPending: false,
      changedPlayers: [
        {
          id: "socket-1",
          name: "TestPlayer",
          handSize: 5,
          hasOpened: false,
          melds: [],
          isCurrentPlayer: true,
          isConnected: true,
          score: 0,
          predictionStreak: 0,
        },
      ],
    }),
    getVersion: jest.fn().mockReturnValue(1),
    isPredictionRevealed: jest.fn().mockReturnValue(false),
    setPlayerConnected: jest.fn(),
    setTurnDeadline: jest.fn(),
    getTurnDeadline: jest.fn().mockReturnValue(null),
    handleRoundEnd: jest.fn().mockReturnValue({
      roundScores: new Map([
        ["player-1", -50],
        ["player-2", 50],
      ]),
      cumulativeScores: new Map([
        ["player-1", -50],
        ["player-2", 50],
      ]),
      isFinalRound: false,
    }),
    startNewRound: jest.fn(),
    forceDiscardForTimeout: jest
      .fn()
      .mockReturnValue({ success: true, roundOver: false }),
    isRoundOver: jest.fn().mockReturnValue({ roundOver: true }),
    getCurrentRound: jest.fn().mockReturnValue(1),
    getTotalRounds: jest.fn().mockReturnValue(10),
    getHandSizes: jest.fn().mockReturnValue({ "socket-1": 5, "socket-2": 4 }),
    getOpenedPlayerIds: jest.fn().mockReturnValue([]),
    currentPhase: "DRAW",
    getPlayerName: jest.fn().mockReturnValue("TestPlayer"),
    getGameStats: jest.fn().mockReturnValue({
      winner: { id: "player-1", name: "TestPlayer", score: -50 },
      finalScores: [],
      roundResults: [],
      totalRounds: 10,
      totalTurns: 5,
      gameLength: 120,
    }),
    ...overrides,
  };
}

export interface HandlerHarnessOptions {
  io?: ReturnType<typeof createMockIO>;
  roomManager?: ReturnType<typeof createMockRoomManager>;
  gameStates?: Map<string, ServerGameState>;
  aiManagers?: Map<string, unknown>;
}

/**
 * Build all four handler groups against real registries, a real broadcaster and
 * a fake room manager. Handlers are composed exactly as GameServer composes
 * them, so their cross-calls keep the production order.
 */
export function createHandlerHarness(options: HandlerHarnessOptions = {}) {
  const io = options.io ?? createMockIO();
  const roomManager = (options.roomManager ??
    createMockRoomManager()) as unknown as RoomManager;
  const gameStates = options.gameStates ?? new Map<string, ServerGameState>();
  const aiManagers = options.aiManagers ?? new Map<string, unknown>();
  const processingTurn = new Map<string, boolean>();

  const sockets = new SocketRegistry(io as unknown as Server);
  const timers = new TimerRegistry();
  const turnDiagnostics = new TurnDiagnostics();
  const rateLimiter = new SocketRateLimiter();
  const clientErrorThrottle = new ClientErrorThrottle();
  const sessionStore = {
    issue: jest.fn().mockReturnValue({ sessionToken: "test-token" }),
    isValid: jest.fn().mockReturnValue(true),
    delete: jest.fn(),
    deleteByRoom: jest.fn(),
  };

  const metrics = new ProtocolMetrics();
  const broadcaster = new GameBroadcaster({
    io: io as unknown as Server,
    roomManager,
    gameStates,
    sockets,
    onStateBroadcast: jest.fn(),
    metrics,
  });

  const sendError = (
    socket: Socket,
    errorCode: Parameters<typeof createError>[0],
    details?: string,
  ) => {
    logger.warn(
      { socketId: socket.id, errorCode, details },
      "📤 Sending error to client",
    );
    broadcaster.emitToSocket(
      socket,
      SocketEvent.ERROR,
      createError(errorCode, details),
    );
  };

  const getGameContext = createGameContextResolver({
    roomManager,
    gameStates,
    sockets,
  });

  // The handlers call each other (room -> turn -> room), so they are bound
  // through a holder that is filled in dependency order.
  const handlers = {} as {
    room: RoomHandlers;
    round: RoundHandlers;
    turn: TurnController;
    action: ActionHandlers;
  };

  const broadcastGameState = (roomId: string) =>
    broadcaster.broadcastGameState(roomId);
  const broadcastGameDelta = (
    roomId: string,
    actorPlayerId: string,
    extraChangedPlayerIds: string[] = [],
  ) =>
    broadcaster.broadcastGameDelta(
      roomId,
      actorPlayerId,
      extraChangedPlayerIds,
    );
  const handleRoundEnd = (
    roomId: string,
    winnerId: string,
    usedFinishingCard: boolean,
    openedAndFinished: boolean,
  ) =>
    handlers.round.handleRoundEnd(
      roomId,
      winnerId,
      usedFinishingCard,
      openedAndFinished,
    );
  const checkAndRunAITurn = (roomId: string) =>
    handlers.turn.checkAndRunAITurn(roomId);

  handlers.room = new RoomHandlers({
    io: io as unknown as Server,
    roomManager,
    gameStates,
    aiManagers: aiManagers as never,
    processingTurn,
    sessionStore: sessionStore as never,
    sockets,
    broadcaster,
    timers,
    rateLimiter,
    clientErrorThrottle,
    sendError,
    broadcastGameState,
    broadcastGameDelta,
    handleRoundEnd,
    checkAndRunAITurn,
  });

  handlers.round = new RoundHandlers({
    roomManager,
    gameStates,
    aiManagers: aiManagers as never,
    sockets,
    broadcaster,
    timers,
    sendError,
    broadcastGameState,
    checkAndRunAITurn,
  });

  handlers.turn = new TurnController({
    gameStates,
    roomManager,
    timers,
    turnDiagnostics,
    runAITurn: (roomId) => handlers.room.runAITurn(roomId),
    broadcastGameState,
    publishTurnDeadline: (roomId: string) =>
      broadcaster.publishTurnDeadline(roomId),
    handleRoundEnd,
  });

  handlers.action = new ActionHandlers({
    roomManager,
    gameStates,
    aiManagers: aiManagers as never,
    sockets,
    broadcaster,
    getGameContext,
    broadcastGameState,
    broadcastGameDelta,
    sendHandUpdate: (roomId: string, playerId: string) =>
      broadcaster.sendHandUpdate(roomId, playerId),
    handleRoundEnd,
    checkAndRunAITurn,
  });

  return {
    io,
    roomManager,
    gameStates,
    aiManagers,
    processingTurn,
    sockets,
    timers,
    turnDiagnostics,
    rateLimiter,
    clientErrorThrottle,
    sessionStore,
    metrics,
    broadcaster,
    roomHandlers: handlers.room,
    actionHandlers: handlers.action,
    roundHandlers: handlers.round,
    turnController: handlers.turn,
    getGameContext,
    sendError,
    broadcastGameState,
    handleRoundEnd,
    checkAndRunAITurn,
  };
}

export type HandlerHarness = ReturnType<typeof createHandlerHarness>;
