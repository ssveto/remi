import type { ServerGameState } from "../../models/ServerGameState";

export interface GameContextResult {
  playerId: string | null;
  gameState: ServerGameState | null;
}
