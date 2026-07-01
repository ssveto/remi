// client/managers/state-sync.ts
import type {
  GameStateUpdate,
  CardData
} from "../../shared/types/socket-events";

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
   * Convert array of server cards to client cards
   */
  static serverCardsToClient(serverCards: CardData[]): Card[] {
    return serverCards.map((card) => this.serverCardToClient(card));
  }


  /**
   * Check if it's my turn
   */
  static isMyTurn(gameState: GameStateUpdate, myPlayerId: string): boolean {
    return gameState.currentPlayerId === myPlayerId;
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
