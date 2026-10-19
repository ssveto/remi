import type { Socket } from "socket.io";
import {
  ErrorCode,
  MyHandUpdatePayload,
  SocketEvent,
  createError,
} from "../../../../shared";
import type {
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

export interface ActionHandlerDeps {
  roomManager: RoomManager;
  gameStates: Map<string, ServerGameState>;
  aiManagers: Map<string, ServerAIManager>;
  sockets: SocketRegistry;
  broadcaster: GameBroadcaster;
  getGameContext(socket: Socket, roomId: string): GameContextResult;
  broadcastGameState(roomId: string): void;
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
 * Bodies are a 1:1 move from the former GameServer methods.
 */
export class ActionHandlers {
  constructor(private readonly deps: ActionHandlerDeps) {}

  handleDrawCard(socket: Socket, data: DrawCardRequest): void {
    const { playerId, gameState } = this.deps.getGameContext(
      socket,
      data.roomId,
    );
    if (!playerId || !gameState) return;

    const result = gameState.drawCard(playerId);

    if (!result.success) {
      this.deps.broadcaster.emitToSocket(
        socket,
        SocketEvent.ERROR,
        result.error ?? createError(ErrorCode.UNKNOWN_ERROR),
      );
      return;
    }

    this.deps.broadcastGameState(data.roomId);
    const aiManager = this.deps.aiManagers.get(data.roomId);
    if (aiManager) {
      const actorIndex = gameState.playerOrderIds.indexOf(playerId);
      aiManager.notifyOpponentAction(actorIndex, "draw_deck");
    }
  }

  handleDrawFromDiscard(socket: Socket, data: DrawCardRequest): void {
    const { playerId, gameState } = this.deps.getGameContext(
      socket,
      data.roomId,
    );
    if (!playerId || !gameState) return;

    const result = gameState.drawFromDiscard(playerId);

    if (!result.success) {
      this.deps.broadcaster.emitToSocket(
        socket,
        SocketEvent.ERROR,
        result.error ?? createError(ErrorCode.UNKNOWN_ERROR),
      );
      return;
    }

    this.deps.broadcastGameState(data.roomId);
    const aiManager = this.deps.aiManagers.get(data.roomId);
    if (aiManager) {
      const actorIndex = gameState.playerOrderIds.indexOf(playerId);
      aiManager.notifyOpponentAction(actorIndex, "pick_discard", result.card);
    }
  }

  handleTakeFinishingCard(socket: Socket, data: DrawCardRequest): void {
    const { playerId, gameState } = this.deps.getGameContext(
      socket,
      data.roomId,
    );
    if (!playerId || !gameState) return;

    const result = gameState.takeFinishingCard(playerId);

    if (!result.success) {
      this.deps.broadcaster.emitToSocket(
        socket,
        SocketEvent.ERROR,
        result.error ?? createError(ErrorCode.UNKNOWN_ERROR),
      );
      return;
    }

    this.deps.broadcastGameState(data.roomId);
  }

  handleDiscardCard(socket: Socket, data: DiscardCardRequest): void {
    const { playerId, gameState } = this.deps.getGameContext(
      socket,
      data.roomId,
    );
    if (!playerId || !gameState) return;

    const result = gameState.discardCard(playerId, data.cardId);

    if (!result.success) {
      this.deps.broadcaster.emitToSocket(
        socket,
        SocketEvent.ERROR,
        result.error ?? createError(ErrorCode.UNKNOWN_ERROR),
      );
      return;
    }

    const aiManager = this.deps.aiManagers.get(data.roomId);
    if (aiManager) {
      const actorIndex = gameState.playerOrderIds.indexOf(playerId);
      aiManager.notifyOpponentAction(actorIndex, "discard", result.card);
    }

    // Check if predictions were just revealed (all first turns complete)
    if (gameState.isPredictionRevealed()) {
      this.deps.broadcaster.emitToRoom(
        data.roomId,
        SocketEvent.PREDICTION_REVEAL,
        gameState.getPredictionRevealData(),
      );
    }

    // Check for round end (not necessarily game end)
    if (result.roundOver && result.winner) {
      this.deps.broadcastGameState(data.roomId);
      this.deps.handleRoundEnd(
        data.roomId,
        result.winner,
        result.usedFinishingCard ?? false,
        result.openedAndFinished ?? false,
      );

      return;
    }

    this.deps.broadcastGameState(data.roomId);
    // Don't advance AI turn if a joker bonus discard is pending
    if (!result.jokerDiscardBonus) {
      this.deps.checkAndRunAITurn(data.roomId);
    }
  }

  handleUndoSpecialDraw(socket: Socket, data: { roomId: string }): void {
    const { playerId, gameState } = this.deps.getGameContext(
      socket,
      data.roomId,
    );
    if (!playerId || !gameState) return;

    const result = gameState.undoSpecialDraw(playerId);

    if (!result.success) {
      this.deps.broadcaster.emitToSocket(
        socket,
        SocketEvent.ERROR,
        result.error ?? createError(ErrorCode.UNKNOWN_ERROR),
      );
      return;
    }

    this.deps.broadcaster.emitToSocket(socket, SocketEvent.UNDO_CONFIRMED, {
      type:
        result.undoType === "DISCARD" ? "DRAW_FROM_DISCARD" : "FINISHING_CARD",
    });
    this.deps.broadcastGameState(data.roomId);
  }

  handleLayMelds(socket: Socket, data: LayMeldsRequest): void {
    if (
      !data ||
      typeof data.roomId !== "string" ||
      !Array.isArray(data.melds) ||
      !data.melds.every(
        (m) => Array.isArray(m) && m.every((c) => typeof c === "string"),
      )
    ) {
      this.deps.broadcaster.emitToSocket(
        socket,
        SocketEvent.ERROR,
        createError(
          ErrorCode.INVALID_INPUT,
          "melds must be an array of card-id arrays",
        ),
      );
      return;
    }

    const { playerId, gameState } = this.deps.getGameContext(
      socket,
      data.roomId,
    );
    if (!playerId || !gameState) return;

    const wasOpened = gameState.hasPlayerOpened(playerId);
    const result = gameState.layMelds(playerId, data.melds);

    if (!result.success) {
      this.deps.broadcaster.emitToSocket(
        socket,
        SocketEvent.ERROR,
        result.error ?? createError(ErrorCode.UNKNOWN_ERROR),
      );
      return;
    }

    this.deps.broadcastGameState(data.roomId);

    const aiManager = this.deps.aiManagers.get(data.roomId);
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

  handleSkipMeld(socket: Socket, data: { roomId: string }): void {
    const { playerId, gameState } = this.deps.getGameContext(
      socket,
      data.roomId,
    );
    if (!playerId || !gameState) return;

    const result = gameState.skipMeld(playerId);

    if (!result.success) {
      this.deps.broadcaster.emitToSocket(
        socket,
        SocketEvent.ERROR,
        result.error ?? createError(ErrorCode.UNKNOWN_ERROR),
      );
      return;
    }

    this.deps.broadcaster.emitToRoom(
      data.roomId,
      SocketEvent.MELD_PHASE_SKIPPED,
      { playerId },
    );

    this.deps.broadcastGameState(data.roomId);
  }

  handleAddToMeld(socket: Socket, data: AddToMeldRequest): void {
    if (
      !data ||
      typeof data.roomId !== "string" ||
      typeof data.cardId !== "string" ||
      typeof data.meldOwner !== "string" ||
      !Number.isInteger(data.meldIndex) ||
      data.meldIndex < 0
    ) {
      this.deps.broadcaster.emitToSocket(
        socket,
        SocketEvent.ERROR,
        createError(ErrorCode.INVALID_INPUT, "invalid addToMeld payload"),
      );
      return;
    }

    const { playerId, gameState } = this.deps.getGameContext(
      socket,
      data.roomId,
    );
    if (!playerId || !gameState) return;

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
          reason: result.error,
        },
        "❌ AddToMeld operation rejected",
      );
      this.deps.broadcaster.emitToSocket(
        socket,
        SocketEvent.ERROR,
        result.error ?? createError(ErrorCode.UNKNOWN_ERROR),
      );
      return;
    }
    logger.debug(
      {
        roomId: data.roomId,
        playerId,
        cardId: data.cardId,
      },
      "State mutated: Card successfully appended to meld",
    );

    this.deps.broadcastGameState(data.roomId);
  }

  handleReorderHand(socket: Socket, data: ReorderHandRequest): void {
    if (
      !data ||
      typeof data.roomId !== "string" ||
      !Number.isInteger(data.fromIndex) ||
      !Number.isInteger(data.toIndex)
    ) {
      this.deps.broadcaster.emitToSocket(
        socket,
        SocketEvent.ERROR,
        createError(ErrorCode.INVALID_INPUT, "invalid reorderHand payload"),
      );
      return;
    }

    const { playerId, gameState } = this.deps.getGameContext(
      socket,
      data.roomId,
    );
    if (!playerId || !gameState) return;

    gameState.reorderHand(playerId, data.fromIndex, data.toIndex);

    // Reordering only changes this player's hand order, so send a hand-only
    // update instead of rebuilding and serializing the whole public state.
    const priv = gameState.getPrivateState(playerId);
    this.deps.broadcaster.emitToSocket(socket, SocketEvent.MY_HAND_UPDATE, {
      myHand: priv.myHand,
      drewFinishingCard: priv.drewFinishingCard,
      version: gameState.getVersion(),
    } satisfies MyHandUpdatePayload);
  }

  handleChatMessage(socket: Socket, data: ChatMessageRequest): void {
    const playerId = this.deps.sockets.getPlayerId(socket.id);
    if (!playerId) return;

    const room = this.deps.roomManager.getRoom(data.roomId);
    if (!room) return;

    const player = room.getPlayer(playerId);
    if (!player) return;

    const message = sanitizeChatMessage(data.message);
    if (!message) return; // reject empty/whitespace-only messages

    this.deps.broadcaster.emitToRoom(data.roomId, SocketEvent.CHAT_MESSAGE, {
      playerId,
      playerName: player.name,
      message,
      timestamp: Date.now(),
    });
  }
}
