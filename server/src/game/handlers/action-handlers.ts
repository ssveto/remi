import type { Socket } from "socket.io";
import { ErrorCode, SocketEvent, createError } from "../../../../shared";
import type { GameError } from "../../../../shared";
import type {
  ActionAck,
  AddToMeldRequest,
  ChatMessageRequest,
  DiscardCardRequest,
  DrawCardRequest,
  LayMeldsRequest,
  ReorderHandRequest,
} from "../../../../shared/types/socket-events";
import type { RoomManager } from "../../room-manager";
import type { ServerGameState } from "../../models/ServerGameState";
import type { ServerAIManager } from "../ServerAIManager";
import type { GameBroadcaster } from "../broadcast/game-broadcaster";
import type { SocketRegistry } from "../socket/socket-registry";
import logger from "../../utils/logger";
import { sanitizeChatMessage } from "../../utils/sanitize";
import type { GameContextResult } from "./types";

/** Reply for one gameplay action; always sent by the socket wrapper. */
export type ActionReply = (result: Omit<ActionAck, "requestId">) => void;

export interface ActionHandlerDeps {
  roomManager: RoomManager;
  gameStates: Map<string, ServerGameState>;
  aiManagers: Map<string, ServerAIManager>;
  sockets: SocketRegistry;
  broadcaster: GameBroadcaster;
  getGameContext(socket: Socket, roomId?: string): GameContextResult;
  broadcastGameState(roomId: string): void;
  /**
   * Mid-turn patch: shared scalars + the public state of the acting player and
   * of anyone else the action changed (e.g. the owner of a meld that grew).
   */
  broadcastGameDelta(
    roomId: string,
    actorPlayerId: string,
    extraChangedPlayerIds?: string[],
  ): void;
  /** Push the acting player's private hand after a delta-tracked action. */
  sendHandUpdate(roomId: string, playerId: string): void;
  handleRoundEnd(
    roomId: string,
    winnerId: string,
    usedFinishingCard: boolean,
    openedAndFinished: boolean,
  ): void;
  checkAndRunAITurn(roomId: string): void;
}

/**
 * Gameplay action handlers: draw/discard, melds, hand reordering, undo and chat.
 *
 * Every gameplay handler answers its action exactly once: success carries the
 * state version the action produced, failure carries the error code. Handlers
 * never emit ERROR themselves — the socket wrapper turns a failed ack into the
 * legacy ERROR event for clients that did not send an ack callback.
 */
export class ActionHandlers {
  constructor(private readonly deps: ActionHandlerDeps) {}

  // ===========================================================================
  // DRAW
  // ===========================================================================

  handleDrawCard(
    socket: Socket,
    data: DrawCardRequest,
    reply?: ActionReply,
  ): void {
    const context = this.deps.getGameContext(socket);
    if (!this.requireContext(socket, context, reply)) return;
    const { playerId, gameState, roomId } = context;

    const result = gameState!.drawCard(playerId!);

    if (!result.success) {
      this.reject(socket, reply, result.error);
      return;
    }

    // A draw only changes the drawing player's hand size, the phase and the
    // pile size — all of which a delta carries.
    this.deps.broadcastGameDelta(roomId!, playerId!);
    this.deps.sendHandUpdate(roomId!, playerId!);
    this.succeed(reply, gameState!);

    const aiManager = this.deps.aiManagers.get(roomId!);
    if (aiManager) {
      const actorIndex = gameState!.playerOrderIds.indexOf(playerId!);
      aiManager.notifyOpponentAction(actorIndex, "draw_deck");
    }
  }

  handleDrawFromDiscard(
    socket: Socket,
    data: DrawCardRequest,
    reply?: ActionReply,
  ): void {
    const context = this.deps.getGameContext(socket);
    if (!this.requireContext(socket, context, reply)) return;
    const { playerId, gameState, roomId } = context;

    const result = gameState!.drawFromDiscard(playerId!);

    if (!result.success) {
      this.reject(socket, reply, result.error);
      return;
    }

    this.deps.broadcastGameDelta(roomId!, playerId!);
    this.deps.sendHandUpdate(roomId!, playerId!);
    this.succeed(reply, gameState!);

    const aiManager = this.deps.aiManagers.get(roomId!);
    if (aiManager) {
      const actorIndex = gameState!.playerOrderIds.indexOf(playerId!);
      aiManager.notifyOpponentAction(actorIndex, "pick_discard", result.card);
    }
  }

  handleTakeFinishingCard(
    socket: Socket,
    _data: DrawCardRequest,
    reply?: ActionReply,
  ): void {
    const context = this.deps.getGameContext(socket);
    if (!this.requireContext(socket, context, reply)) return;
    const { playerId, gameState, roomId } = context;

    const result = gameState!.takeFinishingCard(playerId!);

    if (!result.success) {
      this.reject(socket, reply, result.error);
      return;
    }

    // The finishing card itself disappears from the table, so this stays a full
    // broadcast (a delta has no finishing-card fields).
    this.deps.broadcastGameState(roomId!);
    this.succeed(reply, gameState!);
  }

  // ===========================================================================
  // DISCARD
  // ===========================================================================

  handleDiscardCard(
    socket: Socket,
    data: DiscardCardRequest,
    reply?: ActionReply,
  ): void {
    if (!data || typeof data.cardId !== "string") {
      this.reject(
        socket,
        reply,
        createError(ErrorCode.INVALID_INPUT, "nevažeći podaci za izbacivanje"),
      );
      return;
    }

    const context = this.deps.getGameContext(socket);
    if (!this.requireContext(socket, context, reply)) return;
    const { playerId, gameState, roomId } = context;

    const result = gameState!.discardCard(playerId!, data.cardId);

    if (!result.success) {
      this.reject(socket, reply, result.error);
      return;
    }

    const aiManager = this.deps.aiManagers.get(roomId!);
    if (aiManager) {
      const actorIndex = gameState!.playerOrderIds.indexOf(playerId!);
      aiManager.notifyOpponentAction(actorIndex, "discard", result.card);
    }

    // Check if predictions were just revealed (all first turns complete)
    if (gameState!.isPredictionRevealed()) {
      this.deps.broadcaster.emitToRoom(
        roomId!,
        SocketEvent.PREDICTION_REVEAL,
        gameState!.getPredictionRevealData(),
      );
    }

    // A discard normally ends the turn, so the rest of the table needs the new
    // current player, phase and piles: full snapshot.
    if (result.roundOver && result.winner) {
      this.deps.broadcastGameState(roomId!);
      this.succeed(reply, gameState!);
      this.deps.handleRoundEnd(
        roomId!,
        result.winner,
        result.usedFinishingCard ?? false,
        result.openedAndFinished ?? false,
      );
      return;
    }

    this.deps.broadcastGameState(roomId!);
    this.succeed(reply, gameState!);

    // Don't advance AI turn if a joker bonus discard is pending
    if (!result.jokerDiscardBonus) {
      this.deps.checkAndRunAITurn(roomId!);
    }
  }

  // ===========================================================================
  // MELDS
  // ===========================================================================

  handleUndoSpecialDraw(
    socket: Socket,
    _data: unknown,
    reply?: ActionReply,
  ): void {
    const context = this.deps.getGameContext(socket);
    if (!this.requireContext(socket, context, reply)) return;
    const { playerId, gameState, roomId } = context;

    const result = gameState!.undoSpecialDraw(playerId!);

    if (!result.success) {
      this.reject(socket, reply, result.error);
      return;
    }

    this.deps.broadcaster.emitToSocket(socket, SocketEvent.UNDO_CONFIRMED, {
      type:
        result.undoType === "DISCARD" ? "DRAW_FROM_DISCARD" : "FINISHING_CARD",
    });
    this.deps.broadcastGameState(roomId!);
    this.succeed(reply, gameState!);
  }

  handleLayMelds(
    socket: Socket,
    data: LayMeldsRequest,
    reply?: ActionReply,
  ): void {
    if (
      !data ||
      !Array.isArray(data.melds) ||
      !data.melds.every(
        (m) => Array.isArray(m) && m.every((c) => typeof c === "string"),
      )
    ) {
      this.reject(
        socket,
        reply,
        createError(
          ErrorCode.INVALID_INPUT,
          "meldovi moraju biti niz nizova ID-jeva karata",
        ),
      );
      return;
    }

    const context = this.deps.getGameContext(socket);
    if (!this.requireContext(socket, context, reply)) return;
    const { playerId, gameState, roomId } = context;

    const wasOpened = gameState!.hasPlayerOpened(playerId!);
    const result = gameState!.layMelds(playerId!, data.melds);

    if (!result.success) {
      this.reject(socket, reply, result.error);
      return;
    }

    // Laying melds changes only the acting player's public state (melds,
    // hand size, opened flag) — the other players' melds and the turn are
    // untouched, so a delta is sufficient.
    this.deps.broadcastGameDelta(roomId!, playerId!);
    this.deps.sendHandUpdate(roomId!, playerId!);
    this.succeed(reply, gameState!);

    const aiManager = this.deps.aiManagers.get(roomId!);
    if (aiManager) {
      const actorIndex = gameState!.playerOrderIds.indexOf(playerId!);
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

  handleSkipMeld(socket: Socket, _data: unknown, reply?: ActionReply): void {
    const context = this.deps.getGameContext(socket);
    if (!this.requireContext(socket, context, reply)) return;
    const { playerId, gameState, roomId } = context;

    const result = gameState!.skipMeld(playerId!);

    if (!result.success) {
      this.reject(socket, reply, result.error);
      return;
    }

    this.deps.broadcaster.emitToRoom(roomId!, SocketEvent.MELD_PHASE_SKIPPED, {
      playerId: playerId!,
    });

    // Only the phase changes; the table and turn stay put.
    this.deps.broadcastGameDelta(roomId!, playerId!);
    this.succeed(reply, gameState!);
  }

  handleAddToMeld(
    socket: Socket,
    data: AddToMeldRequest,
    reply?: ActionReply,
  ): void {
    if (
      !data ||
      typeof data.cardId !== "string" ||
      typeof data.meldOwner !== "string" ||
      !Number.isInteger(data.meldIndex) ||
      data.meldIndex < 0
    ) {
      this.reject(
        socket,
        reply,
        createError(
          ErrorCode.INVALID_INPUT,
          "nevažeći podaci za dodavanje u meld",
        ),
      );
      return;
    }

    const context = this.deps.getGameContext(socket);
    if (!this.requireContext(socket, context, reply)) return;
    const { playerId, gameState, roomId } = context;

    logger.debug(
      {
        roomId,
        playerId,
        cardId: data.cardId,
        meldOwner: data.meldOwner,
        meldIndex: data.meldIndex,
      },
      "Attempting to add card to meld",
    );

    const result = gameState!.addToMeld(
      playerId!,
      data.cardId,
      data.meldOwner,
      data.meldIndex,
    );

    if (!result.success) {
      logger.warn(
        { roomId, playerId, reason: result.error },
        "❌ AddToMeld operation rejected",
      );
      this.reject(socket, reply, result.error);
      return;
    }

    // Adding to another player's meld changes that owner's public entry too, so
    // the same patch must carry it: otherwise their board (and this client's
    // copy of the meld) stays stale until the turn ends, and a second add to the
    // same meld is validated against a meld without the first card.
    this.deps.broadcastGameDelta(
      roomId!,
      playerId!,
      data.meldOwner !== playerId ? [data.meldOwner] : [],
    );
    this.deps.sendHandUpdate(roomId!, playerId!);
    this.succeed(reply, gameState!);
  }

  handleReorderHand(
    socket: Socket,
    data: ReorderHandRequest,
    reply?: ActionReply,
  ): void {
    if (
      !data ||
      !Number.isInteger(data.fromIndex) ||
      !Number.isInteger(data.toIndex)
    ) {
      this.reject(
        socket,
        reply,
        createError(
          ErrorCode.INVALID_INPUT,
          "nevažeći podaci za raspoređivanje ruke",
        ),
      );
      return;
    }

    const context = this.deps.getGameContext(socket);
    if (!this.requireContext(socket, context, reply)) return;
    const { playerId, gameState, roomId } = context;

    gameState!.reorderHand(playerId!, data.fromIndex, data.toIndex);

    // Reordering only changes this player's hand order, so send a hand-only
    // update instead of rebuilding and serializing the whole public state.
    this.deps.sendHandUpdate(roomId!, playerId!);
    this.succeed(reply, gameState!);
  }

  // ===========================================================================
  // CHAT
  // ===========================================================================

  handleChatMessage(socket: Socket, data: ChatMessageRequest): void {
    const playerId = this.deps.sockets.getPlayerId(socket.id);
    if (!playerId) return;

    const roomId = this.deps.roomManager.getRoomIdForPlayer(playerId);
    if (!roomId) return;

    const room = this.deps.roomManager.getRoom(roomId);
    if (!room) return;

    const player = room.getPlayer(playerId);
    if (!player) return;

    const message = sanitizeChatMessage(data?.message ?? "");
    if (!message) return; // reject empty/whitespace-only messages

    this.deps.broadcaster.emitToRoom(roomId, SocketEvent.CHAT_MESSAGE, {
      playerId,
      playerName: player.name,
      message,
      timestamp: Date.now(),
    });
  }

  // ===========================================================================
  // ACK HELPERS
  // ===========================================================================

  /**
   * Ensure the caller is authenticated and seated. When not, the error from the
   * resolver is acknowledged so the client is never left waiting.
   */
  private requireContext(
    socket: Socket,
    context: GameContextResult,
    reply: ActionReply | undefined,
  ): context is GameContextResult & {
    playerId: string;
    gameState: ServerGameState;
    roomId: string;
  } {
    if (context.playerId && context.gameState && context.roomId) return true;
    this.reject(socket, reply, context.error);
    return false;
  }

  private succeed(
    reply: ActionReply | undefined,
    gameState: ServerGameState,
  ): void {
    reply?.({ ok: true, version: gameState.getVersion() });
  }

  /**
   * Report a rejected action. Ack-based callers get it in the ack; a caller
   * with no ack (a legacy client, or an internal call) still gets the ERROR
   * event, so a failure is never silent.
   */
  private reject(
    socket: Socket,
    reply: ActionReply | undefined,
    error?: GameError,
  ): void {
    const resolved = error ?? createError(ErrorCode.UNKNOWN_ERROR);
    if (reply) {
      reply({ ok: false, code: resolved.code, message: resolved.message });
      return;
    }
    this.deps.broadcaster.emitToSocket(socket, SocketEvent.ERROR, resolved);
  }
}
