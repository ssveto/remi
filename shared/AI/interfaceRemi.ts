// shared/AI/iremi-game.ts
import { Card } from "./card";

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
  getPhase(): string;
  getDiscardPile(): Card[];
  getFinishingCard(): Card | null;
  hasDrawnFinishingCard(): boolean;
  getState(): any; // or a more specific type
  checkGameOver(): boolean;


  // --- EMERGENCY RECOVERY METHODS ---
  /** Overrides internal state logic to forcefully advance the phase to 'DISCARD' */
  forceDiscardPhase?(playerIndex: number): void;
  /** Overrides internal turn counters to jump directly to the next player's turn */
  forceNextTurn?(): void;

  /** Overrides internal state to force the phase to 'MELD' (recovery) */
  forceMeldPhase?(playerIndex: number): void;

  peekDeckCard?(): Card | null;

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
