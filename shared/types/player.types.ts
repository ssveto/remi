// shared/types/player.types.ts
/**
 * Player and room type definitions.
 *
 * THIS IS THE SINGLE SOURCE OF TRUTH FOR PLAYER/ROOM TYPES.
 */

export interface PlayerScoreEntry {
  playerId: string;
  playerName: string;
  score: number;
}

export interface MatchHistoryEntry {
  matchId: string;
  playedAt: string; // ISO
  rounds: number;
  winnerDisplayName: string;
  gameLengthSeconds: number | null;
  totalTurns: number | null;
  participants: Array<{
    displayName: string;
    finalScore: number;
    position: number;
  }>;
}

export interface PersistMatchParticipantInput {
  externalPlayerId: string;
  displayName: string;
  finalScore: number;
  accountId?: string; // present = authed, FK will be set
}
