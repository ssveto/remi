// client/managers/state-sync.ts
import type {
  GameStateUpdate,
  PlayerState,
} from "../../shared/types/socket-events";
import type { CardData } from "../../shared/types/card.types";

import { Card } from "../lib/card";
import { CardValue } from "../lib/common";

/**
 * Manages synchronization between server game state and client visuals
 * Converts server data to client objects and vice versa
 */
export class StateSync {
  /**
   * Convert server CardData to client Card instance
   */

  static serverCardToClient(serverCard: CardData): Card {
    return new Card(
      serverCard.suit,
      serverCard.value as CardValue,
      serverCard.isFaceUp,
      serverCard.id,
    );
  }
  /**
   * Convert client Card to server CardData
   */
  static clientCardToServer(clientCard: Card): CardData {
    const id = clientCard.serverId || clientCard.id;
    return {
      id,
      suit: clientCard.suit,
      value: clientCard.value,
      isFaceUp: clientCard.isFaceUp,
    };
  }

  /**
   * Convert array of server cards to client cards
   */
  static serverCardsToClient(serverCards: CardData[]): Card[] {
    return serverCards.map((card) => this.serverCardToClient(card));
  }

  /**
   * Convert array of client cards to server cards
   */
  static clientCardsToServer(clientCards: Card[]): CardData[] {
    return clientCards.map((card) => this.clientCardToServer(card));
  }

  /**
   * Extract card IDs from client cards
   */
  static getCardIds(cards: Card[]): string[] {
    return cards.map((card) => card.serverId || card.id);
  }

  /**
   * Find client card by server ID
   */
  static findCardByServerId(cards: Card[], serverId: string): Card | undefined {
    return cards.find(
      (card) => card.serverId === serverId || card.id === serverId,
    );
  }

  /**
   * Compare if two card sets are equal (by IDs)
   */
  static areCardSetsEqual(cards1: Card[], cards2: CardData[]): boolean {
    if (cards1.length !== cards2.length) return false;

    const ids1 = cards1.map((c) => c.serverId || c.id).sort();
    const ids2 = cards2.map((c) => c.id).sort();

    return ids1.every((id, index) => id === ids2[index]);
  }

  /**
   * Get difference between two card sets
   * Returns { added, removed }
   */
  static getCardSetDiff(
    oldCards: Card[],
    newServerCards: CardData[],
  ): { added: CardData[]; removed: Card[] } {
    const oldIds = new Set(oldCards.map((c) => (c as any).serverId || c.id));
    const newIds = new Set(newServerCards.map((c) => c.id));

    const added = newServerCards.filter((c) => !oldIds.has(c.id));
    const removed = oldCards.filter((c) => !newIds.has(c.serverId || c.id));

    return { added, removed };
  }

  /**
   * Extract player info for display
   */
  static getPlayerInfo(player: PlayerState): {
    name: string;
    handSize: number;
    meldCount: number;
    hasOpened: boolean;
    score: number;
  } {
    return {
      name: player.name,
      handSize: player.handSize,
      meldCount: player.melds.length,
      hasOpened: player.hasOpened,
      score: player.score,
    };
  }

  /**
   * Get my player from game state
   */
  static getMyPlayer(
    gameState: GameStateUpdate,
    myPlayerId: string,
  ): PlayerState | undefined {
    return gameState.players.find((p) => p.id === myPlayerId);
  }

  /**
   * Get opponent players
   */
  static getOpponents(
    gameState: GameStateUpdate,
    myPlayerId: string,
  ): PlayerState[] {
    return gameState.players.filter((p) => p.id !== myPlayerId);
  }

  /**
   * Check if it's my turn
   */
  static isMyTurn(gameState: GameStateUpdate, myPlayerId: string): boolean {
    return gameState.currentPlayerId === myPlayerId;
  }

  /**
   * Get current phase display text
   */
  static getPhaseText(phase: string, isMyTurn: boolean): string {
    const phaseNames: Record<string, string> = {
      DRAW: "Draw Phase",
      MELD: "Meld Phase",
      DISCARD: "Discard Phase",
      GAME_OVER: "Game Over",
    };

    const prefix = isMyTurn ? "YOUR TURN - " : "OPPONENT'S TURN - ";
    return prefix + (phaseNames[phase] || phase);
  }

  /**
   * Format player name for display
   */
  static formatPlayerName(
    player: PlayerState,
    myPlayerId: string,
    maxLength: number = 15,
  ): string {
    let name = player.name;

    if (player.id === myPlayerId) {
      name = "You";
    } else if (name.length > maxLength) {
      name = name.substring(0, maxLength - 3) + "...";
    }

    return name;
  }

  /**
   * Get score display with sign
   */
  static getScoreDisplay(player: PlayerState): string {
    const score = player.score;
    if (score === 0) return "0";
    return score > 0 ? `+${score}` : `${score}`;
  }

  /**
   * Sort melds for display (sets first, then runs)
   */
  static sortMeldsForDisplay(melds: CardData[][]): CardData[][] {
    return [...melds].sort((a, b) => {
      if (a.length === 0 && b.length === 0) return 0;
      if (a.length === 0) return 1; // empty melds go to end
      if (b.length === 0) return -1;

      // Check if meld is a set (same values)
      const aIsSet = new Set(a.map((c) => c.value)).size === 1;
      const bIsSet = new Set(b.map((c) => c.value)).size === 1;

      // Sets before runs
      if (aIsSet && !bIsSet) return -1;
      if (!aIsSet && bIsSet) return 1;

      // Within same type, sort by first card value
      const aValue = a[0]?.value || 0;
      const bValue = b[0]?.value || 0;
      return aValue - bValue;
    });
  }

  /**
   * Check if game state indicates game over
   */
  static isGameOver(gameState: GameStateUpdate): boolean {
    return gameState.phase === "GAME_OVER";
  }

  /**
   * Get winner from game state
   */
  static getWinner(gameState: GameStateUpdate): PlayerState | undefined {
    // Winner is the player with empty hand or highest score
    const emptyHandWinner = gameState.players.find((p) => p.handSize === 0);
    if (emptyHandWinner) return emptyHandWinner;

    // Otherwise highest score (tie returns first max due to reduce behavior)
    return gameState.players.reduce((prev, curr) =>
      curr.score > prev.score ? curr : prev,
    );
  }

  /**
   * Create empty game state (for initialization)
   */
  static createEmptyState(): Partial<GameStateUpdate> {
    return {
      currentPlayerId: "",
      currentPlayerName: "",
      phase: "DRAW",
      currentRound: 1,
      totalRounds: 10,
      players: [],
      drawPileSize: 0,
      discardPileTop: null,
      finishingCard: null,
      finishingCardDrawn: false,
      myHand: [],
      turnNumber: 0,
      gameStartTime: Date.now(),
    };
  }

  /**
   * Validate game state structure
   */
  static isValidGameState(state: any): state is GameStateUpdate {
    if (
      !state ||
      typeof state.currentPlayerId !== "string" ||
      typeof state.phase !== "string" ||
      !Array.isArray(state.players)
    ) {
      return false;
    }

    // Basic validation for each player
    return state.players.every(
      (p: any) =>
        typeof p.id === "string" &&
        typeof p.name === "string" &&
        typeof p.handSize === "number" &&
        typeof p.hasOpened === "boolean" &&
        Array.isArray(p.melds) &&
        typeof p.score === "number",
    );
  }
}

/**
 * Helper class for tracking state changes
 */
export class StateChangeTracker {
  private previousState: GameStateUpdate | null = null;

  /**
   * Detect what changed between states
   */
  detectChanges(newState: GameStateUpdate): {
    phaseChanged: boolean;
    turnChanged: boolean;
    handChanged: boolean;
    meldsChanged: boolean;
    discardChanged: boolean;
  } {
    if (!this.previousState) {
      this.previousState = newState;
      return {
        phaseChanged: true,
        turnChanged: true,
        handChanged: true,
        meldsChanged: true,
        discardChanged: true,
      };
    }

    const changes = {
      phaseChanged: newState.phase !== this.previousState.phase,
      turnChanged:
        newState.currentPlayerId !== this.previousState.currentPlayerId,
      handChanged: !this.areHandsEqual(
        newState.myHand,
        this.previousState.myHand,
      ),
      meldsChanged: this.haveMeldsChanged(newState, this.previousState),
      discardChanged: this.hasDiscardChanged(newState, this.previousState),
    };

    this.previousState = newState;
    return changes;
  }

  private areHandsEqual(hand1?: CardData[], hand2?: CardData[]): boolean {
    if (!hand1 || !hand2) return hand1 === hand2;
    if (hand1.length !== hand2.length) return false;

    const ids1 = hand1.map((c) => c.id).sort();
    const ids2 = hand2.map((c) => c.id).sort();

    return ids1.every((id, i) => id === ids2[i]);
  }

  private haveMeldsChanged(
    state1: GameStateUpdate,
    state2: GameStateUpdate,
  ): boolean {
    // Build a map of playerId -> melds (as sets of card IDs)
    const getPlayerMeldsMap = (
      state: GameStateUpdate,
    ): Map<string, Set<string>[]> => {
      const map = new Map<string, Set<string>[]>();
      for (const player of state.players) {
        const meldSets = player.melds.map(
          (meld) => new Set(meld.map((c) => c.id)),
        );
        map.set(player.id, meldSets);
      }
      return map;
    };

    const melds1 = getPlayerMeldsMap(state1);
    const melds2 = getPlayerMeldsMap(state2);

    // Check every player present in both states
    for (const [playerId, meldsOfPlayer1] of melds1) {
      const meldsOfPlayer2 = melds2.get(playerId);
      if (!meldsOfPlayer2) return true; // player missing
      if (meldsOfPlayer1.length !== meldsOfPlayer2.length) return true;

      // Compare melds as unordered multisets of unordered sets
      const normalized1 = meldsOfPlayer1
        .map((s) => Array.from(s).sort().join(","))
        .sort();
      const normalized2 = meldsOfPlayer2
        .map((s) => Array.from(s).sort().join(","))
        .sort();
      if (normalized1.join("|") !== normalized2.join("|")) return true;
    }

    // Check if any player exists in state2 but not state1
    for (const playerId of melds2.keys()) {
      if (!melds1.has(playerId)) return true;
    }

    return false;
  }

  private hasDiscardChanged(
    state1: GameStateUpdate,
    state2: GameStateUpdate,
  ): boolean {
    const top1 = state1.discardPileTop;
    const top2 = state2.discardPileTop;

    if (!top1 || !top2) return top1 !== top2;
    return top1.id !== top2.id;
  }

  reset(): void {
    this.previousState = null;
  }
}
