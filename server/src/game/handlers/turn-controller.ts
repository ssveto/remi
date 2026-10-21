import type { RoomManager } from "../../room-manager";
import type { ServerGameState } from "../../models/ServerGameState";
import type { TimerRegistry } from "../turn/timer-registry";
import type { TurnDiagnostics } from "../turn/turn-diagnostics";
import { GAME_CONFIG } from "../../../../shared";
import logger from "../../utils/logger";

const STUCK_TURN_TIMEOUT_THRESHOLD = 3;

export interface TurnControllerDeps {
  gameStates: Map<string, ServerGameState>;
  roomManager: RoomManager;
  timers: TimerRegistry;
  turnDiagnostics: TurnDiagnostics;
  runAITurn(roomId: string): void;
  broadcastGameState(roomId: string): void;
  handleRoundEnd(
    roomId: string,
    winnerId: string,
    usedFinishingCard: boolean,
    openedAndFinished: boolean,
  ): void;
}

/**
 * Turn progression: AI takeover, timeout arming, and forced discard on timeout.
 */
export class TurnController {
  constructor(private readonly deps: TurnControllerDeps) {}

  /**
   * Look up the active player and kick off AI execution if they are a bot.
   */
  checkAndRunAITurn(roomId: string): void {
    const gameState = this.deps.gameStates.get(roomId);
    if (!gameState) return;

    const room = this.deps.roomManager.getRoom(roomId);
    if (!room) return;
    if (room.getHumanConnectedPlayerCount() === 0) {
      logger.info({ roomId }, "[BOT] No humans connected, pausing AI loop");
      return;
    }

    const currentPlayerId =
      gameState.playerOrderIds[gameState.currentPlayerIndexValue];
    const currentPlayer = room.getPlayer(currentPlayerId);

    if (currentPlayer && room.shouldAIControlPlayer(currentPlayer.id)) {
      this.deps.runAITurn(roomId);
    }
  }

  /**
   * Arm the turn deadline for the current player, if one applies.
   *
   * This also publishes the deadline to the client (via the game state) so the
   * UI can count down. It must run *before* the state broadcast that starts the
   * turn, otherwise the countdown would be one broadcast behind.
   */
  armTurnTimer(roomId: string): void {
    // Always cancel any previously-armed turn timer first. This method
    // early-returns for bots / AI-controlled turns; without clearing here a
    // stale timer from a previous human turn would keep firing for the wrong
    // player (a turn-timeout loop with no progress). See the Oct 6 incidents.
    this.deps.timers.clear(`turn_timeout_${roomId}`);

    const gameState = this.deps.gameStates.get(roomId);
    const room = this.deps.roomManager.getRoom(roomId);
    if (!gameState || !room) return;

    // No timer, no countdown: clear any deadline left from a previous turn.
    const clearDeadline = (): void => gameState.setTurnDeadline(null);

    if (room.getHumanConnectedPlayerCount() === 0) {
      clearDeadline();
      return;
    }
    const currentPlayerId =
      gameState.playerOrderIds[gameState.currentPlayerIndexValue];
    const player = room.getPlayer(currentPlayerId);
    if (!player || player.isBot) {
      clearDeadline();
      return;
    }
    if (room.shouldAIControlPlayer(currentPlayerId)) {
      clearDeadline();
      return;
    }

    const deadline = Date.now() + GAME_CONFIG.TURN_TIMEOUT;
    gameState.setTurnDeadline(deadline);

    this.deps.timers.schedule(
      `turn_timeout_${roomId}`,
      () => this.handleTurnTimeout(roomId),
      GAME_CONFIG.TURN_TIMEOUT,
    );
  }

  handleTurnTimeout(roomId: string): void {
    const gameState = this.deps.gameStates.get(roomId);
    const room = this.deps.roomManager.getRoom(roomId);
    if (!gameState || !room) return;
    if (gameState.isRoundOver().roundOver) return;

    const currentPlayerId =
      gameState.playerOrderIds[gameState.currentPlayerIndexValue];
    if (room.shouldAIControlPlayer(currentPlayerId)) {
      this.checkAndRunAITurn(roomId);
      return;
    }

    const diagnostic = this.deps.turnDiagnostics.noteTimeout(
      roomId,
      currentPlayerId,
      gameState,
    );
    if (diagnostic.consecutiveTimeouts >= STUCK_TURN_TIMEOUT_THRESHOLD) {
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
      gameState.setTurnDeadline(null);
      this.deps.broadcastGameState(roomId);
      this.deps.handleRoundEnd(
        roomId,
        result.winner,
        result.usedFinishingCard ?? false,
        result.openedAndFinished ?? false,
      );
      return;
    }
    this.deps.broadcastGameState(roomId);
    this.checkAndRunAITurn(roomId);
  }
}
