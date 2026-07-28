// server/src/game/RemiGameStateAdapter.ts
import { ServerGameState } from "../models/ServerGameState";
import { Card } from "../../../shared/AI/card";
import { ValidationBridge } from "../../../shared/validation/validation-bridge";
import logger from "../utils/logger";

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

  validateMelds(playerIndex: number, selectedCards: Card[]): any {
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
      const state = this.gameState as any;
      if (!state.drewFromDiscard || state.discardCardDrawnId === null) return false;

      const playerId = this.getPlayerId(playerIndex);
      const hand = state.getPlayerHand(playerId);
      const cardId = state.discardCardDrawnId;
      const idx = hand.findIndex((c: any) => c.id === cardId);
      if (idx === -1) return false;

      const [card] = hand.splice(idx, 1);
      state.discardPile.push(card);
      state.drewFromDiscard = false;
      state.discardCardDrawnId = null;
      return true;
    }

  skipMeld(playerIndex: number): boolean {
    const result = this.gameState.skipMeld(this.getPlayerId(playerIndex));
    return result.success;
  }

  getPlayerHand(playerIndex: number): Card[] {
    const playerId = this.getPlayerId(playerIndex);
    const handData = this.gameState.ai.getPlayerHand(playerId);

    return handData.map((c: any) => new Card(c.suit, c.value, false, c.id));
  }

  getPlayerMelds(playerIndex: number): Card[][] {
    const playerId = this.getPlayerId(playerIndex);
    const meldsData = this.gameState.ai.getPlayerMelds(playerId);
    logger.debug({ playerIndex, meldCount: meldsData.length });
    return meldsData.map((meld: any[]) =>
      meld.map((c: any) => new Card(c.suit, c.value, false, c.id)),
    );
  }

  hasPlayerOpened(playerIndex: number): boolean {
    const playerId = this.getPlayerId(playerIndex);
    const state = (this.gameState as any).getState?.(playerId);

    const player = state?.players?.find((p: any) => p.id === playerId);
    return player?.hasOpened ?? false;
  }

  getCurrentPlayer(): number {
    // Find index of current playerId in playerOrder
    const currentPlayerId = (this.gameState as any).currentPlayerId;
    if (currentPlayerId) {
      return this.playerOrder.indexOf(currentPlayerId);
    }
    return this.gameState.ai.getCurrentPlayerIndex();
  }

  getPhase(): string {
    return this.gameState.ai.getCurrentPhase();
  }

  getDiscardPile(): Card[] {
    const discardData = this.gameState.ai.getDiscardPile();
    return discardData.map((c: any) => new Card(c.suit, c.value, false, c.id));
  }

  getFinishingCard(): Card | null {
    const fc = this.gameState.ai.getFinishingCard();
    return fc ? new Card(fc.suit, fc.value, false, fc.id) : null;
  }

  hasDrawnFinishingCard(): boolean {
    return (this.gameState as any).finishingCardDrawn ?? false;
  }

  peekDeckCard(): Card | null {
    const pile = (this.gameState as any).drawPile;
    if (!pile || pile.length === 0) return null;
    const top = pile[pile.length - 1];
    return new Card(top.suit, top.value, top.isFaceUp, top.id);
  }

  getState(): any {
    const handSizes = this.playerOrder.map(
      (playerId, idx) => this.getPlayerHand(idx).length,
    );
    return {
      currentPlayer: this.getCurrentPlayer(),
      phase: this.getPhase(),
      topDiscardCard:
        this.getDiscardPile()[this.getDiscardPile().length - 1] || null,
      drawPileSize: this.gameState.ai.getDrawPileSize(),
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
    const state = this.gameState as any;
    if (state && state.phase !== "DISCARD") {
      state.phase = "DISCARD";
      logger.warn({ playerIndex }, "Adapter forced DISCARD phase");
    }
  }

  forceMeldPhase(playerIndex: number): void {
    const state = this.gameState as any;
    if (state && state.phase !== "MELD") {
      state.phase = "MELD";
      logger.warn({ playerIndex }, "Adapter forced MELD phase");
    }
  }

  forceNextTurn(): void {
    const state = this.gameState as any;
    if (!state) return;

    if (typeof state.nextTurn === "function") {
      state.nextTurn();
      logger.warn(
        { playerIndex: state.playerIndex },
        "Adapter forced nextTurn",
      );
    } else if (typeof state.currentPlayerIndex === "number") {
      // Fallback: Manually cycle the player index index with defensive array length constraints
      state.drewFromDiscard = false;
      state.discardCardDrawnId = null;
      const currentIdx = state.currentPlayerIndex;
      const totalPlayers = Array.isArray(state.playerOrder)
        ? state.playerOrder.length
        : 2;

      state.currentPlayerIndex = (currentIdx + 1) % (totalPlayers || 2);
      logger.warn(
        { playerIndex: state.currentPlayerIndex, newIndex: state.currentIdx },
        "Adapter hard-modified currentPlayerIndex",
      );
    }
  }
}
