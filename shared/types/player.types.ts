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
