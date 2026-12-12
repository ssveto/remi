import type { Socket } from "socket.io";
import { ErrorCode, SocketEvent, createError } from "../../../../shared";
import type {
  RoundEndedData,
  RoundStartedData,
  StartNewRoundRequest,
} from "../../../../shared/types/socket-events";
import type { RoomManager } from "../../room-manager";
import type { ServerGameState } from "../../models/ServerGameState";
import type { Room } from "../../models/Room";
import type { ServerAIManager } from "../ServerAIManager";
import type { SocketRegistry } from "../socket/socket-registry";
import type { GameBroadcaster } from "../broadcast/game-broadcaster";
import type { TimerRegistry } from "../turn/timer-registry";
import { recordMatch } from "../../db/match.repository";
import type { PersistMatchParticipantInput } from "@shared/types/player.types";
import logger from "../../utils/logger";

const ROUND_END_DELAY_MS = 500;
const ROUND_START_DELAY_MS = 3000;

export interface RoundHandlerDeps {
  roomManager: RoomManager;
  gameStates: Map<string, ServerGameState>;
  aiManagers: Map<string, ServerAIManager>;
  sockets: SocketRegistry;
  broadcaster: GameBroadcaster;
  timers: TimerRegistry;
  sendError(socket: Socket, errorCode: ErrorCode, details?: string): void;
  broadcastGameState(roomId: string): void;
  checkAndRunAITurn(roomId: string): void;
}

/**
 * Round lifecycle: scoring broadcast, game-over persistence, and the delayed
 * transition into the next round.
 */
export class RoundHandlers {
  constructor(private readonly deps: RoundHandlerDeps) {}

  handleRoundEnd(
    roomId: string,
    winnerId: string,
    usedFinishingCard: boolean,
    openedAndFinished: boolean,
  ): void {
    const { broadcaster, timers } = this.deps;
    const gameState = this.deps.gameStates.get(roomId);
    if (!gameState) return;

    const room = this.deps.roomManager.getRoom(roomId);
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
        name: gameState.getPlayerName(winnerId) || "Nepoznat",
      },
      roundScores: Array.from(roundScores.entries()).map(
        ([playerId, score]) => ({
          playerId,
          playerName: gameState.getPlayerName(playerId) || "Nepoznat",
          score,
        }),
      ),
      cumulativeScores: Array.from(cumulativeScores.entries()).map(
        ([playerId, score]) => ({
          playerId,
          playerName: gameState.getPlayerName(playerId) || "Nepoznat",
          score,
        }),
      ),
    };

    broadcaster.emitToRoom(roomId, SocketEvent.ROUND_ENDED, roundEndData);

    if (isFinalRound) {
      // Final round - game over
      logger.info({ roomId }, "Final round completed! Game over for this room");

      // Wait a bit before showing final results
      timers.schedule(
        `roundEnd:${roomId}`,
        () => {
          const stats = gameState.getGameStats(winnerId);
          void this.persistMatch(stats, room).catch((err) =>
            logger.error({ err, roomId }, "persistMatch failed"),
          );

          broadcaster.emitToRoom(roomId, SocketEvent.GAME_OVER, stats);

          // Clean up game state
          this.deps.gameStates.delete(roomId);
          this.deps.aiManagers.delete(roomId);
          room.hasStarted = false;

          // The room is joinable again — `hasStarted` gates both joining and
          // the public list, and this is the only place it flips back. Push
          // both so a lobby that is open elsewhere ("Igraj opet" from another
          // player, or someone browsing rooms) sees the room reappear instead
          // of waiting for an unrelated membership change.
          broadcaster.broadcastRoomUpdate(roomId);
          broadcaster.broadcastPublicRooms();
          // A rematch reuses this roomId, so the cached hand signatures from
          // the finished match must not suppress the new game's first hand
          // broadcast.
          broadcaster.clearRoom(roomId);
        },
        ROUND_END_DELAY_MS,
      );
    } else {
      // Not final round - start next round after delay
      logger.info(
        { currentRound },
        "Round completed, starting next round in 5 seconds...",
      );

      timers.schedule(
        `roundEnd:${roomId}`,
        () => {
          this.startNewRound(roomId);
        },
        ROUND_START_DELAY_MS,
      );
    }
  }

  /**
   * Start a new round in the same room
   */
  startNewRound(roomId: string): void {
    const { broadcaster, timers } = this.deps;
    const gameState = this.deps.gameStates.get(roomId);
    if (!gameState) {
      logger.error(
        { roomId },
        "startNewRound: no gameState — clients stranded",
      );
      timers.clear(`roundEnd:${roomId}`);
      broadcaster.emitToRoom(
        roomId,
        SocketEvent.ERROR,
        createError(
          ErrorCode.GAME_NOT_STARTED,
          "Runda nije mogla početi — ponovo pokreni sobu",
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

      broadcaster.emitToRoom(
        roomId,
        SocketEvent.ROUND_STARTED,
        roundStartedData,
      );

      logger.info(
        { round: gameState.getCurrentRound(), roomId },
        "Round started in room",
      );

      // Broadcast updated game state
      this.deps.broadcastGameState(roomId);
      this.deps.checkAndRunAITurn(roomId);
    } catch (error) {
      logger.error({ error }, "Error starting new round");
      broadcaster.emitToRoom(
        roomId,
        SocketEvent.ERROR,
        createError(
          ErrorCode.INTERNAL_SERVER_ERROR,
          "Nova runda nije mogla početi",
        ),
      );
    }
  }

  /**
   * Handle request to start new round (host only)
   */
  handleStartNewRound(socket: Socket, _data?: StartNewRoundRequest): void {
    const playerId = this.deps.sockets.getPlayerId(socket.id);
    if (!playerId) {
      this.deps.broadcaster.emitToSocket(
        socket,
        SocketEvent.ERROR,
        createError(ErrorCode.PLAYER_NOT_FOUND),
      );
      return;
    }

    // The room comes from the authenticated socket, never from the payload.
    const roomId = this.deps.roomManager.getRoomIdForPlayer(playerId);
    if (!roomId) {
      this.deps.broadcaster.emitToSocket(
        socket,
        SocketEvent.ERROR,
        createError(ErrorCode.ROOM_NOT_FOUND),
      );
      return;
    }

    const room = this.deps.roomManager.getRoom(roomId);
    if (!room) {
      this.deps.broadcaster.emitToSocket(
        socket,
        SocketEvent.ERROR,
        createError(ErrorCode.ROOM_NOT_FOUND),
      );
      return;
    }

    // Only host can start new round
    if (!room.isHost(playerId)) {
      this.deps.broadcaster.emitToSocket(
        socket,
        SocketEvent.ERROR,
        createError(ErrorCode.NOT_HOST),
      );
      return;
    }

    // Check if game has started
    if (!room.hasStarted) {
      this.deps.broadcaster.emitToSocket(
        socket,
        SocketEvent.ERROR,
        createError(ErrorCode.GAME_NOT_STARTED),
      );
      return;
    }
    const gameState = this.deps.gameStates.get(roomId);
    if (!gameState) {
      this.deps.broadcaster.emitToSocket(
        socket,
        SocketEvent.ERROR,
        createError(ErrorCode.INVALID_GAME_STATE),
      );
      return;
    }
    if (!gameState.isRoundOver().roundOver) {
      this.deps.broadcaster.emitToSocket(
        socket,
        SocketEvent.ERROR,
        createError(ErrorCode.INVALID_GAME_STATE),
      );
      return;
    }
    this.deps.timers.clear(`roundEnd:${roomId}`);
    this.startNewRound(roomId);
  }

  private async persistMatch(
    stats: ReturnType<ServerGameState["getGameStats"]>,
    room: Room,
  ): Promise<void> {
    // 1. Guard: Check if at least one authenticated human player participated
    const hasAuthenticatedHuman = room.players.some(
      (p) => !p.isBot && p.accountId != null,
    );

    // If the match was played purely by guests and/or bots, don't record it to
    // DB/leaderboards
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
}
