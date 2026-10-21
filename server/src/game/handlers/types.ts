import type { GameError } from "../../../../shared";
import type { ServerGameState } from "../../models/ServerGameState";

export interface GameContextResult {
  playerId: string | null;
  gameState: ServerGameState | null;
  /** The room the player is actually sitting at, derived from the socket. */
  roomId?: string;
  /**
   * Why the context could not be resolved. Returned instead of emitted so the
   * caller can decide between an ack and a standalone ERROR event.
   */
  error?: GameError;
}
