import { Card } from "./card";
import type { GamePhase } from "@shared/index";
import type { Remi } from "./remi";

export interface UndoSnapshot {
  hand: Card[];
  melds: Card[][];
  phase: GamePhase;
  finishingCard: Card | null;
  discardCard: Card | null;
  drewFromDiscard: boolean;
  playersHaveOpened: boolean[];
}

export class SinglePlayerUndo {
  private snapshot: UndoSnapshot | null = null;

  saveSnapshot(remi: Remi): void {
    this.snapshot = {
      hand: remi.getPlayerHand(0).map((c) => c), // shallow copy (cards are immutable during turn)
      melds: remi.getPlayerMelds(0).map((m) => m.map((c) => c)),
      phase: remi.getPhase(),
      finishingCard: remi.getFinishingCard(),
      discardCard: null, // set separately after draw
      drewFromDiscard: false,
      playersHaveOpened: remi.getState().playersHaveOpened,
    };
  }

  setDiscardCard(card: Card): void {
    if (this.snapshot) this.snapshot.discardCard = card;
  }

  setDrewFromDiscard(v: boolean): void {
    if (this.snapshot) this.snapshot.drewFromDiscard = v;
  }

  getSnapshot(): UndoSnapshot | null {
    return this.snapshot;
  }

  hasSnapshot(): boolean {
    return this.snapshot !== null;
  }

  clear(): void {
    this.snapshot = null;
  }
}
