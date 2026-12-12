import type { Server, Socket } from "socket.io";
import {
  ErrorCode,
  SocketEvent,
  VOICE_CLIP_BYTES_PER_SECOND,
  createError,
} from "../../../../shared";
import type {
  AddToMeldRequest,
  ChatMessageRequest,
  CreateRoomRequest,
  DiscardCardRequest,
  DrawCardRequest,
  JoinRoomRequest,
  LayMeldsRequest,
  LeaveRoomRequest,
  LeaveRoomResponse,
  PredictWinRequest,
  RejoinRoomRequest,
  ReorderHandRequest,
  StartNewRoundRequest,
  TakeFinishingCardRequest,
  ResyncRequest,
} from "../../../../shared/types/socket-events";
import type { RoomManager } from "../../room-manager";
import type { ServerGameState } from "../../models/ServerGameState";
import type { Player } from "../../models/Room";
import type { SessionStore } from "../session-store";
import type {
  ClientErrorThrottle,
  SocketRateLimiter,
} from "../socket-rate-limiter";
import type { SocketRegistry } from "./socket-registry";
import type { GameBroadcaster } from "../broadcast/game-broadcaster";
import type { TimerRegistry } from "../turn/timer-registry";
import { installSocketEmitInstrumentation } from "./emit-instrumentation";
import { createHandlerWrappers } from "./handler-wrappers";
import { ActionDedupe } from "./action-dedupe";
import type { ProtocolMetrics } from "../protocol-metrics";
import { hasDuplicateName } from "../handlers/input-validation";
import type { GameContextResult } from "../handlers/types";
import type { ActionReply } from "../handlers/action-handlers";
import { ENV } from "../../config/env";
import logger from "../../utils/logger";
import { sanitizeForLog, sanitizePlayerName } from "../../utils/sanitize";

export interface SocketHandlerCallbacks {
  handleCreateRoom(socket: Socket, data: CreateRoomRequest): Promise<void>;
  handleJoinRoom(socket: Socket, data: JoinRoomRequest): Promise<void>;
  handleLeaveRoom(
    socket: Socket,
    data: LeaveRoomRequest,
    callback?: (res: LeaveRoomResponse) => void,
  ): void;
  handleStartGame(socket: Socket, data: { totalRounds?: number }): void;
  handleStartNewRound(socket: Socket, data: StartNewRoundRequest): void;
  handleDrawCard(
    socket: Socket,
    data: DrawCardRequest,
    reply?: ActionReply,
  ): void;
  handleDrawFromDiscard(
    socket: Socket,
    data: DrawCardRequest,
    reply?: ActionReply,
  ): void;
  handleTakeFinishingCard(
    socket: Socket,
    data: TakeFinishingCardRequest,
    reply?: ActionReply,
  ): void;
  handleDiscardCard(
    socket: Socket,
    data: DiscardCardRequest,
    reply?: ActionReply,
  ): void;
  handleLayMelds(
    socket: Socket,
    data: LayMeldsRequest,
    reply?: ActionReply,
  ): void;
  handleSkipMeld(socket: Socket, data: unknown, reply?: ActionReply): void;
  handleAddToMeld(
    socket: Socket,
    data: AddToMeldRequest,
    reply?: ActionReply,
  ): void;
  handleReorderHand(
    socket: Socket,
    data: ReorderHandRequest,
    reply?: ActionReply,
  ): void;
  handleUndoSpecialDraw(
    socket: Socket,
    data: unknown,
    reply?: ActionReply,
  ): void;
  handleChatMessage(socket: Socket, data: ChatMessageRequest): void;
  handleDisconnect(socket: Socket, reason: string): void;
}

export interface SocketHandlerDeps {
  io: Server;
  rateLimiter: SocketRateLimiter;
  clientErrorThrottle: ClientErrorThrottle;
  roomManager: RoomManager;
  gameStates: Map<string, ServerGameState>;
  sessionStore: SessionStore;
  sockets: SocketRegistry;
  broadcaster: GameBroadcaster;
  timers: TimerRegistry;
  emitError: (socket: Socket, error: ReturnType<typeof createError>) => void;
  getGameContext(socket: Socket, roomId?: string): GameContextResult;
  checkAndRunAITurn(roomId: string): void;
  /**
   * Record that this socket did something, so the current player's turn clock
   * is restarted. Receives every accepted inbound event.
   */
  noteClientActivity(socket: Socket): void;
  handlers: SocketHandlerCallbacks;
  /** Optional protocol counters. */
  metrics?: ProtocolMetrics;
}

/**
 * Register every socket event handler. Registration order and event names are
 * preserved exactly from the former GameServer.setupSocketHandlers().
 */
export function registerSocketHandlers(deps: SocketHandlerDeps): void {
  const { io, broadcaster, roomManager, sockets } = deps;

  // One dedupe window per server, not per socket: a retried intent arrives on a
  // fresh socket after the reconnect.
  const actionDedupe = new ActionDedupe();

  io.on("connection", (socket: Socket) => {
    installSocketEmitInstrumentation(socket, deps.clientErrorThrottle);

    logger.info({ socketId: socket.id }, "Client connected");

    const {
      wrapHandler,
      wrapHandlerCallback,
      wrapHandlerWithBinary,
      wrapActionHandler,
    } = createHandlerWrappers(
      {
        rateLimiter: deps.rateLimiter,
        emitError: deps.emitError,
        dedupe: actionDedupe,
        metrics: deps.metrics,
        noteClientActivity: deps.noteClientActivity,
      },
      socket,
    );

    socket.on("error", (err) => {
      logger.warn({ err, socketId: socket.id }, "socket error");
    });

    // Connection events
    socket.on("disconnect", (reason: string) => {
      return wrapHandler("disconnect", (sock, _data: undefined) =>
        deps.handlers.handleDisconnect(sock, reason),
      )(undefined);
    });

    // Room management
    socket.on(
      SocketEvent.CREATE_ROOM,
      wrapHandler(SocketEvent.CREATE_ROOM, deps.handlers.handleCreateRoom),
    );
    socket.on(
      SocketEvent.JOIN_ROOM,
      wrapHandler(SocketEvent.JOIN_ROOM, deps.handlers.handleJoinRoom),
    );
    socket.on(
      SocketEvent.LEAVE_ROOM,
      wrapHandlerCallback(
        SocketEvent.LEAVE_ROOM,
        (sock, data: LeaveRoomRequest, callback) =>
          deps.handlers.handleLeaveRoom(
            sock,
            data,
            callback as ((res: LeaveRoomResponse) => void) | undefined,
          ),
      ),
    );
    socket.on(
      SocketEvent.START_GAME,
      wrapHandler(SocketEvent.START_GAME, deps.handlers.handleStartGame),
    );
    socket.on(
      SocketEvent.START_NEW_ROUND,
      wrapHandler(
        SocketEvent.START_NEW_ROUND,
        deps.handlers.handleStartNewRound,
      ),
    );
    socket.on(
      SocketEvent.GET_ROOMS,
      wrapHandler(SocketEvent.GET_ROOMS, () => {
        const publicRooms = roomManager.getPublicRooms();
        broadcaster.emitToSocket(socket, SocketEvent.ROOM_LIST, publicRooms);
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
      wrapHandler(SocketEvent.REJOIN_ROOM, (sock, data: RejoinRoomRequest) => {
        const { roomId, playerId, playerName, sessionToken } = data;
        logger.info(
          {
            roomId,
            playerId,
            playerName: sanitizeForLog(data.playerName),
            socketId: sock.id,
          },
          "REJOIN_ROOM requested",
        );

        const room = roomManager.getRoom(roomId);
        if (!room) {
          broadcaster.emitToSocket(
            sock,
            SocketEvent.ERROR,
            createError(ErrorCode.ROOM_NOT_FOUND),
          );
          return;
        }

        const playerInRoom = room.getPlayer(playerId);
        if (!playerInRoom) {
          broadcaster.emitToSocket(
            sock,
            SocketEvent.ERROR,
            createError(ErrorCode.PLAYER_NOT_FOUND, "Igrač nije u ovoj sobi"),
          );
          return;
        }

        if (sock.data.accountId) {
          // Authenticated user: validate via JWT accountId match. The
          // sessionToken from the client is ignored — the JWT is HttpOnly and
          // not exfiltrable via XSS.
          if (playerInRoom.accountId !== sock.data.accountId) {
            logger.warn(
              {
                roomId,
                playerId,
                expected: playerInRoom.accountId,
                got: sock.data.accountId,
              },
              "REJOIN_ROOM accountId mismatch — possible hijack attempt",
            );
            broadcaster.emitToSocket(
              sock,
              SocketEvent.ERROR,
              createError(
                ErrorCode.UNAUTHORIZED,
                "Provjera sesije nije uspjela",
              ),
            );
            return;
          }
        } else {
          // Guest: validate via sessionToken
          if (!sessionToken) {
            broadcaster.emitToSocket(
              sock,
              SocketEvent.ERROR,
              createError(ErrorCode.UNAUTHORIZED, "Potreban je token sesije"),
            );
            return;
          }
          const sessionValid = deps.sessionStore.isValid(
            playerId,
            sessionToken,
            roomId,
          );

          if (!sessionValid) {
            broadcaster.emitToSocket(
              sock,
              SocketEvent.ERROR,
              createError(
                ErrorCode.UNAUTHORIZED,
                "Nevažeća ili istekla gostujuća sesija",
              ),
            );
            return;
          }
        }

        const sanitizedName = sanitizePlayerName(playerName);
        if (!sanitizedName) {
          broadcaster.emitToSocket(
            sock,
            SocketEvent.ERROR,
            createError(
              ErrorCode.INVALID_PLAYER_NAME,
              "Ime igrača je obavezno",
            ),
          );
          return;
        }

        if (hasDuplicateName(room, sanitizedName, playerId)) {
          broadcaster.emitToSocket(
            sock,
            SocketEvent.ERROR,
            createError(
              ErrorCode.DUPLICATE_PLAYER_NAME,
              "Ime igrača je već zauzeto",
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
          accountId: sock.data.accountId,
          avatarUrl: sock.data.avatarUrl,
        };

        const result = roomManager.rejoinRoom(roomId, player);
        if (!result.success) {
          broadcaster.emitToSocket(
            sock,
            SocketEvent.ERROR,
            createError(ErrorCode.RECONNECT_FAILED, result.error),
          );
          return;
        }
        deps.timers.clear(`ai_takeover_${roomId}_${playerId}`);

        sockets.setMapping(sock.id, playerId);
        sock.data.playerId = playerId;
        sock.join(roomId);
        const newSessionToken = deps.sessionStore.issue(
          playerId,
          roomId,
        ).sessionToken;
        broadcaster.emitToSocket(sock, SocketEvent.ROOM_JOINED, {
          success: true,
          roomId,
          playerId,
          sessionToken: newSessionToken,
        });
        broadcaster.emitToRoomExceptSender(
          sock,
          roomId,
          SocketEvent.PLAYER_RECONNECTED,
          {
            playerId,
            playerName: player.name,
          },
        );
        if (!room || !room.getPlayer(playerId)) {
          broadcaster.emitToSocket(
            sock,
            SocketEvent.ERROR,
            createError(
              ErrorCode.RECONNECT_FAILED,
              "Ponovno pridruživanje nije uspjelo",
            ),
          );
          return;
        }
        broadcaster.broadcastRoomUpdate(roomId);
        broadcaster.broadcastPublicRooms();

        const gameState = deps.gameStates.get(roomId);
        if (gameState) {
          gameState.setPlayerConnected(playerId, true);
          // One private snapshot for the rejoining player. The previous code
          // broadcast the full state to the whole room here, and the client then
          // asked for it again on ROOM_JOINED — three payloads for one reconnect.
          broadcaster.sendGameSync(roomId, playerId);
          // Kick the AI if the current player is a bot or a disconnected
          // human. Without this, a rejoin into a stuck game stays stuck.
          deps.checkAndRunAITurn(roomId);
        }
      }),
    );

    socket.on(
      SocketEvent.ADD_BOT,
      wrapHandlerCallback(SocketEvent.ADD_BOT, async (sock, data, callback) => {
        const playerId = sock.data.playerId;
        if (!playerId) {
          callback?.({ success: false, error: "Igrač nije prijavljen" });
          return;
        }

        // Derive the room from the player's current room (authoritative)
        const roomId = roomManager.getRoomIdForPlayer(playerId);
        if (!roomId) {
          callback?.({ success: false, error: "Igrač nije u sobi" });
          return;
        }

        const room = roomManager.getRoom(roomId);
        if (!room?.isHost(playerId)) {
          callback?.({
            success: false,
            error: "Samo domaćin može dodati botove",
          });
          return;
        }

        const botName = data?.botName
          ? sanitizePlayerName(data.botName)
          : undefined;
        if (botName) {
          if (hasDuplicateName(room, botName, "__bot__")) {
            if (typeof callback === "function")
              callback({
                success: false,
                error: "Ime igrača je već zauzeto",
              });
            return;
          }
        }
        const VALID_DIFFICULTIES = ["EASY", "MEDIUM", "HARD", "EXPERT"];
        const rawDifficulty = data?.botDifficulty || "EXPERT";
        const botDifficulty = VALID_DIFFICULTIES.includes(rawDifficulty)
          ? rawDifficulty
          : "EXPERT";
        const result = roomManager.addBot(
          roomId,
          playerId,
          botName,
          botDifficulty,
        );

        if (result.success && result.bot) {
          broadcaster.broadcastRoomUpdate(roomId);
          broadcaster.broadcastPublicRooms();
          if (typeof callback === "function")
            callback({ success: true, bot: result.bot });
        } else {
          if (typeof callback === "function")
            callback({ success: false, error: result.error });
        }
      }),
    );

    socket.on(
      SocketEvent.REMOVE_BOT,
      wrapHandlerCallback(
        SocketEvent.REMOVE_BOT,
        async (sock, data, callback) => {
          const playerId = sock.data.playerId;
          if (!playerId) {
            callback?.({ success: false, error: "Nisi prijavljen" });
            return;
          }
          const roomId = roomManager.getRoomIdForPlayer(playerId);
          if (!roomId) {
            callback?.({ success: false, error: "Nisi u sobi" });
            return;
          }
          const botId = data?.botId;
          if (!botId) {
            if (typeof callback === "function")
              callback({ success: false, error: "Nedostaje ID bota" });
            return;
          }

          const result = roomManager.removeBot(roomId, playerId, botId);

          if (result.success) {
            broadcaster.broadcastRoomUpdate(roomId);
            broadcaster.broadcastPublicRooms();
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
      // Derives the room from the authenticated socket, exactly like every
      // gameplay action. A client-supplied room id was the odd one out.
      wrapHandler(
        SocketEvent.GET_GAME_STATE,
        (sock, data: ResyncRequest | undefined) => {
          deps.metrics?.recordResync(data?.reason ?? "unknown");
          const { playerId, gameState, roomId, error } =
            deps.getGameContext(sock);
          if (!playerId || !gameState || !roomId) {
            if (error) broadcaster.emitToSocket(sock, SocketEvent.ERROR, error);
            return;
          }
          // One atomic snapshot (public state + private hand) instead of two
          // separate emissions built from two different reads of the state.
          broadcaster.sendGameSync(roomId, playerId);
        },
      ),
    );

    socket.on(
      SocketEvent.PREDICT_WIN,
      wrapHandler(SocketEvent.PREDICT_WIN, (sock) => {
        const { playerId, gameState, error } = deps.getGameContext(sock);
        if (!playerId || !gameState) {
          if (error) broadcaster.emitToSocket(sock, SocketEvent.ERROR, error);
          return;
        }
        const result = gameState.registerPrediction(playerId);
        if (!result.success) {
          broadcaster.emitToSocket(
            sock,
            SocketEvent.ERROR,
            result.error ?? createError(ErrorCode.UNKNOWN_ERROR),
          );
        }
        // No broadcast needed — prediction is private until reveal
      }),
    );

    // Game actions
    //
    // These use the ack wrapper: each emit carries a requestId and receives
    // exactly one ActionAck. Handlers therefore answer instead of guessing.
    socket.on(
      SocketEvent.DRAW_CARD,
      wrapActionHandler(SocketEvent.DRAW_CARD, deps.handlers.handleDrawCard),
    );
    socket.on(
      SocketEvent.DRAW_FROM_DISCARD,
      wrapActionHandler(
        SocketEvent.DRAW_FROM_DISCARD,
        deps.handlers.handleDrawFromDiscard,
      ),
    );
    socket.on(
      SocketEvent.TAKE_FINISHING_CARD,
      wrapActionHandler(
        SocketEvent.TAKE_FINISHING_CARD,
        deps.handlers.handleTakeFinishingCard,
      ),
    );
    socket.on(
      SocketEvent.DISCARD_CARD,
      wrapActionHandler(
        SocketEvent.DISCARD_CARD,
        deps.handlers.handleDiscardCard,
      ),
    );
    socket.on(
      SocketEvent.LAY_MELDS,
      wrapActionHandler(SocketEvent.LAY_MELDS, deps.handlers.handleLayMelds),
    );
    socket.on(
      SocketEvent.SKIP_MELD,
      wrapActionHandler(SocketEvent.SKIP_MELD, deps.handlers.handleSkipMeld),
    );
    socket.on(
      SocketEvent.ADD_TO_MELD,
      wrapActionHandler(SocketEvent.ADD_TO_MELD, deps.handlers.handleAddToMeld),
    );
    socket.on(
      SocketEvent.REORDER_HAND,
      wrapActionHandler(
        SocketEvent.REORDER_HAND,
        deps.handlers.handleReorderHand,
      ),
    );
    socket.on(
      SocketEvent.UNDO_SPECIAL_DRAW,
      wrapActionHandler(
        SocketEvent.UNDO_SPECIAL_DRAW,
        deps.handlers.handleUndoSpecialDraw,
      ),
    );
    socket.on(
      SocketEvent.CHAT_MESSAGE,
      wrapHandler(SocketEvent.CHAT_MESSAGE, deps.handlers.handleChatMessage),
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
          const actualRoomId = roomManager.getRoomIdForPlayer(playerId);
          if (!actualRoomId || actualRoomId !== data.roomId) {
            logger.warn(
              { playerId, roomId: data.roomId },
              "VOICE_CLIP dropped: sender not in room",
            );
            return;
          }

          // Defence-in-depth: enforce byte cap (authoritative — replaces the
          // durationMs check)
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
          broadcaster.emitToRoomExceptSender(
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
