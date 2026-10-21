import { Card } from "../../../shared/AI/card";
import type { CardData } from "../../../shared/types/card-data.types";
import { ValidationBridge } from "../../../shared/validation/validation-bridge";
import { AIDifficulty } from "../../../shared/AI/ai-player";
import {
  cardToCardData,
  cardsToCardData,
} from "../../../shared/types/card-data.types";
import type { IRemiGame } from "../../../shared/AI/interfaceRemi";
import type { GameStateSnapshot } from "../../../shared/AI/game-event";
import type { GamePhase } from "../../../shared/types/game-state.types";
import { randomUUID } from "node:crypto";

export interface AITaskData {
  taskId: string;
  type: "draw" | "meldAndDiscard" | "fullTurn";
  /**
   * The acting player's hand. Opponents' hands are `[]` — the bot must not see
   * them — so `hands.length` is NOT a hand size. `handSizes` carries the real
   * counts; without it the worker's phase estimate saw zeros for every opponent
   * and classified every turn as "late game".
   */
  hands: CardData[][];
  handSizes: number[];
  melds: CardData[][][];
  opened: boolean[];
  discardPile: CardData[];
  currentPlayer: number;
  phase: GamePhase;
  finishingCard: CardData | null;
  hasDrawnFinishingCard: boolean;
  turnNumber: number;
  numPlayers: number;
  playerIndex: number;
  /**
   * Room the task belongs to, so a worker can keep one AI instance per seat and
   * stop rebuilding its caches every turn.
   */
  roomId?: string;
  /**
   * Monotonic sequence of the newest entry in `opponentActionHistory`.
   *
   * Workers apply only entries they have not seen yet, so replaying the last 50
   * actions on every turn does not double-count them.
   */
  opponentActionSeq?: number;
  difficulty: AIDifficulty;
  randomness: number;
  /** Seed for the decision RNG; makes self-play reproducible. */
  randomSeed?: number;
  drawPileSize: number;
  deckTopCard?: CardData;
  opponentActionHistory?: OpponentActionEntry[];
}

export interface AIWorkerResultBase {
  taskId: string;
  computeTimeMs?: number;
}
export type AIDrawDecision = AIWorkerResultBase & {
  action: "drawDiscard" | "drawDeck";
};
export interface AICardAddition {
  card: CardData;
  meldOwner: number;
  meldIndex: number;
}

export interface AIMeldAndDiscardResult extends AIWorkerResultBase {
  meldsToLay: CardData[][];
  cardToDiscard: CardData | null;
  cardsToAddToMelds: AICardAddition[];
}

export interface FullTurnResult extends AIWorkerResultBase {
  drawFromDiscard: boolean;
  meldsToLay: CardData[][];
  cardToDiscard: CardData | null;
  cardsToAddToMelds: AICardAddition[];
}

export interface OpponentActionEntry {
  /**
   * Monotonic sequence number, assigned by the server.
   *
   * The history sent with every task overlaps the previous one; without a
   * sequence the worker cannot tell which entries it has already folded into
   * its opponent model and would apply them twice.
   */
  seq?: number;
  actorIndex: number;
  action: "discard" | "pick_discard" | "draw_deck" | "lay_melds" | "open";
  card?: CardData;
  melds?: CardData[][];
}

export const OPPONENT_ACTION_HISTORY_LIMIT = 50;

export type AIWorkerResult =
  | AIDrawDecision
  | AIMeldAndDiscardResult
  | FullTurnResult
  | (AIWorkerResultBase & { error: true; message?: string });

export class WorkerGameState implements IRemiGame {
  private snapshot: AITaskData;
  private cardCache: Map<string, Card> = new Map();

  constructor(snapshot: AITaskData) {
    this.snapshot = snapshot;
  }

  private toCard(data: CardData): Card {
    if (!this.cardCache.has(data.id)) {
      this.cardCache.set(
        data.id,
        new Card(data.suit, data.value, data.isFaceUp, data.id),
      );
    }
    return this.cardCache.get(data.id)!;
  }

  getPlayerHand(playerIndex: number): Card[] {
    return (this.snapshot.hands[playerIndex] || []).map((cd) =>
      this.toCard(cd),
    );
  }

  getPlayerMelds(playerIndex: number): Card[][] {
    return (this.snapshot.melds[playerIndex] || []).map((meld) =>
      meld.map((cd) => this.toCard(cd)),
    );
  }

  hasPlayerOpened(playerIndex: number): boolean {
    return this.snapshot.opened[playerIndex] ?? false;
  }

  getCurrentPlayer(): number {
    return this.snapshot.currentPlayer;
  }

  getPhase(): GamePhase {
    return this.snapshot.phase;
  }

  getDiscardPile(): Card[] {
    return (this.snapshot.discardPile || []).map((cd) => this.toCard(cd));
  }

  getFinishingCard(): Card | null {
    return this.snapshot.finishingCard
      ? this.toCard(this.snapshot.finishingCard)
      : null;
  }

  hasDrawnFinishingCard(): boolean {
    return this.snapshot.hasDrawnFinishingCard;
  }

  peekDeckCard(): Card | null {
    return this.snapshot.deckTopCard
      ? this.toCard(this.snapshot.deckTopCard)
      : null;
  }

  getState(): GameStateSnapshot {
    const topDiscard =
      this.snapshot.discardPile[this.snapshot.discardPile.length - 1];
    return {
      turnNumber: this.snapshot.turnNumber,
      numPlayers: this.snapshot.numPlayers,
      topDiscardCard: topDiscard ? this.toCard(topDiscard) : null,
      discardPileSize: this.snapshot.discardPile.length,
      drawPileSize: this.snapshot.drawPileSize,
      playersHaveOpened: this.snapshot.opened,
      // Real counts, not the visible-hand array lengths: opponents' hands are
      // withheld, so `hands.map(h => h.length)` is mostly zeros.
      handSizes: this.snapshot.handSizes,
      currentPlayer: this.snapshot.currentPlayer,
      phase: this.snapshot.phase,
    };
  }

  checkGameOver(): boolean {
    return false;
  }

  validateMelds(playerIndex: number, selectedCards: Card[]) {
    const hasOpened = this.hasPlayerOpened(playerIndex);
    const result = ValidationBridge.validateMelds(selectedCards, hasOpened, 51);

    // No inflation needed! ValidationBridge already returns the exact
    // Card instances passed into it. A clean type assertion is perfect.
    return {
      validMelds: result.validMelds as Card[][],
      invalidCards: result.invalidCards as Card[],
      totalScore: result.totalScore,
      meldScores: result.meldScores as number[],
      meetsOpenRequirement: result.meetsOpenRequirement,
      minimumNeeded: result.minimumNeeded,
      hasOpened,
    };
  }

  // --- Mutation methods — worker must never call these ---

  drawCard(_playerIndex: number): boolean {
    throw new Error("Mutation not allowed in worker");
  }
  drawFromDiscard(_playerIndex: number): boolean {
    throw new Error("Mutation not allowed in worker");
  }
  takeFinishingCard?(_playerIndex: number): boolean {
    throw new Error("Mutation not allowed in worker");
  }
  layDownMelds(_playerIndex: number, _melds: Card[][]): boolean {
    throw new Error("Mutation not allowed in worker");
  }
  addCardToMeld(
    _playerIndex: number,
    _card: Card,
    _meldOwner: number,
    _meldIndex: number,
  ): boolean {
    throw new Error("Mutation not allowed in worker");
  }
  skipMeld?(_playerIndex: number): boolean {
    throw new Error("Mutation not allowed in worker");
  }
  discardCard(_playerIndex: number, _card: Card): boolean {
    throw new Error("Mutation not allowed in worker");
  }
  undoLastDrawFromDiscard(_playerIndex: number): boolean {
    throw new Error("Mutation not allowed in worker");
  }
  forceDiscardPhase?(_playerIndex: number): void {
    throw new Error("Mutation not allowed in worker");
  }
  forceNextTurn?(_reason?: string): void {
    throw new Error("Mutation not allowed in worker");
  }
  forceMeldPhase?(_playerIndex: number): void {
    throw new Error("Mutation not allowed in worker");
  }
}

export function extractFullTurnTaskData(
  logic: IRemiGame,
  playerIndex: number,
  difficulty: AIDifficulty,
  randomness: number,
  opponentActionHistory?: OpponentActionEntry[],
  extra: {
    roomId?: string;
    opponentActionSeq?: number;
    randomSeed?: number;
  } = {},
): AITaskData {
  const state = logic.getState();
  const numPlayers = state.numPlayers ?? 2;
  const hands: CardData[][] = [];
  const melds: CardData[][][] = [];
  const opened: boolean[] = [];

  for (let i = 0; i < numPlayers; i++) {
    hands.push(
      i === playerIndex ? cardsToCardData(logic.getPlayerHand(i)) : [],
    ); // ← opponent hands are empty
    melds.push(logic.getPlayerMelds(i).map((m) => cardsToCardData(m)));
    opened.push(logic.hasPlayerOpened(i));
  }

  const finishingCard = logic.getFinishingCard();
  const deckTopCard = logic.peekDeckCard?.() ?? null;

  return {
    taskId: randomUUID(),
    type: "fullTurn",
    roomId: extra.roomId,
    opponentActionSeq: extra.opponentActionSeq,
    randomSeed: extra.randomSeed,
    hands,
    handSizes: state.handSizes ?? hands.map((h) => h.length),
    melds,
    opened,
    discardPile: cardsToCardData(logic.getDiscardPile()),
    currentPlayer: logic.getCurrentPlayer(),
    phase: logic.getPhase(),
    finishingCard: finishingCard ? cardToCardData(finishingCard) : null,
    hasDrawnFinishingCard: logic.hasDrawnFinishingCard(),
    turnNumber: state.turnNumber ?? 0,
    numPlayers,
    playerIndex,
    difficulty,
    randomness,
    drawPileSize: state.drawPileSize ?? 0,
    deckTopCard: deckTopCard ? cardToCardData(deckTopCard) : undefined,
    opponentActionHistory: opponentActionHistory?.slice(
      -OPPONENT_ACTION_HISTORY_LIMIT,
    ),
  };
}
