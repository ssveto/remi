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
  /** Push only the (possibly restarted) deadline, without a state broadcast. */
  publishTurnDeadline(roomId: string): void;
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
    if (!gameState) return;

    const playerId = this.timedPlayerId(roomId);
    if (!playerId) {
      // No timer, no countdown: clear any deadline left from a previous turn.
      gameState.setTurnDeadline(null);
      return;
    }

    this.startClock(roomId, gameState);
  }

  /**
   * Restart the turn clock because the current player did something.
   *
   * The clock measures inactivity, not elapsed turn time: drawing, laying a
   * meld, adding to a meld, reordering the hand and sending chat are all signs
   * the player is at the table. Only full state broadcasts used to re-arm the
   * timer, and those happen at turn boundaries — so a player who was actively
   * playing still got force-discarded mid-turn.
   */
  touchTurnTimer(roomId: string, playerId: string): void {
    const gameState = this.deps.gameStates.get(roomId);
    if (!gameState) return;
    if (gameState.isRoundOver().roundOver) return;

    // Only the player whose clock is running can extend it.
    if (this.timedPlayerId(roomId) !== playerId) return;

    this.startClock(roomId, gameState);
    this.deps.publishTurnDeadline(roomId);
  }

  /**
   * Publish the deadline and schedule the timeout that enforces it.
   *
   * The single place the timeout duration is applied, so the deadline a client
   * renders can never disagree with when the server actually acts.
   */
  private startClock(roomId: string, gameState: ServerGameState): void {
    gameState.setTurnDeadline(Date.now() + GAME_CONFIG.TURN_TIMEOUT);
    this.deps.timers.schedule(
      `turn_timeout_${roomId}`,
      () => this.handleTurnTimeout(roomId),
      GAME_CONFIG.TURN_TIMEOUT,
    );
  }

  /**
   * The player whose turn clock should be running, or null when none should.
   *
   * A clock only applies to a connected human who is actually in control; bots,
   * AI-controlled seats and empty tables have no countdown.
   */
  private timedPlayerId(roomId: string): string | null {
    const gameState = this.deps.gameStates.get(roomId);
    const room = this.deps.roomManager.getRoom(roomId);
    if (!gameState || !room) return null;
    if (room.getHumanConnectedPlayerCount() === 0) return null;

    const currentPlayerId =
      gameState.playerOrderIds[gameState.currentPlayerIndexValue];
    const player = room.getPlayer(currentPlayerId);
    if (!player || player.isBot) return null;
    if (room.shouldAIControlPlayer(currentPlayerId)) return null;

    return currentPlayerId;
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
