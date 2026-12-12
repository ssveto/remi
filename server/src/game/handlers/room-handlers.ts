import type { Server, Socket } from "socket.io";
import {
  ErrorCode,
  GAME_CONFIG,
  SocketEvent,
  createError,
} from "../../../../shared";
import type {
  CreateRoomRequest,
  JoinRoomRequest,
  LeaveRoomRequest,
  LeaveRoomResponse,
} from "../../../../shared/types/socket-events";
import type { RoomManager } from "../../room-manager";
import type { ServerGameState } from "../../models/ServerGameState";
import type { Player } from "../../models/Room";
import { ServerGameState as ServerGameStateClass } from "../../models/ServerGameState";
import type { ServerAIManager } from "../ServerAIManager";
import { ServerAIManager as ServerAIManagerClass } from "../ServerAIManager";
import { AIDifficulty } from "../../../../shared/AI/ai-player";

/** Tiers a bot may be created with; anything else falls back to the default. */
const BOT_DIFFICULTIES: readonly string[] = Object.values(AIDifficulty);
import { RemiGameStateAdapter } from "../RemiGameStateAdapter";
import type { AIWorkerPool } from "../ai-worker-pool";
import type { SessionStore } from "../session-store";
import type {
  ClientErrorThrottle,
  SocketRateLimiter,
} from "../socket-rate-limiter";
import type { SocketRegistry } from "../socket/socket-registry";
import type { GameBroadcaster } from "../broadcast/game-broadcaster";
import type { TimerRegistry } from "../turn/timer-registry";
import logger from "../../utils/logger";
import { sanitizeForLog, sanitizePlayerName } from "../../utils/sanitize";
import { hasDuplicateName, isValidRoomId } from "./input-validation";

export interface RoomHandlerDeps {
  io: Server;
  roomManager: RoomManager;
  gameStates: Map<string, ServerGameState>;
  aiManagers: Map<string, ServerAIManager>;
  processingTurn: Map<string, boolean>;
  sessionStore: SessionStore;
  sockets: SocketRegistry;
  broadcaster: GameBroadcaster;
  timers: TimerRegistry;
  rateLimiter: SocketRateLimiter;
  clientErrorThrottle: ClientErrorThrottle;
  aiWorkerPool?: AIWorkerPool;
  sendError(socket: Socket, errorCode: ErrorCode, details?: string): void;
  broadcastGameState(roomId: string): void;
  broadcastGameDelta(
    roomId: string,
    actorPlayerId: string,
    extraChangedPlayerIds?: string[],
  ): void;
  handleRoundEnd(
    roomId: string,
    winnerId: string,
    usedFinishingCard: boolean,
    openedAndFinished: boolean,
  ): void;
  checkAndRunAITurn(roomId: string): void;
}

/**
 * Room lifecycle: create/join/leave/start, disconnects, and AI turn execution.
 * Bodies are a 1:1 move from the former GameServer methods.
 */
export class RoomHandlers {
  constructor(private readonly deps: RoomHandlerDeps) {}

  handleDisconnect(socket: Socket, reason: string): void {
    const { sockets, broadcaster } = this.deps;
    const playerId = sockets.socketToPlayer.get(socket.id);

    this.deps.rateLimiter.clearSocket(socket.id);
    this.deps.clientErrorThrottle.clearSocket(socket.id);
    logger.info(
      { socketId: socket.id, playerId: playerId ?? "unknown", reason },
      "🔌 Client disconnected",
    );

    if (!playerId) return;

    const roomId =
      this.deps.roomManager.getRoomIdForPlayer(playerId) || "Undenifed";
    const gameState = roomId ? this.deps.gameStates.get(roomId) : null;
    const room = roomId ? this.deps.roomManager.getRoom(roomId) : null;

    const player = room?.getPlayer(playerId);
    const expectedSocketId = sockets.playerToSocket.get(playerId);
    if (
      expectedSocketId &&
      expectedSocketId !== socket.id &&
      player?.isConnected
    ) {
      logger.info(
        { playerId, roomId },
        "Disconnect event for already-reconnected player — skipping cleanup",
      );
      sockets.socketToPlayer.delete(socket.id);
      return;
    }

    // Read current turn state BEFORE disconnectPlayer mutates anything
    const currentPlayerId =
      gameState?.playerOrderIds[gameState.currentPlayerIndexValue];
    const isMidTurn =
      playerId === currentPlayerId &&
      gameState != null &&
      !gameState.isRoundOver();
    void isMidTurn;

    // Mark player as disconnected (grace period starts)
    this.deps.roomManager.disconnectPlayer(playerId);
    // If room was deleted by disconnectPlayer, skip remaining cleanup
    if (!this.deps.roomManager.getRoom(roomId)) {
      sockets.clearMapping(socket.id, playerId);
      broadcaster.broadcastPublicRooms();
      return;
    }
    gameState?.setPlayerConnected(playerId, false);

    if (room) {
      const roomPlayer = room.getPlayer(playerId);
      broadcaster.emitToRoom(roomId, SocketEvent.PLAYER_LEFT, {
        playerId,
        playerName: roomPlayer?.name || "Igrač",
        disconnected: true,
      });
      broadcaster.broadcastRoomUpdate(roomId);
      broadcaster.broadcastPublicRooms();
    }

    this.deps.timers.schedule(
      `ai_takeover_${roomId}_${playerId}`,
      () => this.deps.checkAndRunAITurn(roomId),
      30_000,
    );
    // Remove socket mapping but keep playerId for potential reconnection
    sockets.clearMapping(socket.id, playerId);
    logger.debug(
      { socketId: socket.id, playerId },
      "Socket-to-player mapping removed; player slot preserved for reconnection",
    );
  }

  async handleCreateRoom(
    socket: Socket,
    data: CreateRoomRequest,
  ): Promise<void> {
    const { broadcaster, sockets } = this.deps;

    if (socket.data.lobbyActionInFlight) {
      this.deps.sendError(
        socket,
        ErrorCode.INVALID_INPUT,
        "Radnja u sobi je već u toku",
      );
      return;
    }

    const sanitizedName = sanitizePlayerName(data.playerName);

    if (!sanitizedName) {
      this.deps.sendError(
        socket,
        ErrorCode.INVALID_PLAYER_NAME,
        "Ime igrača je obavezno (najviše 30 znakova)",
      );
      return;
    }
    socket.data.lobbyActionInFlight = true;
    try {
      const playerId = socket.data.playerId ?? socket.id;
      const player: Player = {
        id: playerId,
        name: sanitizedName,
        isHost: true,
        isBot: false,
        isConnected: true,
        joinedAt: Date.now(),
        accountId: socket.data.accountId,
        avatarUrl: socket.data.avatarUrl,
      };

      const room = await this.deps.roomManager.createRoom(
        player,
        data.maxPlayers,
        data.isPrivate,
        data.password,
      );

      socket.data.playerId = playerId;
      const sessionToken = this.deps.sessionStore.issue(
        playerId,
        room.id,
      ).sessionToken;

      socket.join(room.id);
      sockets.setMapping(socket.id, playerId);

      broadcaster.emitToSocket(socket, SocketEvent.ROOM_CREATED, {
        success: true,
        roomId: room.id,
        playerId,
        sessionToken,
      });

      broadcaster.emitToSocket(socket, SocketEvent.ROOM_UPDATED, room.toJSON());
      broadcaster.broadcastPublicRooms();

      logger.info(
        { roomId: room.id, playerName: sanitizeForLog(data.playerName) },
        "Room created",
      );
    } catch (error) {
      logger.error({ error }, "Error creating room");
      broadcaster.emitToSocket(
        socket,
        SocketEvent.ERROR,
        createError(ErrorCode.INTERNAL_SERVER_ERROR),
      );
    } finally {
      socket.data.lobbyActionInFlight = false;
    }
  }

  async handleJoinRoom(socket: Socket, data: JoinRoomRequest): Promise<void> {
    const { broadcaster, sockets } = this.deps;

    if (socket.data.lobbyActionInFlight) {
      this.deps.sendError(
        socket,
        ErrorCode.INVALID_INPUT,
        "Radnja u sobi je već u toku",
      );
      return;
    }

    const sanitizedName = sanitizePlayerName(data.playerName);
    if (!sanitizedName) {
      this.deps.sendError(
        socket,
        ErrorCode.INVALID_PLAYER_NAME,
        "Ime igrača je obavezno (najviše 30 znakova)",
      );
      return;
    }

    if (!isValidRoomId(data.roomId)) {
      this.deps.sendError(
        socket,
        ErrorCode.ROOM_NOT_FOUND,
        "Nevažeći kod sobe",
      );
      return;
    }

    socket.data.lobbyActionInFlight = true;
    try {
      const playerId = socket.data.playerId ?? socket.id;
      const player: Player = {
        id: playerId,
        name: sanitizedName,
        isHost: false,
        isBot: false,
        isConnected: true,
        joinedAt: Date.now(),
        accountId: socket.data.accountId,
        avatarUrl: socket.data.avatarUrl,
      };

      const room = this.deps.roomManager.getRoom(data.roomId);
      if (hasDuplicateName(room, sanitizedName, playerId)) {
        this.deps.sendError(
          socket,
          ErrorCode.DUPLICATE_PLAYER_NAME,
          "Ime igrača je već zauzeto",
        );
        return;
      }

      const result = await this.deps.roomManager.joinRoom(
        data.roomId,
        player,
        data.password,
      );

      if (!result.success) {
        broadcaster.emitToSocket(
          socket,
          SocketEvent.ERROR,
          createError(ErrorCode.ROOM_NOT_FOUND, result.error),
        );
        return;
      }

      socket.data.playerId = playerId;
      const sessionToken = this.deps.sessionStore.issue(
        playerId,
        data.roomId,
      ).sessionToken;

      socket.join(data.roomId);
      sockets.setMapping(socket.id, playerId);

      broadcaster.emitToSocket(socket, SocketEvent.ROOM_JOINED, {
        success: true,
        roomId: data.roomId,
        playerId,
        sessionToken,
      });

      broadcaster.emitToRoom(data.roomId, SocketEvent.PLAYER_JOINED, {
        playerId,
        playerName: sanitizedName,
      });

      broadcaster.emitToRoom(
        data.roomId,
        SocketEvent.ROOM_UPDATED,
        result.room!.toJSON(),
      );
      broadcaster.broadcastPublicRooms();

      logger.info(
        { playerName: sanitizeForLog(data.playerName), roomId: data.roomId },
        "Player joined room",
      );
    } catch (error) {
      logger.error({ error }, "Error joining room");
      broadcaster.emitToSocket(
        socket,
        SocketEvent.ERROR,
        createError(ErrorCode.INTERNAL_SERVER_ERROR),
      );
    } finally {
      socket.data.lobbyActionInFlight = false;
    }
  }

  handleLeaveRoom(
    socket: Socket,
    data: LeaveRoomRequest,
    callback?: (res: LeaveRoomResponse) => void,
  ): void {
    const { broadcaster, sockets } = this.deps;

    let playerId = sockets.socketToPlayer.get(socket.id);

    if (!playerId) {
      const dataPlayerId = socket.data?.playerId;
      if (dataPlayerId) {
        playerId = dataPlayerId;
        sockets.setMapping(socket.id, dataPlayerId);
        logger.warn(
          { socketId: socket.id, playerId },
          "LEAVE_ROOM: socketToPlayer mapping was stale; repaired from socket.data.playerId",
        );
      }
    }

    if (!playerId) {
      broadcaster.emitToSocket(
        socket,
        SocketEvent.ERROR,
        createError(ErrorCode.PLAYER_NOT_FOUND),
      );
      callback?.({ success: false, error: "Igrač nije pronađen" });
      return;
    }

    const result = this.deps.roomManager.leaveRoom(playerId);

    // Guard against undefined room IDs safely (leaveRoom may return
    // success:false with no roomId if the player wasn't tracked).
    if (result.roomId) {
      socket.leave(result.roomId);
    }

    sockets.clearMapping(socket.id, playerId);

    // Room may have been wiped instantly (last human left).
    const room = result.roomId
      ? this.deps.roomManager.getRoom(result.roomId)
      : undefined;
    if (!room) {
      broadcaster.broadcastPublicRooms();
      callback?.({ success: true, roomId: result.roomId });
      return;
    }

    logger.info(
      { roomId: room.id, playerId },
      "Player permanently left the room",
    );

    // Notify remaining players and drop the leaver's session.
    broadcaster.emitToRoom(room.id, SocketEvent.PLAYER_LEFT, { playerId });
    this.deps.sessionStore.delete(playerId);

    // Active game: mark the seat disconnected so AI can take it
    // (RoomManager already flagged leftVoluntarily for started rooms).
    if (room.hasStarted) {
      const gameState = this.deps.gameStates.get(room.id);
      if (gameState) {
        gameState.setPlayerConnected(playerId, false);
        this.deps.checkAndRunAITurn(room.id);
      }
    }

    broadcaster.broadcastRoomUpdate(room.id);
    broadcaster.broadcastPublicRooms();
    callback?.({ success: true, roomId: room.id });
  }

  handleStartGame(
    socket: Socket,
    payload: { totalRounds?: number } = {},
  ): void {
    const playerId = this.deps.sockets.socketToPlayer.get(socket.id);
    if (!playerId) return;

    const roomId = this.deps.roomManager.getRoomIdForPlayer(playerId);
    if (!roomId) return;

    const room = this.deps.roomManager.getRoom(roomId);
    if (!room) return;

    if (!room.isHost(playerId)) {
      this.deps.broadcaster.emitToSocket(
        socket,
        SocketEvent.ERROR,
        createError(ErrorCode.NOT_HOST),
      );
      return;
    }

    if (room.hasStarted) {
      this.deps.broadcaster.emitToSocket(
        socket,
        SocketEvent.ERROR,
        createError(ErrorCode.GAME_ALREADY_STARTED),
      );
      return;
    }
    const requested = payload.totalRounds ?? room.players.length;
    const floor = room.players.length;
    const totalRounds = Math.min(
      Math.max(requested, floor),
      GAME_CONFIG.MAX_ROUNDS,
    );

    this.startGame(roomId, totalRounds);
  }

  startGame(roomId: string, totalRounds: number): void {
    const { broadcaster } = this.deps;
    const room = this.deps.roomManager.getRoom(roomId);
    if (!room || room.hasStarted) return;

    if (room.players.length < 2) {
      broadcaster.emitToRoom(
        roomId,
        SocketEvent.ERROR,
        createError(ErrorCode.TOO_FEW_PLAYERS),
      );
      return;
    }

    room.startGame();
    broadcaster.broadcastRoomUpdate(roomId);
    broadcaster.broadcastPublicRooms();

    const playerIds = room.players.map((p) => p.id);
    const playerNames = new Map(room.players.map((p) => [p.id, p.name]));
    const playerAvatarUrls = new Map(
      room.players.filter((p) => p.avatarUrl).map((p) => [p.id, p.avatarUrl!]),
    );
    const gameState = new ServerGameStateClass(
      playerIds,
      playerNames,
      totalRounds,
      playerAvatarUrls,
    );
    this.deps.gameStates.set(roomId, gameState);

    const aiManager = new ServerAIManagerClass(
      undefined,
      this.deps.aiWorkerPool,
      roomId,
    );
    this.deps.aiManagers.set(roomId, aiManager);

    const botIndices = room.players
      .map((p, idx) => (p.isBot ? idx : -1))
      .filter((idx) => idx !== -1);

    // Each bot keeps the tier the host chose for it in the lobby; without this
    // every bot played at the manager default no matter what was selected.
    const difficulties = new Map<number, AIDifficulty>();
    room.players.forEach((player, index) => {
      if (!player.isBot) return;
      const tier = BOT_DIFFICULTIES.find((d) => d === player.botDifficulty);
      if (tier) difficulties.set(index, tier as AIDifficulty);
    });

    aiManager.initialize(botIndices, difficulties);

    broadcaster.emitToRoom(roomId, SocketEvent.GAME_STARTED);
    broadcaster.emitToRoom(roomId, SocketEvent.ROUND_STARTED, {
      round: 1,
      totalRounds,
    });

    this.deps.broadcastGameState(roomId);

    logger.info({ roomId, totalRounds }, "Game started in room");

    this.deps.checkAndRunAITurn(roomId);
  }

  runAITurn(roomId: string): void {
    logger.debug({ roomId }, "[BOT] runBotTurn for room");
    const gameState = this.deps.gameStates.get(roomId);
    if (!gameState) {
      logger.warn({ roomId }, "[BOT] No gameState — room likely deleted");
      this.deps.processingTurn.set(roomId, false);
      return;
    }
    if (this.deps.processingTurn.get(roomId)) {
      logger.debug({ roomId }, "[BOT] Turn already processing, skipping");
      return;
    }

    const playerOrder = gameState.playerOrderIds;
    const currentPlayerIndex = gameState.currentPlayerIndexValue;
    const currentPlayerId = playerOrder[currentPlayerIndex];
    logger.debug(
      { roomId, currentPlayerIndex, currentPlayerId },
      "[BOT] Current player",
    );

    const room = this.deps.roomManager.getRoom(roomId);
    if (!room) {
      logger.error({ roomId }, "Soba nije pronađena");
      return;
    }

    const aiManager = this.deps.aiManagers.get(roomId);
    if (!aiManager) {
      logger.error({ roomId }, "[BOT] No AI manager");
      return;
    }

    logger.debug(
      { roomId, aiPlayersSize: aiManager.aiPlayerCount },
      "[BOT] AI manager exists",
    );

    const adapter = new RemiGameStateAdapter(gameState, playerOrder);
    this.deps.processingTurn.set(roomId, true);

    aiManager
      .runTurn(
        adapter,
        currentPlayerIndex,
        () => {
          logger.debug({ roomId }, "[BOT] broadcast callback called");
          this.deps.broadcastGameState(roomId);
        },
        (extraPlayerIndexes) =>
          this.deps.broadcastGameDelta(
            roomId,
            currentPlayerId,
            (extraPlayerIndexes ?? [])
              .map((index) => playerOrder[index])
              .filter((id): id is string => !!id),
          ),
      )
      .then((result) => {
        logger.debug(
          { roomId, currentPlayerIndex: gameState.currentPlayerIndexValue },
          "[BOT] AI turn completed",
        );
        this.deps.processingTurn.set(roomId, false);
        if (result?.roundOver && result?.winner) {
          const flags = gameState.getRoundEndFlags();
          this.deps.handleRoundEnd(
            roomId,
            result.winner,
            flags.usedFinishingCard,
            flags.openedAndFinished,
          );
          return;
        }

        // Check next player
        const nextIndex = gameState.currentPlayerIndexValue;
        const nextId = playerOrder[nextIndex];
        const nextPlayer = room?.players.find((p) => p.id === nextId);
        if (nextPlayer && room.shouldAIControlPlayer(nextPlayer.id)) {
          if (room.getHumanConnectedPlayerCount() === 0) {
            logger.info(
              { roomId },
              "[BOT] No humans connected — stopping AI loop",
            );
          } else {
            logger.debug(
              { roomId },
              "[AI] Next player needs AI takeover, continuing turn chain",
            );
            this.deps.checkAndRunAITurn(roomId);
          }
        }
      })
      .catch((err) => {
        logger.error({ roomId, err }, "[BOT] AI turn failed");
        this.deps.processingTurn.set(roomId, false);
      });
  }
}
