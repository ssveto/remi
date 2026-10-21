// server/src/game/RemiGameStateAdapter.ts
import { ServerGameState } from "../models/ServerGameState";
import { Card } from "../../../shared/AI/card";
import type { CardData } from "../../../shared/types/card-data.types";
import { ValidationBridge } from "../../../shared/validation/validation-bridge";
import { GamePhase } from "../../../shared";
import type { GameStateSnapshot } from "../../../shared/AI/game-event";
import logger from "../utils/logger";

/** Shape returned by {@link RemiGameStateAdapter.validateMelds}. */
export interface MeldValidationView {
  validMelds: Card[][];
  invalidCards: Card[];
  totalScore: number;
  meldScores: number[];
  meetsOpenRequirement: boolean;
  minimumNeeded: number;
  hasOpened: boolean;
}

/**
 * Adapter that makes ServerGameState look like the shared Remi class.
 * Implements all methods needed by ServerAIManager and AIPlayer.
 */
export class RemiGameStateAdapter {
  constructor(
    private gameState: ServerGameState,
    private playerOrder: string[], // index → playerId
  ) {}

  private getPlayerId(index: number): string {
    const id = this.playerOrder[index];
    return id;
  }

  validateMelds(
    playerIndex: number,
    selectedCards: Card[],
  ): MeldValidationView {
    const hasOpened = this.hasPlayerOpened(playerIndex);
    // Use the shared validation bridge
    const result = ValidationBridge.validateMelds(selectedCards, hasOpened, 51);
    return {
      validMelds: result.validMelds as Card[][],
      invalidCards: result.invalidCards as Card[],
      totalScore: result.totalScore,
      meldScores: result.meldScores as number[], // explicit cast if needed
      meetsOpenRequirement: result.meetsOpenRequirement,
      minimumNeeded: result.minimumNeeded,
      hasOpened,
    };
  }

  // ========== Mutations (called by ServerAIManager) ==========
  drawCard(playerIndex: number): boolean {
    const playerId = this.getPlayerId(playerIndex);
    const beforeSize = this.getPlayerHand(playerIndex).length;
    const result = this.gameState.drawCard(playerId);
    const afterSize = this.getPlayerHand(playerIndex).length;
    logger.debug(
      { playerIndex, success: result.success, beforeSize, afterSize },
      "Adapter drawCard",
    );
    return result.success;
  }

  drawFromDiscard(playerIndex: number): boolean {
    return this.gameState.drawFromDiscard(this.getPlayerId(playerIndex))
      .success;
  }

  takeFinishingCard(playerIndex: number): boolean {
    return this.gameState.takeFinishingCard(this.getPlayerId(playerIndex))
      .success;
  }

  layDownMelds(playerIndex: number, melds: Card[][]): boolean {
    const meldIds = melds.map((meld) => meld.map((card) => card.id));
    const result = this.gameState.layMelds(
      this.getPlayerId(playerIndex),
      meldIds,
    );
    return result.success;
  }

  addCardToMeld(
    playerIndex: number,
    card: Card,
    meldOwnerIndex: number,
    meldIndex: number,
  ): boolean {
    return this.gameState.addToMeld(
      this.getPlayerId(playerIndex),
      card.id,
      this.getPlayerId(meldOwnerIndex),
      meldIndex,
    ).success;
  }

  discardCard(playerIndex: number, card: Card): boolean {
    const playerId = this.getPlayerId(playerIndex);

    logger.debug({ playerIndex, cardId: card.id });
    const result = this.gameState.discardCard(playerId, card.id);
    return result.success;
  }

  undoLastDrawFromDiscard(playerIndex: number): boolean {
    // Delegate to the authoritative undo. It restores hand/melds/discard from
    // the pre-draw snapshot and draws a replacement from the deck; the previous
    // re-implementation only pushed the drawn card back and left the player a
    // card short, so the two could silently drift.
    return this.gameState.undoSpecialDraw(this.getPlayerId(playerIndex))
      .success;
  }

  skipMeld(playerIndex: number): boolean {
    const result = this.gameState.skipMeld(this.getPlayerId(playerIndex));
    return result.success;
  }

  getPlayerHand(playerIndex: number): Card[] {
    const playerId = this.getPlayerId(playerIndex);
    const handData = this.gameState.ai.getPlayerHand(playerId);

    return handData.map(
      (c: CardData) => new Card(c.suit, c.value, false, c.id),
    );
  }

  getPlayerMelds(playerIndex: number): Card[][] {
    const playerId = this.getPlayerId(playerIndex);
    const meldsData = this.gameState.ai.getPlayerMelds(playerId);
    logger.debug({ playerIndex, meldCount: meldsData.length });
    return meldsData.map((meld: CardData[]) =>
      meld.map((c: CardData) => new Card(c.suit, c.value, false, c.id)),
    );
  }

  hasPlayerOpened(playerIndex: number): boolean {
    const playerId = this.getPlayerId(playerIndex);
    const state = this.gameState.getState(playerId);

    const player = state.players.find((p) => p.id === playerId);
    return player?.hasOpened ?? false;
  }

  getCurrentPlayer(): number {
    // The authoritative turn index lives on ServerGameState; read it directly
    // instead of probing for a non-existent `currentPlayerId` field.
    return this.gameState.ai.getCurrentPlayerIndex();
  }

  getPhase(): GamePhase {
    return this.gameState.ai.getCurrentPhase();
  }

  getDiscardPile(): Card[] {
    const discardData = this.gameState.ai.getDiscardPile();
    return discardData.map(
      (c: CardData) => new Card(c.suit, c.value, false, c.id),
    );
  }

  getFinishingCard(): Card | null {
    const fc = this.gameState.ai.getFinishingCard();
    return fc ? new Card(fc.suit, fc.value, false, fc.id) : null;
  }

  hasDrawnFinishingCard(): boolean {
    return this.gameState.ai.hasDrawnFinishingCard();
  }

  peekDeckCard(): Card | null {
    const top = this.gameState.ai.peekDeckCard();
    return top ? new Card(top.suit, top.value, top.isFaceUp, top.id) : null;
  }

  hasPendingJokerBonus(): boolean {
    return this.gameState.ai.jokerDiscardPending();
  }

  // Prediction ("guess the round") — bots use the same window as humans.
  isPredictionWindowOpen(): boolean {
    return this.gameState.isPredictionWindowOpen();
  }

  hasPredicted(playerIndex: number): boolean {
    return this.gameState.hasPredicted(this.getPlayerId(playerIndex));
  }

  registerPrediction(playerIndex: number): boolean {
    return this.gameState.registerPrediction(this.getPlayerId(playerIndex))
      .success;
  }

  skipPrediction(playerIndex: number): void {
    this.gameState.skipPrediction(this.getPlayerId(playerIndex));
  }

  getState(): GameStateSnapshot {
    const handSizes = this.playerOrder.map(
      (playerId, idx) => this.getPlayerHand(idx).length,
    );
    return {
      currentPlayer: this.getCurrentPlayer(),
      phase: this.getPhase(),
      topDiscardCard:
        this.getDiscardPile()[this.getDiscardPile().length - 1] || null,
      drawPileSize: this.gameState.ai.getDrawPileSize(),
      discardPileSize: this.getDiscardPile().length,
      playersHaveOpened: this.playerOrder.map((_, idx) =>
        this.hasPlayerOpened(idx),
      ),
      handSizes: handSizes, // ✅ added
      numPlayers: this.playerOrder.length, // ✅ added
      turnNumber: this.gameState.ai.getTurnNumber(),
    };
  }

  checkGameOver(): boolean {
    const result = this.gameState.isRoundOver();
    return result?.roundOver ?? false;
  }

  // Optional but helpful: expose winner detection
  getRoundWinner(): string | undefined {
    const result = this.gameState.isRoundOver();
    return result?.winner;
  }

  forceDiscardPhase(playerIndex: number): void {
    if (this.gameState.ai.getCurrentPhase() !== GamePhase.DISCARD) {
      this.gameState.ai.forcePhase(GamePhase.DISCARD);
      logger.warn({ playerIndex }, "Adapter forced DISCARD phase");
    }
  }

  forceMeldPhase(playerIndex: number): void {
    if (this.gameState.ai.getCurrentPhase() !== GamePhase.MELD) {
      this.gameState.ai.forcePhase(GamePhase.MELD);
      logger.warn({ playerIndex }, "Adapter forced MELD phase");
    }
  }

  forceNextTurn(reason?: string): void {
    logger.warn({ reason: reason ?? "unspecified" }, "Adapter forced nextTurn");
    this.gameState.ai.forceNextTurn();
  }
}
