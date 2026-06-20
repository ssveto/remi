// shared/types/game-state.types.ts
/**
 * Game state type definitions.
 *
 * THIS IS THE SINGLE SOURCE OF TRUTH FOR GAME STATE TYPES.
 */

import type { Card } from "../AI/card"; // Use Card class type

/**
 * Game phases that control what actions are valid.
 * Using const object + type for better compatibility with serialization.
 */
export const GamePhase = {
  DRAW: "DRAW",
  MELD: "MELD",
  DISCARD: "DISCARD",
  GAME_OVER: "GAME_OVER",
} as const;

export type GamePhase = (typeof GamePhase)[keyof typeof GamePhase];

/**
 * Meld validation result
 */
export interface MeldValidationResult {
  isValid: boolean;
  error?: string;

  // Input
  selectedCards: Card[];

  // Analysis
  validMelds: Card[][]; // Groups of cards that form valid melds
  invalidCards: Card[]; // Cards that don't fit in any meld

  // Scoring
  totalScore: number;
  meldScores: number[]; // Score for each valid meld

  // Requirements
  meetsOpenRequirement: boolean; // Can player lay these melds?
  minimumNeeded: number; // How many more points needed to open (if not opened)
  hasOpened: boolean; // Has this player already opened?
}
