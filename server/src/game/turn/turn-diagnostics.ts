import type { ServerGameState } from "../../models/ServerGameState";
import logger from "../../utils/logger";

export interface TurnTimeoutDiagnostic {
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
}

interface TurnProgress {
  round: number;
  consecutiveTimeouts: number;
  lastPlayerId: string;
  version: number;
}

/**
 * Tracks rounds that only advance via forced turn timeouts (a player who is
 * idle or stuck keeps the round limping) and builds the diagnostic payload on
 * each timeout. All fields are cheap scalars — no card arrays are serialized.
 */
export class TurnDiagnostics {
  private readonly progress = new Map<string, TurnProgress>();

  noteTimeout(
    roomId: string,
    playerId: string,
    gameState: ServerGameState,
  ): TurnTimeoutDiagnostic {
    const round = gameState.getCurrentRound();
    const currentVersion = gameState.getVersion();
    const prev = this.progress.get(roomId);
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

    this.progress.set(roomId, {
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

  delete(roomId: string): void {
    this.progress.delete(roomId);
  }

  clear(): void {
    this.progress.clear();
  }
}
