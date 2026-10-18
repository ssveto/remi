// shared/AI/iremi-game.ts
import { Card } from "./card";
import type { GameStateSnapshot } from "./game-event";
import type { GamePhase } from "../types/game-state.types";

export interface IRemiGame {
  // Draw phase
  drawCard(playerIndex: number): boolean;
  drawFromDiscard(playerIndex: number): boolean;
  undoLastDrawFromDiscard(playerIndex: number): boolean;
  takeFinishingCard?(playerIndex: number): boolean; // optional if not always used

  // Meld phase
  layDownMelds(playerIndex: number, melds: Card[][]): boolean;
  addCardToMeld(
    playerIndex: number,
    card: Card,
    meldOwner: number,
    meldIndex: number,
  ): boolean;
  skipMeld?(playerIndex: number): boolean;

  // Discard phase
  discardCard(playerIndex: number, card: Card): boolean;

  // State queries (used by AIPlayer)
  getPlayerHand(playerIndex: number): Card[];
  getPlayerMelds(playerIndex: number): Card[][];
  hasPlayerOpened(playerIndex: number): boolean;
  getCurrentPlayer(): number;
  getPhase(): GamePhase;
  getDiscardPile(): Card[];
  getFinishingCard(): Card | null;
  hasDrawnFinishingCard(): boolean;
  getState(): GameStateSnapshot;
  checkGameOver(): boolean;

  // --- EMERGENCY RECOVERY METHODS ---
  /** Overrides internal state logic to forcefully advance the phase to 'DISCARD' */
  forceDiscardPhase?(playerIndex: number): void;
  /** Overrides internal turn counters to jump directly to the next player's turn */
  forceNextTurn?(reason?: string): void;

  /** Overrides internal state to force the phase to 'MELD' (recovery) */
  forceMeldPhase?(playerIndex: number): void;

  peekDeckCard?(): Card | null;

  /** True while a discarded joker forces one more (bonus) discard this turn. */
  hasPendingJokerBonus?(): boolean;

  // Prediction ("guess the round")
  isPredictionWindowOpen?(): boolean;
  isPredictionEnabled?(): boolean;
  hasPredicted?(playerIndex: number): boolean;
  registerPrediction?(playerIndex: number): boolean;
  skipPrediction?(playerIndex: number): void;
  getPredictionStreak?(playerIndex: number): number;

  validateMelds(
    playerIndex: number,
    selectedCards: Card[],
  ): {
    validMelds: Card[][];
    invalidCards: Card[];
    totalScore: number;
    meldScores: number[];
    meetsOpenRequirement: boolean;
    minimumNeeded: number;
    hasOpened: boolean;
  };
}
