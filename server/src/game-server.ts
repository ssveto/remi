// server/src/game-server.ts
import { Server, Socket } from "socket.io";
import { RoomManager } from "./room-manager";
import { ServerGameState } from "./models/ServerGameState";
import { Player, Room } from "./models/Room";
import logger, {
  withCorrelation,
  getCorrelationId,
  correlationStorage,
} from "./utils/logger";
import {
  SocketEvent,
  JoinRoomRequest,
  DrawCardRequest,
  DiscardCardRequest,
  LayMeldsRequest,
  AddToMeldRequest,
  ReorderHandRequest,
  ChatMessageRequest,
  SkipMeldRequest,
  ErrorCode,
  createError,
  GAME_CONFIG,
  MyHandUpdatePayload,
  VOICE_CLIP_BYTES_PER_SECOND,
} from "../../shared";

import { AIWorkerPool } from "./game/ai-worker-pool";
import {
  SocketRateLimiter,
  ClientErrorThrottle,
} from "./game/socket-rate-limiter";
import { SessionStore } from "./game/session-store";

import { ServerAIManager } from "./game/ServerAIManager";
import { Remi } from "../../shared/AI/remi"; // your shared Remi class

import type {
  CreateRoomRequest,
  LeaveRoomRequest,
  LeaveRoomResponse,
  PredictWinRequest,
  RejoinRoomRequest,
  RoundEndedData,
  RoundStartedData,
  ServerToClientEvents,
  StartNewRoundRequest,
} from "../../shared/types/socket-events";
import { RemiGameStateAdapter } from "./game/RemiGameStateAdapter";
import {
  sanitizeChatMessage,
  sanitizeForLog,
  sanitizePlayerName,
} from "./utils/sanitize";
import { recordMatch } from "./db/match.repository";
import { PersistMatchParticipantInput } from "@shared/types/player.types";
import { ENV } from "./config/env";

/**
 * Main game server class
 * Handles all Socket.io events and coordinates game logic
 */
export class GameServer {
  private static readonly ROUND_END_DELAY_MS = 500;
  private static readonly ROUND_START_DELAY_MS = 3000;
  private readonly rateLimiter = new SocketRateLimiter();
  private readonly clientErrorThrottle = new ClientErrorThrottle();

  // Diagnose rounds that advance only via forced turn timeouts (a player who
  // is idle or stuck keeps the round limping). Tracked per room, reset per round.
  private static readonly STUCK_TURN_TIMEOUT_THRESHOLD = 3;
  // Lobby room-list refreshes are bursty (create + join + addBot can fire in
  // the same tick). Coalesce them into a single emit per window.
  private static readonly PUBLIC_ROOMS_DEBOUNCE_MS = 100;
  private publicRoomsTimer?: NodeJS.Timeout;
  private readonly turnProgress: Map<
    string,
    {
      round: number;
      consecutiveTimeouts: number;
      lastPlayerId: string;
      version: number;
    }
  > = new Map();
  private roomManager: RoomManager;
  private gameStates: Map<string, ServerGameState> = new Map();
  private socketToPlayer: Map<string, string> = new Map();
  private playerToSocket: Map<string, string> = new Map();
  // Fast path for broadcast fan-out: the Socket instance per player. Kept in
  // sync with playerToSocket; falls back to the io lookup if ever missing.
  private playerSockets: Map<string, Socket> = new Map();
  private readonly sessionStore = new SessionStore();
  private aiManagers: Map<string, ServerAIManager> = new Map();
  private activeGames: Map<string, Remi> = new Map();
  private processingTurn: Map<string, boolean> = new Map();
  // Track timers for cleanup
  private activeTimers: Map<string, NodeJS.Timeout> = new Map();
  aiWorkerPool?: AIWorkerPool;

  constructor(
    private io: Server,
    private skipAiPool = false,
  ) {
    this.sessionStore.startCleanup();

    this.roomManager = new RoomManager((playerId, roomId) => {
      this.sessionStore.delete(playerId);
      const room = this.roomManager.getRoom(roomId);
      const player = room?.getPlayer(playerId);
      this.emitToRoom(roomId, SocketEvent.PLAYER_LEFT, {
        playerId,
        playerName: player?.name || "A player",
        disconnected: false,
      });
    });

    this.roomManager.setOnRoomDeleted((roomId, room) => {
      this.gameStates.delete(roomId);
      this.aiManagers.delete(roomId);
      this.turnProgress.delete(roomId);

      // Also clear any timers for this room
      for (const key of Array.from(this.activeTimers.keys())) {
        if (key.includes(`:${roomId}`) || key.includes(roomId)) {
          this.clearTimer(key);
        }
      }
      this.processingTurn.delete(roomId);
      this.activeGames.delete(roomId);
      this.sessionStore.deleteByRoom(roomId);

      if (room) {
        for (const player of room.players) {
          const socketId = this.playerToSocket.get(player.id);
          if (socketId) {
            this.clearSocketMapping(socketId, player.id);
          }
          this.sessionStore.delete(player.id);
        }
      }
      logger.info(
        {
          roomId,
          socketMapSize: this.socketToPlayer.size,
          playerMapSize: this.playerToSocket.size,
        },
        "[GameServer] Cleaned up game state for deleted room",
      );
      this.broadcastPublicRooms();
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
    this.io.on("connection", (socket: Socket) => {
      // 🔌 Monkeypatch socket.emit to automatically log private outgoing events
      function isSensitiveEvent(event: string): boolean {
        return (
          event === SocketEvent.MY_HAND_UPDATE ||
          event === SocketEvent.ROOM_CREATED ||
          event === SocketEvent.ROOM_JOINED ||
          event === SocketEvent.GAME_STATE_UPDATE
        );
      }

      function redactSensitiveData(event: string, data: unknown): unknown {
        if (!data || typeof data !== "object") return data;
        const obj = data as Record<string, unknown>;
        if (event === SocketEvent.MY_HAND_UPDATE)
          return { ...obj, myHand: "[redacted]" };
        if (
          event === SocketEvent.ROOM_CREATED ||
          event === SocketEvent.ROOM_JOINED
        ) {
          const copy = { ...obj };
          if (copy.sessionToken) copy.sessionToken = "[redacted]";
          return copy;
        }
        if (event === SocketEvent.GAME_STATE_UPDATE) {
          const copy = { ...obj };
          if (copy.myHand) copy.myHand = "[redacted]";
          return copy;
        }
        return data;
      }

      const self = this;
      const originalEmit = socket.emit;
      socket.emit = function (event: string, ...args: unknown[]): boolean {
        if (event === SocketEvent.ERROR) {
          self.clientErrorThrottle.log(socket, args[0]);
        }
        if (!isSensitiveEvent(event)) {
          logger.debug(
            { event, targetSocketId: socket.id, data: args[0] },
            `📤 OUTGOING PRIVATE ${event}`,
          );
        } else {
          logger.debug(
            {
              event,
              targetSocketId: socket.id,
              data: redactSensitiveData(event, args[0]),
            },
            `📤 OUTGOING PRIVATE ${event}`,
          );
        }
        return originalEmit.apply(socket, [event, ...args]);
      };

      logger.info({ socketId: socket.id }, "Client connected");
      // 💡 THE INTERCEPTOR: Wraps any socket event handler
      const wrapHandler = <T>(
        event: string,
        handler: (socket: Socket, data: T) => void | Promise<void>,
      ) => {
        return async (data: T) => {
          // 1. Enter the AsyncLocalStorage context boundary
          return withCorrelation(socket.id, async () => {
            // 2. Structured log showing exactly what payload arrived
            logger.debug(
              { event, socketId: socket.id, data },
              `INCOMING ${event}`,
            );

            if (!(await this.rateLimiter.consume(event, socket))) {
              this.emitToSocket(
                socket,
                SocketEvent.ERROR,
                createError(ErrorCode.RATE_LIMIT_EXCEEDED),
              );
              return;
            }

            try {
              await handler(socket, data);
            } catch (error) {
              logger.error(
                { error, event, socketId: socket.id },
                `❌ CRASH in handler for ${event}`,
              );
              this.emitToSocket(
                socket,
                SocketEvent.ERROR,
                createError(ErrorCode.INTERNAL_SERVER_ERROR),
              );
            }
          });
        };
      };

      const wrapHandlerCallback = <T>(
        event: string,
        handler: (
          socket: Socket,
          data: T,
          callback?: (...args: unknown[]) => void,
        ) => void | Promise<void>,
      ) => {
        return async (data: T, callback?: (...args: unknown[]) => void) => {
          return withCorrelation(socket.id, async () => {
            logger.debug(
              { event, socketId: socket.id, data },
              `INCOMING ${event}`,
            );
            if (!(await this.rateLimiter.consume(event, socket))) {
              this.emitToSocket(
                socket,
                SocketEvent.ERROR,
                createError(ErrorCode.RATE_LIMIT_EXCEEDED),
              );
              callback?.({ success: false, error: "Rate limited" });
              return;
            }
            try {
              await handler(socket, data, callback);
            } catch (error) {
              logger.error(
                { error, event, socketId: socket.id },
                `❌ CRASH in handler for ${event}`,
              );
              this.emitToSocket(
                socket,
                SocketEvent.ERROR,
                createError(ErrorCode.INTERNAL_SERVER_ERROR),
              );
              callback?.({ success: false, error: "Internal server error" });
            }
          });
        };
      };

      const wrapHandlerWithBinary = <T>(
        event: string,
        handler: (
          socket: Socket,
          data: T,
          buffer: ArrayBuffer,
        ) => void | Promise<void>,
      ) => {
        return async (data: T, buffer: ArrayBuffer) => {
          return withCorrelation(socket.id, async () => {
            logger.debug(
              { event, socketId: socket.id, data },
              `INCOMING ${event}`,
            );
            if (!(await this.rateLimiter.consume(event, socket))) {
              this.emitToSocket(
                socket,
                SocketEvent.ERROR,
                createError(ErrorCode.RATE_LIMIT_EXCEEDED),
              );
              return;
            }
            try {
              await handler(socket, data, buffer);
            } catch (error) {
              logger.error(
                { error, event, socketId: socket.id },
                `❌ CRASH in handler for ${event}`,
              );
              this.emitToSocket(
                socket,
                SocketEvent.ERROR,
                createError(ErrorCode.INTERNAL_SERVER_ERROR),
              );
            }
          });
        };
      };

      socket.on("error", (err) => {
        logger.warn({ err, socketId: socket.id }, "socket error");
      });

      // Connection events
      socket.on("disconnect", (reason: string) => {
        return wrapHandler("disconnect", () =>
          this.handleDisconnect(socket, reason),
        )(undefined);
      });

      // Room management
      socket.on(
        SocketEvent.CREATE_ROOM,
        wrapHandler(SocketEvent.CREATE_ROOM, this.handleCreateRoom.bind(this)),
      );
      socket.on(
        SocketEvent.JOIN_ROOM,
        wrapHandler(SocketEvent.JOIN_ROOM, this.handleJoinRoom.bind(this)),
      );
      socket.on(
        SocketEvent.LEAVE_ROOM,
        wrapHandlerCallback(
          SocketEvent.LEAVE_ROOM,
          (socket, data: LeaveRoomRequest, callback) =>
            this.handleLeaveRoom(socket, data, callback),
        ),
      );
      socket.on(
        SocketEvent.START_GAME,
        wrapHandler(SocketEvent.START_GAME, this.handleStartGame.bind(this)),
      );
      socket.on(
        SocketEvent.START_NEW_ROUND,
        wrapHandler(
          SocketEvent.START_NEW_ROUND,
          this.handleStartNewRound.bind(this),
        ),
      );
      socket.on(
        SocketEvent.GET_ROOMS,
        wrapHandler(SocketEvent.GET_ROOMS, () => {
          const publicRooms = this.roomManager.getPublicRooms();
          this.emitToSocket(socket, SocketEvent.ROOM_LIST, publicRooms);
        }),
      );

      socket.on(
        SocketEvent.JOIN_LOBBY,
        wrapHandler(SocketEvent.JOIN_LOBBY, (_socket, _data) => {
          _socket.join("lobby");
        }),
      );
      socket.on(
        SocketEvent.LEAVE_LOBBY,
        wrapHandler(SocketEvent.LEAVE_LOBBY, (_socket, _data) => {
          _socket.leave("lobby");
        }),
      );

      // Inline Rejoin Room wrapped seamlessly
      socket.on(
        SocketEvent.REJOIN_ROOM,
        wrapHandler(
          SocketEvent.REJOIN_ROOM,
          (socket, data: RejoinRoomRequest) => {
            const { roomId, playerId, playerName, sessionToken } = data;
            logger.info(
              {
                roomId,
                playerId,
                playerName: sanitizeForLog(data.playerName),
                socketId: socket.id,
              },
              "REJOIN_ROOM requested",
            );

            const room = this.roomManager.getRoom(roomId);
            if (!room) {
              this.emitToSocket(
                socket,
                SocketEvent.ERROR,
                createError(ErrorCode.ROOM_NOT_FOUND),
              );
              return;
            }

            const playerInRoom = room.getPlayer(playerId);
            if (!playerInRoom) {
              this.emitToSocket(
                socket,
                SocketEvent.ERROR,
                createError(
                  ErrorCode.PLAYER_NOT_FOUND,
                  "Player not in this room",
                ),
              );
              return;
            }

            if (socket.data.accountId) {
              // ── Authenticated user: validate via JWT accountId match ──
              // This is the security fix — the sessionToken from the client is IGNORED.
              // The JWT is an HttpOnly cookie, not exfiltrable via XSS.
              if (playerInRoom.accountId !== socket.data.accountId) {
                logger.warn(
                  {
                    roomId,
                    playerId,
                    expected: playerInRoom.accountId,
                    got: socket.data.accountId,
                  },
                  "REJOIN_ROOM accountId mismatch — possible hijack attempt",
                );
                this.emitToSocket(
                  socket,
                  SocketEvent.ERROR,
                  createError(
                    ErrorCode.UNAUTHORIZED,
                    "Session validation failed",
                  ),
                );
                return;
              }
            } else {
              // ── Guest: validate via sessionToken ──
              if (!sessionToken) {
                this.emitToSocket(
                  socket,
                  SocketEvent.ERROR,
                  createError(ErrorCode.UNAUTHORIZED, "Session token required"),
                );
                return;
              }
              const sessionValid = this.sessionStore.isValid(
                playerId,
                sessionToken,
                roomId,
              );

              if (!sessionValid) {
                this.emitToSocket(
                  socket,
                  SocketEvent.ERROR,
                  createError(
                    ErrorCode.UNAUTHORIZED,
                    "Invalid or expired guest session",
                  ),
                );
                return;
              }
            }

            const sanitizedName = sanitizePlayerName(playerName);
            if (!sanitizedName) {
              this.emitToSocket(
                socket,
                SocketEvent.ERROR,
                createError(
                  ErrorCode.INVALID_PLAYER_NAME,
                  "Player name is required",
                ),
              );
              return;
            }

            if (this.hasDuplicateName(room, sanitizedName, playerId)) {
              this.emitToSocket(
                socket,
                SocketEvent.ERROR,
                createError(
                  ErrorCode.DUPLICATE_PLAYER_NAME,
                  "Player name already taken",
                ),
              );
              return;
            }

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

            const result = this.roomManager.rejoinRoom(roomId, player);
            if (!result.success) {
              this.emitToSocket(
                socket,
                SocketEvent.ERROR,
                createError(ErrorCode.RECONNECT_FAILED, result.error),
              );
              return;
            }
            this.clearTimer(`ai_takeover_${roomId}_${playerId}`);

            this.setSocketMapping(socket.id, playerId);
            socket.data.playerId = playerId;
            socket.join(roomId);
            const newSessionToken = this.sessionStore.issue(
              playerId,
              roomId,
            ).sessionToken;
            this.emitToSocket(socket, SocketEvent.ROOM_JOINED, {
              success: true,
              roomId,
              playerId,
              sessionToken: newSessionToken,
            });
            this.emitToRoomExceptSender(
              socket,
              roomId,
              SocketEvent.PLAYER_RECONNECTED,
              {
                playerId,
                playerName: player.name,
              },
            );
            if (!room || !room.getPlayer(playerId)) {
              this.emitToSocket(
                socket,
                SocketEvent.ERROR,
                createError(ErrorCode.RECONNECT_FAILED, "Rejoin failed"),
              );
              return;
            }
            if (room) {
              this.broadcastRoomUpdate(roomId);
              this.broadcastPublicRooms();
            }
            const gameState = this.gameStates.get(roomId);
            if (gameState) {
              gameState.setPlayerConnected(playerId, true);
              this.broadcastGameState(roomId);
              // Kick the AI if the current player is a bot or a disconnected human.
              // Without this, a rejoin into a stuck game stays stuck.
              this.checkAndRunAITurn(roomId);
            }
          },
        ),
      );

      // Inside your connection listener loop

      socket.on(
        SocketEvent.ADD_BOT,
        wrapHandlerCallback(
          SocketEvent.ADD_BOT,
          async (socket, data, callback) => {
            const playerId = socket.data.playerId;
            if (!playerId) {
              callback?.({ success: false, error: "Player not authenticated" });
              return;
            }

            // 2. Derive the room from the player's current room (authoritative)
            const roomId = this.roomManager.getRoomIdForPlayer(playerId);
            if (!roomId) {
              callback?.({ success: false, error: "Player is not in a room" });
              return;
            }

            const room = this.roomManager.getRoom(roomId);
            if (!room?.isHost(playerId)) {
              callback?.({ success: false, error: "Only host can add bots" });
              return;
            }

            // Defensive optional chaining for data payload
            const botName = data?.botName
              ? sanitizePlayerName(data.botName)
              : undefined;
            if (botName) {
              if (this.hasDuplicateName(room, botName, "__bot__")) {
                // exclude nobody
                if (typeof callback === "function")
                  callback({
                    success: false,
                    error: "Player name already taken",
                  });
                return;
              }
            }
            const VALID_DIFFICULTIES = ["EASY", "MEDIUM", "HARD", "EXPERT"];
            const rawDifficulty = data?.botDifficulty || "EXPERT";
            const botDifficulty = VALID_DIFFICULTIES.includes(rawDifficulty)
              ? rawDifficulty
              : "EXPERT";
            const result = this.roomManager.addBot(
              roomId,
              playerId,
              botName,
              botDifficulty,
            );

            if (result.success && result.bot) {
              this.broadcastRoomUpdate(roomId);
              this.broadcastPublicRooms();
              if (typeof callback === "function")
                callback({ success: true, bot: result.bot });
            } else {
              if (typeof callback === "function")
                callback({ success: false, error: result.error });
            }
          },
        ),
      );

      socket.on(
        SocketEvent.REMOVE_BOT,
        wrapHandlerCallback(
          SocketEvent.REMOVE_BOT,
          async (socket, data, callback) => {
            const playerId = socket.data.playerId;
            if (!playerId) {
              callback?.({ success: false, error: "Not authenticated" });
              return;
            }
            const roomId = this.roomManager.getRoomIdForPlayer(playerId);
            if (!roomId) {
              callback?.({ success: false, error: "Not in a room" });
              return;
            }
            // Defensive check for botId property
            const botId = data?.botId;
            if (!botId) {
              if (typeof callback === "function")
                callback({ success: false, error: "Missing bot ID" });
              return;
            }

            const result = this.roomManager.removeBot(roomId, playerId, botId);

            if (result.success) {
              this.broadcastRoomUpdate(roomId);
              this.broadcastPublicRooms();
              if (typeof callback === "function") callback({ success: true });
            } else {
              if (typeof callback === "function")
                callback({ success: false, error: result.error });
            }
          },
        ),
      );

      socket.on(
        SocketEvent.GET_GAME_STATE,
        wrapHandler(
          SocketEvent.GET_GAME_STATE,
          (socket, data: { roomId: string }) => {
            const playerId = this.socketToPlayer.get(socket.id);
            if (!playerId) {
              this.emitToSocket(
                socket,
                SocketEvent.ERROR,
                createError(ErrorCode.PLAYER_NOT_FOUND),
              );
              return;
            }
            const actualRoomId = this.roomManager.getRoomIdForPlayer(playerId);
            if (!actualRoomId || actualRoomId !== data.roomId) {
              this.emitToSocket(
                socket,
                SocketEvent.ERROR,
                createError(
                  ErrorCode.UNAUTHORIZED,
                  "Not a member of this room",
                ),
              );
              return;
            }
            const gameState = this.gameStates.get(data.roomId);
            if (!gameState) {
              this.emitToSocket(
                socket,
                SocketEvent.ERROR,
                createError(ErrorCode.GAME_NOT_STARTED),
              );
              return;
            }
            this.emitToSocket(
              socket,
              SocketEvent.GAME_STATE_UPDATE,
              gameState.getPublicState(),
            );
            this.emitToSocket(socket, SocketEvent.MY_HAND_UPDATE, {
              ...gameState.getPrivateState(playerId),
              version: gameState.getPublicState().version ?? 0,
            });
          },
        ),
      );

      socket.on(
        SocketEvent.PREDICT_WIN,
        wrapHandler(
          SocketEvent.PREDICT_WIN,
          (socket, data: PredictWinRequest) => {
            const { playerId, gameState } = this.getGameContext(
              socket,
              data.roomId,
            );
            if (!playerId || !gameState) return;
            const result = gameState.registerPrediction(playerId);
            if (!result.success) {
              this.emitToSocket(
                socket,
                SocketEvent.ERROR,
                result.error ?? createError(ErrorCode.UNKNOWN_ERROR),
              );
            }
            // No broadcast needed — prediction is private until reveal
          },
        ),
      );

      // Game actions
      socket.on(
        SocketEvent.DRAW_CARD,
        wrapHandler(SocketEvent.DRAW_CARD, this.handleDrawCard.bind(this)),
      );
      socket.on(
        SocketEvent.DRAW_FROM_DISCARD,
        wrapHandler(
          SocketEvent.DRAW_FROM_DISCARD,
          this.handleDrawFromDiscard.bind(this),
        ),
      );
      socket.on(
        SocketEvent.TAKE_FINISHING_CARD,
        wrapHandler(
          SocketEvent.TAKE_FINISHING_CARD,
          this.handleTakeFinishingCard.bind(this),
        ),
      );
      socket.on(
        SocketEvent.DISCARD_CARD,
        wrapHandler(
          SocketEvent.DISCARD_CARD,
          this.handleDiscardCard.bind(this),
        ),
      );
      socket.on(
        SocketEvent.LAY_MELDS,
        wrapHandler(SocketEvent.LAY_MELDS, this.handleLayMelds.bind(this)),
      );
      socket.on(
        SocketEvent.SKIP_MELD,
        wrapHandler(SocketEvent.SKIP_MELD, this.handleSkipMeld.bind(this)),
      );
      socket.on(
        SocketEvent.ADD_TO_MELD,
        wrapHandler(SocketEvent.ADD_TO_MELD, this.handleAddToMeld.bind(this)),
      );
      socket.on(
        SocketEvent.REORDER_HAND,
        wrapHandler(
          SocketEvent.REORDER_HAND,
          this.handleReorderHand.bind(this),
        ),
      );
      socket.on(
        SocketEvent.UNDO_SPECIAL_DRAW,
        wrapHandler(
          SocketEvent.UNDO_SPECIAL_DRAW,
          this.handleUndoSpecialDraw.bind(this),
        ),
      );
      socket.on(
        SocketEvent.CHAT_MESSAGE,
        wrapHandler(
          SocketEvent.CHAT_MESSAGE,
          this.handleChatMessage.bind(this),
        ),
      );

      // ── Voice clip relay ──────────────────────────────────────────
      socket.on(
        SocketEvent.VOICE_CLIP,
        wrapHandlerWithBinary(
          SocketEvent.VOICE_CLIP,
          async (
            sock,
            data: { roomId: string; clipId: string; durationMs: number },
            buffer: ArrayBuffer,
          ) => {
            const playerId = sock.data.playerId as string | undefined;
            if (!playerId || !data.roomId || !data.clipId) {
              logger.warn(
                {
                  event: "voiceClip",
                  hasPlayerId: !!playerId,
                  roomId: data.roomId,
                },
                "VOICE_CLIP dropped: missing fields",
              );
              return;
            }

            if (
              !buffer ||
              !(buffer instanceof ArrayBuffer || Buffer.isBuffer(buffer)) ||
              buffer.byteLength === 0
            ) {
              logger.warn(
                { playerId },
                "VOICE_CLIP dropped: empty or invalid buffer",
              );
              return;
            }

            // Validate sender is a member of this room
            const actualRoomId = this.roomManager.getRoomIdForPlayer(playerId);
            if (!actualRoomId || actualRoomId !== data.roomId) {
              logger.warn(
                { playerId, roomId: data.roomId },
                "VOICE_CLIP dropped: sender not in room",
              );
              return;
            }

            // Defence-in-depth: enforce byte cap (authoritative — replaces durationMs check)
            const MAX_VOICE_CLIP_BYTES = Math.ceil(
              ENV.VOICE_CLIP_MAX_SECONDS * VOICE_CLIP_BYTES_PER_SECOND,
            );
            if (buffer.byteLength > MAX_VOICE_CLIP_BYTES) {
              logger.warn(
                {
                  playerId,
                  bytes: buffer.byteLength,
                  maxBytes: MAX_VOICE_CLIP_BYTES,
                },
                "VOICE_CLIP dropped: buffer exceeds byte limit",
              );
              return;
            }

            // Loose sanity check on durationMs — reject obvious garbage
            if (
              typeof data.durationMs !== "number" ||
              !isFinite(data.durationMs) ||
              data.durationMs < 0 ||
              data.durationMs > 60000
            ) {
              logger.warn(
                { playerId, durationMs: data.durationMs },
                "VOICE_CLIP dropped: invalid durationMs",
              );
              return;
            }

            // Broadcast to peers only (skip sender)
            this.emitToRoomExceptSender(
              sock,
              data.roomId,
              SocketEvent.VOICE_CLIP,
              {
                from: playerId,
                clipId: data.clipId,
                durationMs: data.durationMs,
              },
              buffer,
            );
          },
        ),
      );
    });
  }

  // ==========================================================================
  // CONNECTION HANDLERS
  // ==========================================================================

  private handleDisconnect(socket: Socket, reason: string): void {
    const playerId = this.socketToPlayer.get(socket.id);
    this.rateLimiter.clearSocket(socket.id);
    this.clientErrorThrottle.clearSocket(socket.id);
    logger.info(
      { socketId: socket.id, playerId: playerId ?? "unknown", reason },
      "🔌 Client disconnected",
    );

    if (!playerId) return;

    const roomId = this.roomManager.getRoomIdForPlayer(playerId) || "Undenifed";
    const gameState = roomId ? this.gameStates.get(roomId) : null;
    const room = roomId ? this.roomManager.getRoom(roomId) : null;

    const player = room?.getPlayer(playerId);
    const expectedSocketId = this.playerToSocket.get(playerId);
    if (
      expectedSocketId &&
      expectedSocketId !== socket.id &&
      player?.isConnected
    ) {
      logger.info(
        { playerId, roomId },
        "Disconnect event for already-reconnected player — skipping cleanup",
      );
      this.socketToPlayer.delete(socket.id);
      return;
    }

    // Read current turn state BEFORE disconnectPlayer mutates anything
    const currentPlayerId =
      gameState?.playerOrderIds[gameState.currentPlayerIndexValue];
    const isMidTurn =
      playerId === currentPlayerId &&
      gameState != null &&
      !gameState.isRoundOver();

    // Mark player as disconnected (grace period starts)
    this.roomManager.disconnectPlayer(playerId);
    // If room was deleted by disconnectPlayer, skip remaining cleanup
    if (!this.roomManager.getRoom(roomId)) {
      this.clearSocketMapping(socket.id, playerId);
      this.broadcastPublicRooms();
      return;
    }
    gameState?.setPlayerConnected(playerId, false);

    if (room) {
      const player = room.getPlayer(playerId);
      this.emitToRoom(roomId, SocketEvent.PLAYER_LEFT, {
        playerId,
        playerName: player?.name || "A player",
        disconnected: true,
      });
      this.broadcastRoomUpdate(roomId);
      this.broadcastPublicRooms();
    }

    this.scheduleTimer(
      `ai_takeover_${roomId}_${playerId}`,
      () => this.checkAndRunAITurn(roomId),
      30_000,
    );
    // Remove socket mapping but keep playerId for potential reconnection
    this.clearSocketMapping(socket.id, playerId);
    logger.debug(
      { socketId: socket.id, playerId },
      "Socket-to-player mapping removed; player slot preserved for reconnection",
    );
  }
  // ==========================================================================
  // ROOM MANAGEMENT HANDLERS
  // ==========================================================================

  private async handleCreateRoom(
    socket: Socket,
    data: CreateRoomRequest,
  ): Promise<void> {
    if (socket.data.lobbyActionInFlight) {
      this.sendError(
        socket,
        ErrorCode.INVALID_INPUT,
        "A room action is already in progress",
      );
      return;
    }

    const sanitizedName = sanitizePlayerName(data.playerName);

    if (!sanitizedName) {
      // Reject invalid name with clear error message
      this.sendError(
        socket,
        ErrorCode.INVALID_PLAYER_NAME,
        "Player name is required (max 30 characters)",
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

      const room = await this.roomManager.createRoom(
        player,
        data.maxPlayers,
        data.isPrivate,
        data.password,
      );

      socket.data.playerId = playerId;
      const sessionToken = this.sessionStore.issue(
        playerId,
        room.id,
      ).sessionToken;

      // Join socket to room
      socket.join(room.id);
      this.setSocketMapping(socket.id, playerId);

      // Send confirmation to creator
      this.emitToSocket(socket, SocketEvent.ROOM_CREATED, {
        success: true,
        roomId: room.id,
        playerId,
        sessionToken,
      });

      // Send room state
      this.emitToSocket(socket, SocketEvent.ROOM_UPDATED, room.toJSON());
      this.broadcastPublicRooms();

      logger.info(
        { roomId: room.id, playerName: sanitizeForLog(data.playerName) },
        "Room created",
      );
    } catch (error) {
      logger.error({ error }, "Error creating room");
      this.emitToSocket(
        socket,
        SocketEvent.ERROR,
        createError(ErrorCode.INTERNAL_SERVER_ERROR),
      );
    } finally {
      socket.data.lobbyActionInFlight = false;
    }
  }

  private async handleJoinRoom(
    socket: Socket,
    data: JoinRoomRequest,
  ): Promise<void> {
    if (socket.data.lobbyActionInFlight) {
      this.sendError(
        socket,
        ErrorCode.INVALID_INPUT,
        "A room action is already in progress",
      );
      return;
    }

    const sanitizedName = sanitizePlayerName(data.playerName);
    if (!sanitizedName) {
      this.sendError(
        socket,
        ErrorCode.INVALID_PLAYER_NAME,
        "Player name is required (max 30 characters)",
      );
      return;
    }

    if (!this.isValidRoomId(data.roomId)) {
      this.sendError(socket, ErrorCode.ROOM_NOT_FOUND, "Invalid room ID");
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

      const room = this.roomManager.getRoom(data.roomId);
      if (this.hasDuplicateName(room, sanitizedName, playerId)) {
        this.sendError(
          socket,
          ErrorCode.DUPLICATE_PLAYER_NAME,
          "Player name already taken",
        );
        return;
      }

      const result = await this.roomManager.joinRoom(
        data.roomId,
        player,
        data.password,
      );

      if (!result.success) {
        this.emitToSocket(
          socket,
          SocketEvent.ERROR,
          createError(ErrorCode.ROOM_NOT_FOUND, result.error),
        );
        return;
      }

      socket.data.playerId = playerId;
      const sessionToken = this.sessionStore.issue(
        playerId,
        data.roomId,
      ).sessionToken;

      // Join socket to room
      socket.join(data.roomId);
      this.setSocketMapping(socket.id, playerId);

      // Notify player they joined
      this.emitToSocket(socket, SocketEvent.ROOM_JOINED, {
        success: true,
        roomId: data.roomId,
        playerId,
        sessionToken,
      });

      // Notify all players in room
      this.emitToRoom(data.roomId, SocketEvent.PLAYER_JOINED, {
        playerId,
        playerName: sanitizedName,
      });

      // Send updated room state to all

      this.emitToRoom(
        data.roomId,
        SocketEvent.ROOM_UPDATED,
        result.room!.toJSON(),
      );
      this.broadcastPublicRooms();

      logger.info(
        { playerName: sanitizeForLog(data.playerName), roomId: data.roomId },
        "Player joined room",
      );
    } catch (error) {
      logger.error({ error }, "Error joining room");
      this.emitToSocket(
        socket,
        SocketEvent.ERROR,
        createError(ErrorCode.INTERNAL_SERVER_ERROR),
      );
    } finally {
      socket.data.lobbyActionInFlight = false;
    }
  }

  private handleLeaveRoom(
    socket: Socket,
    data: LeaveRoomRequest,
    callback?: (res: LeaveRoomResponse) => void,
  ): void {
    let playerId = this.socketToPlayer.get(socket.id);

    if (!playerId) {
      const dataPlayerId = socket.data?.playerId;
      if (dataPlayerId) {
        playerId = dataPlayerId;
        this.setSocketMapping(socket.id, dataPlayerId);
        logger.warn(
          { socketId: socket.id, playerId },
          "LEAVE_ROOM: socketToPlayer mapping was stale; repaired from socket.data.playerId",
        );
      }
    }

    if (!playerId) {
      this.emitToSocket(
        socket,
        SocketEvent.ERROR,
        createError(ErrorCode.PLAYER_NOT_FOUND),
      );
      callback?.({ success: false, error: "Player not found" });
      return;
    }

    const result = this.roomManager.leaveRoom(playerId);

    // Guard against undefined room IDs safely (leaveRoom may return success:false
    // with no roomId if the player wasn't tracked).
    if (result.roomId) {
      socket.leave(result.roomId);
    }

    this.clearSocketMapping(socket.id, playerId); // both args required

    // Room may have been wiped instantly (last human left).
    const room = result.roomId
      ? this.roomManager.getRoom(result.roomId)
      : undefined;
    if (!room) {
      this.broadcastPublicRooms();
      callback?.({ success: true, roomId: result.roomId });
      return;
    }

    logger.info(
      { roomId: room.id, playerId },
      "Player permanently left the room",
    );

    // Notify remaining players and drop the leaver's session.
    this.emitToRoom(room.id, SocketEvent.PLAYER_LEFT, { playerId });
    this.sessionStore.delete(playerId);

    // Active game: mark the seat disconnected so AI can take it
    // (RoomManager already flagged leftVoluntarily for started rooms).
    if (room.hasStarted) {
      const gameState = this.gameStates.get(room.id);
      if (gameState) {
        gameState.setPlayerConnected(playerId, false);
        this.checkAndRunAITurn(room.id);
      }
    }

    this.broadcastRoomUpdate(room.id);
    this.broadcastPublicRooms();
    callback?.({ success: true, roomId: room.id });
  }

  private handleStartGame(
    socket: Socket,
    payload: { totalRounds?: number } = {},
  ): void {
    const playerId = this.socketToPlayer.get(socket.id);
    if (!playerId) return;

    const roomId = this.roomManager.getRoomIdForPlayer(playerId);
    if (!roomId) return;

    const room = this.roomManager.getRoom(roomId);
    if (!room) return;

    // Only host can start
    if (!room.isHost(playerId)) {
      this.emitToSocket(
        socket,
        SocketEvent.ERROR,
        createError(ErrorCode.NOT_HOST),
      );
      return;
    }

    if (room.hasStarted) {
      this.emitToSocket(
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

  private startGame(roomId: string, totalRounds: number): void {
    const room = this.roomManager.getRoom(roomId);
    if (!room || room.hasStarted) return;

    // Check minimum players
    if (room.players.length < 2) {
      this.emitToRoom(
        roomId,
        SocketEvent.ERROR,
        createError(ErrorCode.TOO_FEW_PLAYERS),
      );
      return;
    }

    // Mark room as started
    room.startGame();
    this.broadcastRoomUpdate(roomId);
    this.broadcastPublicRooms();

    // Create game state with total rounds
    const playerIds = room.players.map((p) => p.id);
    const playerNames = new Map(room.players.map((p) => [p.id, p.name]));
    const playerAvatarUrls = new Map(
      room.players.filter((p) => p.avatarUrl).map((p) => [p.id, p.avatarUrl!]),
    );
    const gameState = new ServerGameState(
      playerIds,
      playerNames,
      totalRounds,
      playerAvatarUrls,
    );
    this.gameStates.set(roomId, gameState);

    const aiManager = new ServerAIManager(undefined, this.aiWorkerPool);
    this.aiManagers.set(roomId, aiManager);

    const playerOrder = gameState.playerOrderIds; // array of player IDs
    const botIndices = room.players
      .map((p, idx) => (p.isBot ? idx : -1))
      .filter((idx) => idx !== -1);

    // 👇 Call initialize – we'll modify ServerAIManager to not need a Remi instance
    aiManager.initialize(botIndices); // (see Fix 2 for method signature change)

    // Notify all players
    this.emitToRoom(roomId, SocketEvent.GAME_STARTED);
    // Emit round started (round 1)
    this.emitToRoom(roomId, SocketEvent.ROUND_STARTED, {
      round: 1,
      totalRounds,
    });

    // Send initial state to each player
    this.broadcastGameState(roomId);

    logger.info({ roomId, totalRounds }, "Game started in room");

    this.checkAndRunAITurn(roomId);
  }

  // server/src/game-server.ts

  private runAITurn(roomId: string): void {
    logger.debug({ roomId }, "[BOT] runBotTurn for room");
    const gameState = this.gameStates.get(roomId);
    if (!gameState) {
      logger.warn({ roomId }, "[BOT] No gameState — room likely deleted");
      this.processingTurn.set(roomId, false);
      return;
    }
    if (this.processingTurn.get(roomId)) {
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

    const room = this.roomManager.getRoom(roomId);
    if (!room) {
      logger.error({ roomId }, "Room not found");
      return;
    }

    const aiManager = this.aiManagers.get(roomId);
    if (!aiManager) {
      logger.error({ roomId }, "[BOT] No AI manager");
      return;
    }

    logger.debug(
      { roomId, aiPlayersSize: aiManager.aiPlayerCount },
      "[BOT] AI manager exists",
    );

    const adapter = new RemiGameStateAdapter(gameState, playerOrder);
    this.processingTurn.set(roomId, true);

    aiManager
      .runTurn(
        adapter,
        currentPlayerIndex,
        () => {
          logger.debug({ roomId }, "[BOT] broadcast callback called");
          this.broadcastGameState(roomId);
        },
        () => this.broadcastGameDelta(roomId, currentPlayerId),
      )
      .then((result) => {
        logger.debug(
          { roomId, currentPlayerIndex: gameState.currentPlayerIndexValue },
          "[BOT] AI turn completed",
        );
        this.processingTurn.set(roomId, false);
        if (result?.roundOver && result?.winner) {
          const flags = gameState.getRoundEndFlags();
          this.handleRoundEnd(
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
            this.checkAndRunAITurn(roomId);
          }
        }
      })
      .catch((err) => {
        logger.error({ roomId, err }, "[BOT] AI turn failed");
        this.processingTurn.set(roomId, false);
      });
  }

  // ==========================================================================
  // TIMER MANAGEMENT (for graceful shutdown)
  // ==========================================================================

  /**
   * Schedule a timer and track it for cleanup
   */
  private scheduleTimer(id: string, callback: () => void, delayMs: number) {
    this.clearTimer(id);

    // 1. Capture the correlation ID active at the exact moment the timer was scheduled
    const parentId = getCorrelationId();

    // 2. Create a specific sub-ID so you can identify timer-driven execution chains
    const timerCorrelationId =
      parentId && parentId !== "no-correlation"
        ? `${parentId}_timer_${id}` // Links back to the original player trigger
        : `system_timer_${id}`; // Fallback for system-initiated background loops

    const timer = setTimeout(() => {
      // 3. Re-establish the context boundary when the timer executes
      correlationStorage.run({ correlationId: timerCorrelationId }, () => {
        logger.debug({ timerId: id }, "Background timer executing");

        this.activeTimers.delete(id);
        callback();
      });
    }, delayMs);

    this.activeTimers.set(id, timer);
    return timer;
  }

  /**
   * Clear a specific timer by ID
   */
  private clearTimer(id: string): void {
    const existingTimer = this.activeTimers.get(id);
    if (existingTimer) {
      logger.debug({ timerId: id }, "Background timer cleared/cancelled");
      clearTimeout(existingTimer);
      this.activeTimers.delete(id);
    }
  }

  // ==========================================================================
  // INPUT VALIDATION
  // ==========================================================================

  /**
   * Validate room ID format
   */
  private isValidRoomId(roomId: unknown): roomId is string {
    return (
      typeof roomId === "string" && roomId.length > 0 && roomId.length <= 50
    );
  }

  private hasDuplicateName(
    room: Room | undefined,
    name: string,
    excludeId: string,
  ): boolean {
    if (!room) return false;
    const target = name.toLowerCase(); // NFC already applied by sanitizer
    return room.players.some(
      (p) => p.id !== excludeId && p.name.toLowerCase() === target,
    );
  }

  // ==========================================================================
  // ERROR HANDLING UTILITY
  // ==========================================================================

  /**
   * Send error to socket with consistent format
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
    this.emitToSocket(
      socket,
      SocketEvent.ERROR,
      createError(errorCode, details),
    );
  }

  // ==========================================================================
  // GAME ACTION HANDLERS
  // ==========================================================================

  private handleDrawCard(socket: Socket, data: DrawCardRequest): void {
    const { playerId, gameState } = this.getGameContext(socket, data.roomId);
    if (!playerId || !gameState) return;

    const result = gameState.drawCard(playerId);

    if (!result.success) {
      this.emitToSocket(
        socket,
        SocketEvent.ERROR,
        result.error ?? createError(ErrorCode.UNKNOWN_ERROR),
      );
      return;
    }

    // Broadcast updated state
    this.broadcastGameState(data.roomId);
    const aiManager = this.aiManagers.get(data.roomId);
    if (aiManager) {
      const actorIndex = gameState.playerOrderIds.indexOf(playerId);
      aiManager.notifyOpponentAction(actorIndex, "draw_deck");
    }
  }

  private handleDrawFromDiscard(socket: Socket, data: DrawCardRequest): void {
    const { playerId, gameState } = this.getGameContext(socket, data.roomId);
    if (!playerId || !gameState) return;

    const result = gameState.drawFromDiscard(playerId);

    if (!result.success) {
      this.emitToSocket(
        socket,
        SocketEvent.ERROR,
        result.error ?? createError(ErrorCode.UNKNOWN_ERROR),
      );
      return;
    }

    this.broadcastGameState(data.roomId);
    const aiManager = this.aiManagers.get(data.roomId);
    if (aiManager) {
      const actorIndex = gameState.playerOrderIds.indexOf(playerId);
      aiManager.notifyOpponentAction(actorIndex, "pick_discard", result.card);
    }
  }

  private handleTakeFinishingCard(socket: Socket, data: DrawCardRequest): void {
    const { playerId, gameState } = this.getGameContext(socket, data.roomId);
    if (!playerId || !gameState) return;

    const result = gameState.takeFinishingCard(playerId);

    if (!result.success) {
      this.emitToSocket(
        socket,
        SocketEvent.ERROR,
        result.error ?? createError(ErrorCode.UNKNOWN_ERROR),
      );
      return;
    }

    this.broadcastGameState(data.roomId);
  }

  private handleDiscardCard(socket: Socket, data: DiscardCardRequest): void {
    const { playerId, gameState } = this.getGameContext(socket, data.roomId);
    if (!playerId || !gameState) return;

    const result = gameState.discardCard(playerId, data.cardId);

    if (!result.success) {
      this.emitToSocket(
        socket,
        SocketEvent.ERROR,
        result.error ?? createError(ErrorCode.UNKNOWN_ERROR),
      );
      return;
    }

    const aiManager = this.aiManagers.get(data.roomId);
    if (aiManager) {
      const actorIndex = gameState.playerOrderIds.indexOf(playerId);
      aiManager.notifyOpponentAction(actorIndex, "discard", result.card);
    }

    // Check if predictions were just revealed (all first turns complete)
    if (gameState.isPredictionRevealed()) {
      this.emitToRoom(
        data.roomId,
        SocketEvent.PREDICTION_REVEAL,
        gameState.getPredictionRevealData(),
      );
    }

    // Check for round end (not necessarily game end)
    if (result.roundOver && result.winner) {
      this.broadcastGameState(data.roomId);
      this.handleRoundEnd(
        data.roomId,
        result.winner,
        result.usedFinishingCard ?? false,
        result.openedAndFinished ?? false,
      );

      return;
    }

    this.broadcastGameState(data.roomId);
    // Don't advance AI turn if a joker bonus discard is pending
    if (!result.jokerDiscardBonus) {
      this.checkAndRunAITurn(data.roomId);
    }
  }

  private handleRoundEnd(
    roomId: string,
    winnerId: string,
    usedFinishingCard: boolean,
    openedAndFinished: boolean,
  ): void {
    const gameState = this.gameStates.get(roomId);
    if (!gameState) return;

    const room = this.roomManager.getRoom(roomId);
    if (!room) return;

    // Calculate round results
    const roundResults = gameState.handleRoundEnd(
      winnerId,
      usedFinishingCard,
      openedAndFinished,
    );
    const { roundScores, cumulativeScores, isFinalRound } = roundResults;

    const currentRound = gameState.getCurrentRound();

    // Prepare round ended data
    const roundEndData: RoundEndedData = {
      round: currentRound,
      winner: {
        id: winnerId,
        name: gameState.getPlayerName(winnerId) || "Unknown",
      },
      roundScores: Array.from(roundScores.entries()).map(
        ([playerId, score]) => ({
          playerId,
          playerName: gameState.getPlayerName(playerId) || "Unknown",
          score,
        }),
      ),
      cumulativeScores: Array.from(cumulativeScores.entries()).map(
        ([playerId, score]) => ({
          playerId,
          playerName: gameState.getPlayerName(playerId) || "Unknown",
          score,
        }),
      ),
    };

    // Emit round ended event
    this.emitToRoom(roomId, SocketEvent.ROUND_ENDED, roundEndData);

    if (isFinalRound) {
      // Final round - game over
      logger.info({ roomId }, "Final round completed! Game over for this room");

      // Wait a bit before showing final results
      this.scheduleTimer(
        `roundEnd:${roomId}`,
        () => {
          const stats = gameState.getGameStats(winnerId);
          void this.persistMatch(stats, room).catch((err) =>
            logger.error({ err, roomId }, "persistMatch failed"),
          );

          this.emitToRoom(roomId, SocketEvent.GAME_OVER, stats);

          // Clean up game state
          this.gameStates.delete(roomId);
          this.aiManagers.delete(roomId);
          room.hasStarted = false;
        },
        GameServer.ROUND_END_DELAY_MS,
      );
    } else {
      // Not final round - start next round after delay
      logger.info(
        { currentRound },
        "Round completed, starting next round in 5 seconds...",
      );

      this.scheduleTimer(
        `roundEnd:${roomId}`,
        () => {
          this.startNewRound(roomId);
        },
        GameServer.ROUND_START_DELAY_MS,
      );
    }
  }

  /**
   * Start a new round in the same room
   */
  private startNewRound(roomId: string): void {
    const gameState = this.gameStates.get(roomId);
    if (!gameState) {
      logger.error(
        { roomId },
        "startNewRound: no gameState — clients stranded",
      );
      this.clearTimer(`roundEnd:${roomId}`);
      this.emitToRoom(
        roomId,
        SocketEvent.ERROR,
        createError(
          ErrorCode.GAME_NOT_STARTED,
          "Round could not start — please restart the room",
        ),
      );
      return;
    }

    try {
      gameState.startNewRound();

      const roundStartedData: RoundStartedData = {
        round: gameState.getCurrentRound(),
        totalRounds: gameState.getTotalRounds(),
      };

      // Emit round started event
      this.emitToRoom(roomId, SocketEvent.ROUND_STARTED, roundStartedData);

      logger.info(
        { round: gameState.getCurrentRound(), roomId },
        "Round started in room",
      );

      // Broadcast updated game state
      this.broadcastGameState(roomId);
      this.checkAndRunAITurn(roomId);
    } catch (error) {
      logger.error({ error }, "Error starting new round");
      this.emitToRoom(
        roomId,
        SocketEvent.ERROR,
        createError(
          ErrorCode.INTERNAL_SERVER_ERROR,
          "Failed to start new round",
        ),
      );
    }
  }

  /**
   * Handle request to start new round (host only)
   */
  private handleStartNewRound(
    socket: Socket,
    data: StartNewRoundRequest,
  ): void {
    const playerId = this.socketToPlayer.get(socket.id);
    if (!playerId) {
      this.emitToSocket(
        socket,
        SocketEvent.ERROR,
        createError(ErrorCode.PLAYER_NOT_FOUND),
      );
      return;
    }

    const room = this.roomManager.getRoom(data.roomId);
    if (!room) {
      this.emitToSocket(
        socket,
        SocketEvent.ERROR,
        createError(ErrorCode.ROOM_NOT_FOUND),
      );
      return;
    }

    // Only host can start new round
    if (!room.isHost(playerId)) {
      this.emitToSocket(
        socket,
        SocketEvent.ERROR,
        createError(ErrorCode.NOT_HOST),
      );
      return;
    }

    // Check if game has started
    if (!room.hasStarted) {
      this.emitToSocket(
        socket,
        SocketEvent.ERROR,
        createError(ErrorCode.GAME_NOT_STARTED),
      );
      return;
    }
    const gameState = this.gameStates.get(data.roomId);
    if (!gameState) {
      this.emitToSocket(
        socket,
        SocketEvent.ERROR,
        createError(ErrorCode.INVALID_GAME_STATE),
      );
      return;
    }
    if (!gameState.isRoundOver().roundOver) {
      this.emitToSocket(
        socket,
        SocketEvent.ERROR,
        createError(ErrorCode.INVALID_GAME_STATE),
      );
      return;
    }
    this.clearTimer(`roundEnd:${data.roomId}`);
    this.startNewRound(data.roomId);
  }

  private handleUndoSpecialDraw(
    socket: Socket,
    data: { roomId: string },
  ): void {
    const { playerId, gameState } = this.getGameContext(socket, data.roomId);
    if (!playerId || !gameState) return;

    const result = gameState.undoSpecialDraw(playerId);

    if (!result.success) {
      this.emitToSocket(
        socket,
        SocketEvent.ERROR,
        result.error ?? createError(ErrorCode.UNKNOWN_ERROR),
      );
      return;
    }

    this.emitToSocket(socket, SocketEvent.UNDO_CONFIRMED, {
      type:
        result.undoType === "DISCARD" ? "DRAW_FROM_DISCARD" : "FINISHING_CARD",
    });
    this.broadcastGameState(data.roomId);
  }

  private handleLayMelds(socket: Socket, data: LayMeldsRequest): void {
    if (
      !data ||
      typeof data.roomId !== "string" ||
      !Array.isArray(data.melds) ||
      !data.melds.every(
        (m) => Array.isArray(m) && m.every((c) => typeof c === "string"),
      )
    ) {
      this.emitToSocket(
        socket,
        SocketEvent.ERROR,
        createError(
          ErrorCode.INVALID_INPUT,
          "melds must be an array of card-id arrays",
        ),
      );
      return;
    }

    const { playerId, gameState } = this.getGameContext(socket, data.roomId);
    if (!playerId || !gameState) return;

    const wasOpened = gameState.hasPlayerOpened(playerId);
    const result = gameState.layMelds(playerId, data.melds);

    if (!result.success) {
      this.emitToSocket(
        socket,
        SocketEvent.ERROR,
        result.error ?? createError(ErrorCode.UNKNOWN_ERROR),
      );
      return;
    }

    this.broadcastGameState(data.roomId);

    const aiManager = this.aiManagers.get(data.roomId);
    if (aiManager) {
      const actorIndex = gameState.playerOrderIds.indexOf(playerId);
      aiManager.notifyOpponentAction(
        actorIndex,
        "lay_melds",
        undefined,
        result.melds,
      );
      if (!wasOpened) {
        aiManager.notifyOpponentAction(actorIndex, "open");
      }
    }
  }

  /**
   * Handle skip meld phase - THIS WAS MISSING!
   */
  private handleSkipMeld(socket: Socket, data: SkipMeldRequest): void {
    const { playerId, gameState } = this.getGameContext(socket, data.roomId);
    if (!playerId || !gameState) return;

    const result = gameState.skipMeld(playerId);

    if (!result.success) {
      this.emitToSocket(
        socket,
        SocketEvent.ERROR,
        result.error ?? createError(ErrorCode.UNKNOWN_ERROR),
      );
      return;
    }

    // Optionally emit a specific event
    this.emitToRoom(data.roomId, SocketEvent.MELD_PHASE_SKIPPED, { playerId });

    this.broadcastGameState(data.roomId);
  }

  private handleAddToMeld(socket: Socket, data: AddToMeldRequest): void {
    if (
      !data ||
      typeof data.roomId !== "string" ||
      typeof data.cardId !== "string" ||
      typeof data.meldOwner !== "string" ||
      !Number.isInteger(data.meldIndex) ||
      data.meldIndex < 0
    ) {
      this.emitToSocket(
        socket,
        SocketEvent.ERROR,
        createError(ErrorCode.INVALID_INPUT, "invalid addToMeld payload"),
      );
      return;
    }

    const { playerId, gameState } = this.getGameContext(socket, data.roomId);
    if (!playerId || !gameState) return;

    // 1. Capture the exact input intent
    logger.debug(
      {
        roomId: data.roomId,
        playerId,
        cardId: data.cardId,
        meldOwner: data.meldOwner,
        meldIndex: data.meldIndex,
      },
      "Attempting to add card to meld",
    );

    const result = gameState.addToMeld(
      playerId,
      data.cardId,
      data.meldOwner,
      data.meldIndex,
    );

    if (!result.success) {
      logger.warn(
        {
          roomId: data.roomId,
          playerId,
          reason: result.error, // 👈 This reveals your game engine logic bugs instantly!
        },
        "❌ AddToMeld operation rejected",
      );
      this.emitToSocket(
        socket,
        SocketEvent.ERROR,
        result.error ?? createError(ErrorCode.UNKNOWN_ERROR),
      );
      return;
    }
    // 3. Log Success Delta
    logger.debug(
      {
        roomId: data.roomId,
        playerId,
        cardId: data.cardId,
      },
      "State mutated: Card successfully appended to meld",
    );

    this.broadcastGameState(data.roomId);
  }

  private handleReorderHand(socket: Socket, data: ReorderHandRequest): void {
    if (
      !data ||
      typeof data.roomId !== "string" ||
      !Number.isInteger(data.fromIndex) ||
      !Number.isInteger(data.toIndex)
    ) {
      this.emitToSocket(
        socket,
        SocketEvent.ERROR,
        createError(ErrorCode.INVALID_INPUT, "invalid reorderHand payload"),
      );
      return;
    }

    const { playerId, gameState } = this.getGameContext(socket, data.roomId);
    if (!playerId || !gameState) return;

    gameState.reorderHand(playerId, data.fromIndex, data.toIndex);

    // Reordering only changes this player's hand order, so send a hand-only
    // update instead of rebuilding and serializing the whole public state.
    const priv = gameState.getPrivateState(playerId);
    this.emitToSocket(socket, SocketEvent.MY_HAND_UPDATE, {
      myHand: priv.myHand,
      drewFinishingCard: priv.drewFinishingCard,
      version: gameState.getVersion(),
    } satisfies MyHandUpdatePayload);
  }

  /**
   * Utility to look up the active player and kick off AI execution if they are a bot
   */
  private checkAndRunAITurn(roomId: string): void {
    const gameState = this.gameStates.get(roomId);
    if (!gameState) return;

    const room = this.roomManager.getRoom(roomId);
    if (!room) return;
    if (room.getHumanConnectedPlayerCount() === 0) {
      logger.info({ roomId }, "[BOT] No humans connected, pausing AI loop");
      return;
    }

    // Find the ID of whoever's turn it currently is
    const currentPlayerId =
      gameState.playerOrderIds[gameState.currentPlayerIndexValue];
    const currentPlayer = room.getPlayer(currentPlayerId);

    if (currentPlayer && room.shouldAIControlPlayer(currentPlayer.id)) {
      this.runAITurn(roomId);
    }
  }

  private armTurnTimer(roomId: string): void {
    // Always cancel any previously-armed turn timer first. This method
    // early-returns for bots / AI-controlled turns; without clearing here a
    // stale timer from a previous human turn would keep firing for the wrong
    // player (a turn-timeout loop with no progress). See the Oct 6 incidents.
    this.clearTimer(`turn_timeout_${roomId}`);

    const gameState = this.gameStates.get(roomId);
    const room = this.roomManager.getRoom(roomId);
    if (!gameState || !room) return;
    if (room.getHumanConnectedPlayerCount() === 0) return;
    const currentPlayerId =
      gameState.playerOrderIds[gameState.currentPlayerIndexValue];
    const player = room.getPlayer(currentPlayerId);
    if (!player || player.isBot) return;
    if (room.shouldAIControlPlayer(currentPlayerId)) return;

    this.scheduleTimer(
      `turn_timeout_${roomId}`,
      () => this.handleTurnTimeout(roomId),
      GAME_CONFIG.TURN_TIMEOUT,
    );
  }

  private handleTurnTimeout(roomId: string): void {
    const gameState = this.gameStates.get(roomId);
    const room = this.roomManager.getRoom(roomId);
    if (!gameState || !room) return;
    if (gameState.isRoundOver().roundOver) return;

    const currentPlayerId =
      gameState.playerOrderIds[gameState.currentPlayerIndexValue];
    if (room.shouldAIControlPlayer(currentPlayerId)) {
      this.checkAndRunAITurn(roomId);
      return;
    }

    const diagnostic = this.noteTurnTimeout(roomId, currentPlayerId, gameState);
    if (
      diagnostic.consecutiveTimeouts >= GameServer.STUCK_TURN_TIMEOUT_THRESHOLD
    ) {
      logger.error(
        diagnostic,
        "🚨 Round advancing only via forced timeouts — possible stuck game",
      );
    } else {
      logger.warn(
        diagnostic,
        "Turn timeout — forcing discard and advancing turn",
      );
    }

    const result = gameState.forceDiscardForTimeout(currentPlayerId);
    if (result.roundOver && result.winner) {
      this.broadcastGameState(roomId);
      this.handleRoundEnd(
        roomId,
        result.winner,
        result.usedFinishingCard ?? false,
        result.openedAndFinished ?? false,
      );
      return;
    }
    this.broadcastGameState(roomId);
    this.checkAndRunAITurn(roomId);
  }

  /**
   * Build the diagnostic payload for a turn timeout and update the
   * consecutive-timeout counter for the room. Also flags any player who is
   * sitting on an empty hand mid-round (the "out of cards / can't proceed"
   * symptom). All fields are cheap scalars — no card arrays are serialized.
   */
  private noteTurnTimeout(
    roomId: string,
    playerId: string,
    gameState: ServerGameState,
  ): {
    roomId: string;
    playerId: string;
    round: number;
    phase: string;
    version: number;
    handSizes: Record<string, number>;
    opened: string[];
    consecutiveTimeouts: number;
    stateMutationsSinceLastTimeout?: number;
    onlyForcedTimeoutsSinceLast?: boolean;
  } {
    const round = gameState.getCurrentRound();
    const currentVersion = gameState.getVersion();
    const prev = this.turnProgress.get(roomId);
    const sameRound = !!prev && prev.round === round;
    const consecutiveTimeouts =
      sameRound && prev!.lastPlayerId === playerId
        ? prev!.consecutiveTimeouts + 1
        : 1;

    // The previous forced discard bumped version by exactly 1. Any extra
    // mutations in between means another action happened (bots/players moved),
    // so the game is still progressing — this cleanly separates a genuinely
    // frozen table from a merely-idle (AFK) human.
    const stateMutationsSinceLastTimeout = sameRound
      ? currentVersion - prev!.version
      : undefined;
    const onlyForcedTimeoutsSinceLast =
      stateMutationsSinceLastTimeout !== undefined
        ? stateMutationsSinceLastTimeout <= 1
        : undefined;

    this.turnProgress.set(roomId, {
      round,
      consecutiveTimeouts,
      lastPlayerId: playerId,
      version: currentVersion,
    });

    const handSizes = gameState.getHandSizes();
    const opened = gameState.getOpenedPlayerIds();
    const emptyHands = Object.entries(handSizes)
      .filter(([, size]) => size === 0)
      .map(([id]) => id);
    if (emptyHands.length > 0) {
      logger.warn(
        { roomId, round, emptyHands, handSizes, opened },
        "⚠️ Player(s) with an empty hand during an active round",
      );
    }

    return {
      roomId,
      playerId,
      round,
      phase: gameState.currentPhase,
      version: currentVersion,
      handSizes,
      opened,
      consecutiveTimeouts,
      stateMutationsSinceLastTimeout,
      onlyForcedTimeoutsSinceLast,
    };
  }

  private handleChatMessage(socket: Socket, data: ChatMessageRequest): void {
    const playerId = this.socketToPlayer.get(socket.id);
    if (!playerId) return;

    const room = this.roomManager.getRoom(data.roomId);
    if (!room) return;

    const player = room.getPlayer(playerId);
    if (!player) return;

    const message = sanitizeChatMessage(data.message);
    if (!message) return; // reject empty/whitespace-only messages

    this.emitToRoom(data.roomId, SocketEvent.CHAT_MESSAGE, {
      playerId,
      playerName: player.name,
      message,
      timestamp: Date.now(),
    });
  }

  // ==========================================================================
  // HELPER METHODS
  // ==========================================================================

  private getGameContext(socket: Socket, roomId: string) {
    let playerId = this.socketToPlayer.get(socket.id);

    // Defensive: if the explicit map is missing but the socket still knows
    // the player (from a successful REJOIN_ROOM), repair the mapping.
    if (!playerId) {
      const dataPlayerId = socket.data?.playerId;
      if (dataPlayerId) {
        playerId = dataPlayerId;
        this.setSocketMapping(socket.id, dataPlayerId);
      }
    }

    if (!playerId) {
      this.emitToSocket(
        socket,
        SocketEvent.ERROR,
        createError(ErrorCode.PLAYER_NOT_FOUND),
      );
      return { playerId: null, gameState: null };
    }

    const actualRoomId = this.roomManager.getRoomIdForPlayer(playerId);
    if (!actualRoomId || actualRoomId !== roomId) {
      this.emitToSocket(
        socket,
        SocketEvent.ERROR,
        createError(ErrorCode.UNAUTHORIZED, "Not a member of this room"),
      );
      return { playerId: null, gameState: null };
    }

    const gameState = this.gameStates.get(roomId);
    this.roomManager.getRoom(roomId)?.updateActivity();

    if (!gameState) {
      this.emitToSocket(
        socket,
        SocketEvent.ERROR,
        createError(ErrorCode.GAME_NOT_STARTED),
      );
      return { playerId: null, gameState: null };
    }

    return { playerId, gameState };
  }

  private async persistMatch(
    stats: ReturnType<ServerGameState["getGameStats"]>,
    room: Room,
  ): Promise<void> {
    // 1. Guard: Check if at least one authenticated human player participated
    const hasAuthenticatedHuman = room.players.some(
      (p) => !p.isBot && p.accountId != null,
    );

    // If the match was played purely by guests and/or bots, don't record it to DB/leaderboards
    if (!hasAuthenticatedHuman) {
      logger.info(
        { roomId: room.id },
        "Skipping match persistence: Match contained no authenticated accounts",
      );
      return;
    }

    const participants: PersistMatchParticipantInput[] = stats.finalScores.map(
      (p) => {
        const roomPlayer = room.players.find((pl) => pl.id === p.playerId);
        return {
          externalPlayerId: p.playerId,
          displayName: p.playerName,
          finalScore: p.finalScore,
          accountId: roomPlayer?.accountId, // Sent as undefined for guests
          isBot: roomPlayer?.isBot ?? false,
        };
      },
    );

    await recordMatch({
      rounds: stats.totalRounds,
      gameLengthSeconds: stats.gameLength,
      totalTurns: stats.totalTurns,
      participants,
    });
  }

  private broadcastGameState(roomId: string): void {
    const gameState = this.gameStates.get(roomId);
    if (!gameState) return;

    const room = this.roomManager.getRoom(roomId);
    if (!room) return;

    const publicState = gameState.getPublicState();

    // Opt-in (LOG_LEVEL=debug): one compact line per state broadcast, so bot
    // turns and turn transitions are visible without any prod-level noise.
    if (logger.isLevelEnabled("debug")) {
      logger.debug(
        {
          roomId,
          playerCount: room.players.length,
          currentPlayerId: publicState.currentPlayerId,
          phase: publicState.phase,
          round: publicState.currentRound,
          turn: publicState.turnNumber,
          version: publicState.version,
          drawPileSize: publicState.drawPileSize,
          handSizes: gameState.getHandSizes(),
        },
        "Turn state broadcast",
      );
    }

    this.emitToRoom(roomId, SocketEvent.GAME_STATE_UPDATE, publicState);
    // Send personalized state to each player
    for (const player of room.players) {
      const playerSocketId = this.playerToSocket.get(player.id);
      if (!playerSocketId) continue;
      const socket =
        this.playerSockets.get(player.id) ??
        this.io.sockets.sockets.get(playerSocketId);
      if (!socket) continue;
      const priv = gameState.getPrivateState(player.id);
      this.emitToSocket(socket, SocketEvent.MY_HAND_UPDATE, {
        myHand: priv.myHand,
        drewFinishingCard: priv.drewFinishingCard,
        version: publicState.version ?? 0,
      } satisfies MyHandUpdatePayload);
    }

    this.armTurnTimer(roomId);
  }

  /**
   * Emit a lightweight mid-turn patch for the acting player. Used for the
   * intermediate steps of an AI turn; a full broadcastGameState is still sent
   * when the turn ends. Sends one room event and no per-player hand updates
   * (human hands do not change during another player's turn).
   */
  private broadcastGameDelta(roomId: string, actorPlayerId: string): void {
    const gameState = this.gameStates.get(roomId);
    if (!gameState) return;
    const room = this.roomManager.getRoom(roomId);
    if (!room) return;

    this.emitToRoom(
      roomId,
      SocketEvent.GAME_STATE_DELTA,
      gameState.getPublicDeltaFor(actorPlayerId),
    );
  }
  private broadcastRoomUpdate(roomId: string): void {
    const room = this.roomManager.getRoom(roomId);
    if (!room) return;
    this.emitToRoom(roomId, SocketEvent.ROOM_UPDATED, room.toJSON());
  }
  private broadcastPublicRooms(): void {
    // Coalesce bursts: if a refresh is already scheduled, let it cover this
    // change too instead of recomputing and emitting again.
    if (this.publicRoomsTimer) return;
    this.publicRoomsTimer = setTimeout(() => {
      this.publicRoomsTimer = undefined;
      this.emitToRoom(
        "lobby",
        SocketEvent.ROOM_LIST,
        this.roomManager.getPublicRooms(),
      );
    }, GameServer.PUBLIC_ROOMS_DEBOUNCE_MS);
    // Never keep the event loop alive just for a lobby refresh.
    this.publicRoomsTimer.unref?.();
  }

  private setSocketMapping(socketId: string, playerId: string): void {
    this.socketToPlayer.set(socketId, playerId);
    this.playerToSocket.set(playerId, socketId);
    const socket = this.io.sockets.sockets.get(socketId);
    if (socket) this.playerSockets.set(playerId, socket);
  }

  private clearSocketMapping(socketId: string, playerId: string): void {
    this.socketToPlayer.delete(socketId);
    // Only remove the reverse mapping if it still points to this socket
    // (the player may have reconnected on a newer socket).
    if (this.playerToSocket.get(playerId) === socketId) {
      this.playerToSocket.delete(playerId);
    }
    if (this.playerSockets.get(playerId)?.id === socketId) {
      this.playerSockets.delete(playerId);
    }
  }
  /**
   * Broadcast an event to all players inside a room.
   *
   * The generic ties every broadcast payload to the shared
   * {@link ServerToClientEvents} contract, so a drifted field name is a
   * compile error rather than a silent runtime no-op.
   */
  private emitToRoom<K extends keyof ServerToClientEvents>(
    roomId: string,
    event: K,
    ...args: ServerToClientEvents[K]
  ): void {
    logger.debug({ roomId, event, args }, `BROADCAST TO ROOM ${event}`);
    this.io.to(roomId).emit(event, ...args);
  }

  /**
   * Broadcast an event to all players in a room EXCEPT the sender.
   */
  private emitToRoomExceptSender<K extends keyof ServerToClientEvents>(
    socket: Socket,
    roomId: string,
    event: K,
    ...args: ServerToClientEvents[K]
  ): void {
    logger.debug(
      { roomId, event, args, senderSocketId: socket.id },
      `BROADCAST EXCEPT SENDER ${event}`,
    );
    socket.to(roomId).emit(event, ...args);
  }

  /**
   * Emit an event to a single socket, checked against the shared contract.
   */
  private emitToSocket<K extends keyof ServerToClientEvents>(
    socket: Socket,
    event: K,
    ...args: ServerToClientEvents[K]
  ): void {
    socket.emit(event, ...args);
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

  getPublicRooms() {
    return this.roomManager.getPublicRooms();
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
   * Shutdown the game server - call this during graceful shutdown
   * Cleans up all timers, notifies players, and clears state
   */
  shutdown(): void {
    logger.info("[GameServer] Shutdown complete");

    // 1. Clear the session cleanup timer and drop all sessions
    this.sessionStore.dispose();
    this.sessionStore.clear();

    if (this.publicRoomsTimer) {
      clearTimeout(this.publicRoomsTimer);
      this.publicRoomsTimer = undefined;
    }

    // 2. Clear all scheduled timers (existing code)
    for (const [timerId, timer] of this.activeTimers) {
      clearTimeout(timer);
    }
    this.activeTimers.clear();

    // 2. Notify all players in active games
    for (const [roomId] of this.gameStates) {
      this.emitToRoom(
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

    // 4. Clear socket mappings
    this.socketToPlayer.clear();
    this.playerToSocket.clear();
    this.playerSockets.clear();

    // 5. Cleanup room manager
    this.roomManager.destroy();

    logger.info("[GameServer] Shutdown complete");
  }
  destroy(): void {
    this.shutdown();
  }
}
