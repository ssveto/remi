// server/src/game-server.ts
import { Server, Socket } from "socket.io";
import { RoomManager } from "./room-manager";
import { ServerGameState } from "./models/ServerGameState";
import logger from "./utils/logger";
import { ErrorCode, SocketEvent, createError } from "../../shared";

import { AIWorkerPool } from "./game/ai-worker-pool";
import {
  SocketRateLimiter,
  ClientErrorThrottle,
} from "./game/socket-rate-limiter";
import { SessionStore } from "./game/session-store";
import { ServerAIManager } from "./game/ServerAIManager";

import { ENV } from "./config/env";
import { SocketRegistry } from "./game/socket/socket-registry";
import { TimerRegistry } from "./game/turn/timer-registry";
import { TurnDiagnostics } from "./game/turn/turn-diagnostics";
import { GameBroadcaster } from "./game/broadcast/game-broadcaster";
import { RoomHandlers } from "./game/handlers/room-handlers";
import { ActionHandlers } from "./game/handlers/action-handlers";
import { RoundHandlers } from "./game/handlers/round-handlers";
import { TurnController } from "./game/handlers/turn-controller";
import { registerSocketHandlers } from "./game/socket/socket-handler-registration";
import { createGameContextResolver } from "./game/handlers/game-context";
import { ProtocolMetrics } from "./game/protocol-metrics";
import { toAdminRoomView, type AdminRoomView } from "./http/admin-room-view";
import type { GameContextResult } from "./game/handlers/types";

/**
 * Main game server class.
 *
 * Owns the shared state and wires the behavioural pieces together. The
 * implementation lives in game/socket (wiring and registries), game/broadcast,
 * game/turn and game/handlers.
 */
export class GameServer {
  private readonly rateLimiter = new SocketRateLimiter();
  private readonly clientErrorThrottle = new ClientErrorThrottle();

  private roomManager: RoomManager;
  private gameStates: Map<string, ServerGameState> = new Map();
  private aiManagers: Map<string, ServerAIManager> = new Map();
  private processingTurn: Map<string, boolean> = new Map();
  private readonly sessionStore = new SessionStore();
  private readonly protocolMetrics = new ProtocolMetrics();
  aiWorkerPool?: AIWorkerPool;

  private readonly sockets: SocketRegistry;
  private readonly timers = new TimerRegistry();
  private readonly turnDiagnostics = new TurnDiagnostics();
  private readonly broadcaster: GameBroadcaster;
  private readonly resolveGameContext: (
    socket: Socket,
    roomId?: string,
  ) => GameContextResult;

  private readonly roomHandlers: RoomHandlers;
  private readonly actionHandlers: ActionHandlers;
  private readonly roundHandlers: RoundHandlers;
  private readonly turnController: TurnController;

  constructor(
    private io: Server,
    private skipAiPool = false,
  ) {
    this.sessionStore.startCleanup();

    this.roomManager = new RoomManager((playerId, roomId) => {
      this.sessionStore.delete(playerId);
      const room = this.roomManager.getRoom(roomId);
      const player = room?.getPlayer(playerId);
      this.broadcaster.emitToRoom(roomId, SocketEvent.PLAYER_LEFT, {
        playerId,
        playerName: player?.name || "A player",
        disconnected: false,
      });
    });

    this.sockets = new SocketRegistry(io);

    this.broadcaster = new GameBroadcaster({
      io,
      roomManager: this.roomManager,
      gameStates: this.gameStates,
      sockets: this.sockets,
      onStateBroadcast: (roomId) => this.turnController.armTurnTimer(roomId),
      metrics: this.protocolMetrics,
    });

    this.resolveGameContext = createGameContextResolver({
      roomManager: this.roomManager,
      gameStates: this.gameStates,
      sockets: this.sockets,
    });

    this.roomHandlers = new RoomHandlers({
      io,
      roomManager: this.roomManager,
      gameStates: this.gameStates,
      aiManagers: this.aiManagers,
      processingTurn: this.processingTurn,
      sessionStore: this.sessionStore,
      sockets: this.sockets,
      broadcaster: this.broadcaster,
      timers: this.timers,
      rateLimiter: this.rateLimiter,
      clientErrorThrottle: this.clientErrorThrottle,
      aiWorkerPool: this.aiWorkerPool,
      sendError: (socket, code, details) =>
        this.sendError(socket, code, details),
      broadcastGameState: (roomId) => this.broadcastGameState(roomId),
      broadcastGameDelta: (roomId, actorPlayerId, extraChangedPlayerIds) =>
        this.broadcaster.broadcastGameDelta(
          roomId,
          actorPlayerId,
          extraChangedPlayerIds,
        ),
      handleRoundEnd: (
        roomId,
        winnerId,
        usedFinishingCard,
        openedAndFinished,
      ) =>
        this.roundHandlers.handleRoundEnd(
          roomId,
          winnerId,
          usedFinishingCard,
          openedAndFinished,
        ),
      checkAndRunAITurn: (roomId) =>
        this.turnController.checkAndRunAITurn(roomId),
    });

    this.actionHandlers = new ActionHandlers({
      roomManager: this.roomManager,
      gameStates: this.gameStates,
      aiManagers: this.aiManagers,
      sockets: this.sockets,
      broadcaster: this.broadcaster,
      getGameContext: (socket, roomId) => this.getGameContext(socket, roomId),
      broadcastGameState: (roomId) => this.broadcastGameState(roomId),
      broadcastGameDelta: (roomId, actorPlayerId, extraChangedPlayerIds) =>
        this.broadcaster.broadcastGameDelta(
          roomId,
          actorPlayerId,
          extraChangedPlayerIds,
        ),
      sendHandUpdate: (roomId, playerId) =>
        this.broadcaster.sendHandUpdate(roomId, playerId),
      handleRoundEnd: (
        roomId,
        winnerId,
        usedFinishingCard,
        openedAndFinished,
      ) =>
        this.roundHandlers.handleRoundEnd(
          roomId,
          winnerId,
          usedFinishingCard,
          openedAndFinished,
        ),
      checkAndRunAITurn: (roomId) =>
        this.turnController.checkAndRunAITurn(roomId),
    });

    this.roundHandlers = new RoundHandlers({
      roomManager: this.roomManager,
      gameStates: this.gameStates,
      aiManagers: this.aiManagers,
      sockets: this.sockets,
      broadcaster: this.broadcaster,
      timers: this.timers,
      sendError: (socket, code, details) =>
        this.sendError(socket, code, details),
      broadcastGameState: (roomId) => this.broadcastGameState(roomId),
      checkAndRunAITurn: (roomId) =>
        this.turnController.checkAndRunAITurn(roomId),
    });

    this.turnController = new TurnController({
      gameStates: this.gameStates,
      roomManager: this.roomManager,
      timers: this.timers,
      turnDiagnostics: this.turnDiagnostics,
      runAITurn: (roomId) => this.roomHandlers.runAITurn(roomId),
      broadcastGameState: (roomId) => this.broadcastGameState(roomId),
      publishTurnDeadline: (roomId) =>
        this.broadcaster.publishTurnDeadline(roomId),
      handleRoundEnd: (
        roomId,
        winnerId,
        usedFinishingCard,
        openedAndFinished,
      ) =>
        this.roundHandlers.handleRoundEnd(
          roomId,
          winnerId,
          usedFinishingCard,
          openedAndFinished,
        ),
    });

    this.roomManager.setOnRoomDeleted((roomId, room) => {
      this.gameStates.delete(roomId);
      this.aiManagers.delete(roomId);
      this.turnDiagnostics.delete(roomId);
      this.broadcaster.clearRoom(roomId);

      // Also clear any timers for this room
      for (const key of Array.from(this.timers.timers.keys())) {
        if (key.includes(`:${roomId}`) || key.includes(roomId)) {
          this.timers.clear(key);
        }
      }
      this.processingTurn.delete(roomId);
      this.sessionStore.deleteByRoom(roomId);

      if (room) {
        for (const player of room.players) {
          const socketId = this.sockets.playerToSocket.get(player.id);
          if (socketId) {
            this.sockets.clearMapping(socketId, player.id);
          }
          this.sessionStore.delete(player.id);
        }
      }
      logger.info(
        {
          roomId,
          socketMapSize: this.sockets.socketToPlayer.size,
          playerMapSize: this.sockets.playerToSocket.size,
        },
        "[GameServer] Cleaned up game state for deleted room",
      );
      this.broadcaster.broadcastPublicRooms();
    });

    // AI_WORKER_POOL_SIZE=0  -> auto (availableParallelism / cpus().length)
    // AI_WORKER_POOL_SIZE=N  -> exactly N workers
    if (!this.skipAiPool) {
      const poolSize =
        ENV.AI_WORKER_POOL_SIZE > 0 ? ENV.AI_WORKER_POOL_SIZE : undefined;
      this.aiWorkerPool = new AIWorkerPool(poolSize);
      this.aiWorkerPool.initialize().catch((err) => {
        logger.error({ err }, "Failed to initialize AI worker pool");
      });
    }

    this.setupSocketHandlers();
    logger.info("GameServer initialized");
  }

  /**
   * Set up all Socket.io event handlers
   */
  private setupSocketHandlers(): void {
    registerSocketHandlers({
      io: this.io,
      rateLimiter: this.rateLimiter,
      clientErrorThrottle: this.clientErrorThrottle,
      roomManager: this.roomManager,
      gameStates: this.gameStates,
      sessionStore: this.sessionStore,
      sockets: this.sockets,
      broadcaster: this.broadcaster,
      timers: this.timers,
      emitError: (socket, error) =>
        this.broadcaster.emitToSocket(socket, SocketEvent.ERROR, error),
      getGameContext: (socket, roomId) => this.getGameContext(socket, roomId),
      checkAndRunAITurn: (roomId) =>
        this.turnController.checkAndRunAITurn(roomId),
      noteClientActivity: (socket) => {
        const playerId = this.sockets.getPlayerId(socket.id);
        if (!playerId) return;
        const roomId = this.roomManager.getRoomIdForPlayer(playerId);
        if (!roomId) return;
        this.turnController.touchTurnTimer(roomId, playerId);
      },
      metrics: this.protocolMetrics,
      handlers: {
        handleCreateRoom: (socket, data) =>
          this.roomHandlers.handleCreateRoom(socket, data),
        handleJoinRoom: (socket, data) =>
          this.roomHandlers.handleJoinRoom(socket, data),
        handleLeaveRoom: (socket, data, callback) =>
          this.roomHandlers.handleLeaveRoom(socket, data, callback),
        handleStartGame: (socket, data) =>
          this.roomHandlers.handleStartGame(socket, data),
        handleStartNewRound: (socket, data) =>
          this.roundHandlers.handleStartNewRound(socket, data),
        handleDrawCard: (socket, data, reply) =>
          this.actionHandlers.handleDrawCard(socket, data, reply),
        handleDrawFromDiscard: (socket, data, reply) =>
          this.actionHandlers.handleDrawFromDiscard(socket, data, reply),
        handleTakeFinishingCard: (socket, data, reply) =>
          this.actionHandlers.handleTakeFinishingCard(socket, data, reply),
        handleDiscardCard: (socket, data, reply) =>
          this.actionHandlers.handleDiscardCard(socket, data, reply),
        handleLayMelds: (socket, data, reply) =>
          this.actionHandlers.handleLayMelds(socket, data, reply),
        handleSkipMeld: (socket, data, reply) =>
          this.actionHandlers.handleSkipMeld(socket, data, reply),
        handleAddToMeld: (socket, data, reply) =>
          this.actionHandlers.handleAddToMeld(socket, data, reply),
        handleReorderHand: (socket, data, reply) =>
          this.actionHandlers.handleReorderHand(socket, data, reply),
        handleUndoSpecialDraw: (socket, data, reply) =>
          this.actionHandlers.handleUndoSpecialDraw(socket, data, reply),
        handleChatMessage: (socket, data) =>
          this.actionHandlers.handleChatMessage(socket, data),
        handleDisconnect: (socket, reason) =>
          this.roomHandlers.handleDisconnect(socket, reason),
      },
    });
  }

  private getGameContext(socket: Socket, roomId?: string): GameContextResult {
    return this.resolveGameContext(socket, roomId);
  }

  /**
   * Send an error to a socket with a consistent format.
   */
  private sendError(
    socket: Socket,
    errorCode: ErrorCode,
    details?: string,
  ): void {
    logger.warn(
      { socketId: socket.id, errorCode, details },
      "📤 Sending error to client",
    );
    this.broadcaster.emitToSocket(
      socket,
      SocketEvent.ERROR,
      createError(errorCode, details),
    );
  }

  private broadcastGameState(roomId: string): void {
    this.broadcaster.broadcastGameState(roomId);
  }

  // ==========================================================================
  // PUBLIC API
  // ==========================================================================

  getStats() {
    return {
      ...this.roomManager.getStats(),
      activeGames: this.gameStates.size,
    };
  }

  /** Protocol counters, exposed through GET /metrics. */
  getProtocolStats() {
    return this.protocolMetrics.snapshot();
  }

  getPublicRooms() {
    return this.roomManager.getPublicRooms();
  }

  // ==========================================================================
  // ADMIN DIAGNOSTICS (read-only, reached only through the admin API)
  // ==========================================================================

  /**
   * Every room, including private and already-started ones.
   *
   * `getPublicRooms()` filters both out, so the inspector would show an empty
   * world during an actual match.
   */
  getRoomSnapshots(now: number = Date.now()): AdminRoomView[] {
    return this.roomManager
      .getAllRooms()
      .map((room) =>
        toAdminRoomView(room, this.gameStates.get(room.id) ?? null, now),
      )
      .sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  }

  /** One room, or null when it has just been deleted. */
  getRoomSnapshot(
    roomId: string,
    now: number = Date.now(),
  ): AdminRoomView | null {
    const room = this.roomManager.getRoom(roomId);
    if (!room) return null;
    return toAdminRoomView(room, this.gameStates.get(roomId) ?? null, now);
  }

  /**
   * Rooms whose turn is currently being processed.
   *
   * The one signal that answers "is this table stuck?" without a timestamp: pair
   * it with `turnDeadline` in the snapshot and a room that is still processing
   * long after its deadline is the pathological case.
   */
  getProcessingRoomIds(): string[] {
    const processing: string[] = [];
    for (const [roomId, active] of this.processingTurn) {
      if (active) processing.push(roomId);
    }
    return processing;
  }

  public resetRateLimiters(): void {
    this.rateLimiter.reset();
  }

  updatePlayerAvatarUrl(playerId: string, avatarUrl: string): void {
    const roomId = this.roomManager.getRoomIdForPlayer(playerId);
    if (!roomId) return;
    const room = this.roomManager.getRoom(roomId);
    if (!room) return;
    const player = room.getPlayer(playerId);
    if (player) player.avatarUrl = avatarUrl;
    const gs = this.gameStates.get(roomId);
    if (gs) gs.updatePlayerAvatarUrl(playerId, avatarUrl);
  }

  /**
   * Shutdown the game server - call this during graceful shutdown.
   * Cleans up all timers, notifies players, and clears state.
   */
  shutdown(): void {
    logger.info("[GameServer] Shutdown complete");

    // 1. Clear the session cleanup timer and drop all sessions
    this.sessionStore.dispose();
    this.sessionStore.clear();

    this.broadcaster.dispose();

    // 2. Clear all scheduled timers
    this.timers.dispose();

    // 2. Notify all players in active games
    for (const [roomId] of this.gameStates) {
      this.broadcaster.emitToRoom(
        roomId,
        SocketEvent.ERROR,
        createError(ErrorCode.INTERNAL_SERVER_ERROR, "Server shutting down"),
      );
    }

    this.aiWorkerPool?.shutdown().catch((err) => {
      logger.error({ err }, "AI worker pool shutdown error");
    });

    // 3. Clear all game states
    this.gameStates.clear();
    this.aiManagers.clear();
    this.turnDiagnostics.clear();

    // 4. Clear socket mappings
    this.sockets.clearAll();

    // 5. Cleanup room manager
    this.roomManager.destroy();

    logger.info("[GameServer] Shutdown complete");
  }

  destroy(): void {
    this.shutdown();
  }
}
