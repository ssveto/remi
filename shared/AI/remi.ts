import { Deck } from "./deck";
import {
  GameEventEmitter,
  GameEventType,
  GameStateSnapshot,
  type AnyGameEvent,
} from "./game-event";

import { ValidationBridge } from "../validation/validation-bridge";
import {
  MoveValidator,
  ValidatableGameState,
  ValidatablePlayer,
} from "../validation/move-validator";
import { Card } from "./card";

import { cardsToCardData, getCardPoints } from "../types/card-data.types"; // For conversion
import { getNumDecks } from "../constants/game-config";
import { GamePhase } from "../types/game-state.types";

export interface MeldValidationResult {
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
  minimumNeeded: number; // How many more points needed to open
  hasOpened: boolean;
}

/**
 * ARCHITECTURE DECISION:
 * This class is PURE LOGIC - it knows nothing about Phaser or visuals.
 * - Manages ALL game state internally
 * - Validates ALL game rules
 * - Emits events when state changes
 * - Provides read-only access to state via getters
 * - Never directly manipulates visual objects
 */
export class Remi {
  // Event emitter for notifying visual layer
  #events = new GameEventEmitter();

  // Game state (PRIVATE - only accessible via methods/getters)
  #deck!: Deck;
  #playerHands: Card[][] = [];
  #playerMelds: Card[][][] = []; // Each player's laid-down melds
  #playersHaveOpened: boolean[] = [];
  #currentPlayer: number = 0;
  #phase: GamePhase = GamePhase.DRAW;
  #numPlayers: number = 0;
  #finishingCard: Card | null = null;
  #finishingCardDrawn: boolean = false;
  #turnNumber: number = 0;
  #drewFromDiscard: boolean = false;
  #discardCardDrawnId: string | null = null;
  #openedThisTurn = false;
  #addedToMeldThisTurn = false;
  #jokerDiscardPending: boolean = false;

  constructor() {}

  public on(
    eventType: GameEventType,
    callback: (event: AnyGameEvent) => void,
  ): () => void {
    return this.#events.on(eventType, callback);
  }

  public newGame(numPlayers: number = 2, startingPlayer: number = 0): void {
    this.#numPlayers = numPlayers;
    this.#currentPlayer = startingPlayer;
    this.#phase = GamePhase.MELD;
    this.#turnNumber = 0;

    this.#drewFromDiscard = false;
    this.#discardCardDrawnId = null;
    this.#finishingCardDrawn = false;
    this.#openedThisTurn = false;
    this.#addedToMeldThisTurn = false;

    this.#deck = new Deck(getNumDecks(numPlayers));
    this.#playerHands = [];
    this.#playerMelds = [];
    this.#playersHaveOpened = Array(numPlayers).fill(false);

    for (let i = 0; i < numPlayers; i++) {
      this.#playerHands[i] = [];
      this.#playerMelds[i] = [];
    }

    // Attempt to deal up to 20 times to avoid degenerate hands
    for (let attempt = 0; attempt < 20; attempt++) {
      let badHandDetected = false;

      // Deal 14 cards to each player
      for (let i = 0; i < 14; i++) {
        for (let p = 0; p < numPlayers; p++) {
          const card = this.#deck.draw()!;
          card.flip(); // Turn face-up for the player's hand
          this.#playerHands[p].push(card);
        }
      }

      // Validate hands
      for (let p = 0; p < numPlayers; p++) {
        if (this.#shouldReshuffleHand(this.#playerHands[p])) {
          badHandDetected = true;
          break;
        }
      }

      // If all hands are perfectly valid, break out and proceed with the game
      if (!badHandDetected) {
        break;
      }

      // If we hit a bad hand, clean up and prepare for the next attempt (unless it's the 20th try)
      if (attempt < 19) {
        for (let p = 0; p < numPlayers; p++) {
          for (const card of this.#playerHands[p]) {
            card.faceUp = false; // CRITICAL: Reset back to face-down before putting back in deck
            this.#deck.drawPile.push(card);
          }
          this.#playerHands[p] = []; // Clear hand for the next deal
        }
        this.#deck.shuffle();
      }
    }

    const startingPlayerCard = this.#deck.draw()!;
    startingPlayerCard.flip();
    this.#playerHands[startingPlayer].push(startingPlayerCard);

    const nonJokers = this.#deck.drawPile.filter(
      (card) => !this.#isJoker(card),
    );
    if (nonJokers.length > 0) {
      const randomIndex = Math.floor(Math.random() * nonJokers.length);
      const chosen = nonJokers[randomIndex];
      const drawIdx = this.#deck.drawPile.indexOf(chosen);
      if (drawIdx !== -1) this.#deck.drawPile.splice(drawIdx, 1);
      this.#finishingCard = chosen;
    } else {
      this.#finishingCard = null;
      console.warn("The draw pile contains no non-Joker cards to select from.");
    }

    // Emit events
    this.#events.emit({
      type: GameEventType.GAME_STARTED,
      timestamp: Date.now(),
      numPlayers,
      startingPlayer: 0,
    });

    this.#events.emit({
      type: GameEventType.PLAYER_TURN_STARTED,
      timestamp: Date.now(),
      playerIndex: this.#currentPlayer,
      phase: this.#phase,
    });
  }

  public getFinishingCard(): Card | null {
    return this.#finishingCard;
  }

  public hasDrawnFinishingCard(): boolean {
    return this.#finishingCardDrawn;
  }

  public peekDeckCard(): Card | null {
      if (this.#deck.drawPile.length === 0) return null;
      return this.#deck.drawPile[this.#deck.drawPile.length - 1];
    }

  #createValidatableState(): ValidatableGameState {
    const state = this.getState();

    // Convert players to ValidatablePlayer format
    const players: ValidatablePlayer[] = this.#playerHands.map(
      (hand, index) => ({
        id: `player_${index}`, // Use consistent player IDs
        name: `Player ${index + 1}`,
        handSize: hand.length,
        hasOpened: this.#playersHaveOpened[index] || false,
        melds:
          this.#playerMelds[index]?.map((meld) =>
            meld.map((card) => cardsToCardData([card])[0]),
          ) || [],
        hand: hand.map((card) => cardsToCardData([card])[0]), // Include hand for validation
      }),
    );

    // Get top discard card as CardData
    const topDiscard = state.topDiscardCard
      ? cardsToCardData([state.topDiscardCard])[0]
      : null;

    // Get finishing card as CardData
    const finishingCard = this.#finishingCard
      ? cardsToCardData([this.#finishingCard])[0]
      : null;

    return {
      currentPlayerId: `player_${this.#currentPlayer}`,
      phase: state.phase,
      players,
      drawPileSize: state.drawPileSize,
      discardPileTop: topDiscard,
      finishingCard,
      finishingCardDrawn: this.#finishingCardDrawn,
      turnNumber: this.#turnNumber,
    };
  }

  public drawCard(playerIndex: number): boolean {
    if (this.#deck.drawPile.length === 0) {
      this.#shuffleDiscardIntoDeck();
    }

    // Validate
    const gameState = this.#createValidatableState();
    const playerId = `player_${playerIndex}`;

    // Use enhanced validator
    const validation = MoveValidator.canDrawFromDeck(playerId, gameState);
    if (!validation.valid) return false;

    // Also validate hand size
    const player = gameState.players.find((p) => p.id === playerId);
    if (player) {
      const sizeCheck = MoveValidator.validateHandSizeForAction(
        "DRAW",
        player.handSize,
        player.hasOpened,
      );
      if (!sizeCheck.valid) return false;
    }

    if (this.#deck.drawPile.length === 0) {
      if (this.#deck.discardPile.length <= 1) return false;
      // Keep the top discard card, reshuffle the rest into the draw pile
      const top = this.#deck.discardPile.pop()!;
      this.#deck.shuffleInDiscardPile();
      this.#deck.discardPile.push(top);
    }
    const card = this.#deck.draw()!;
    card.flip();
    this.#playerHands[playerIndex].push(card);

    // Emit events
    this.#events.emit({
      type: GameEventType.CARD_DRAWN_FROM_DECK,
      timestamp: Date.now(),
      playerIndex,
      card,
      handSize: this.#playerHands[playerIndex].length,
    });

    // Transition to MELD phase
    this.setPhase(GamePhase.MELD);

    return true;
  }

  public restoreTurnState(snapshot: {
    hand: Card[];
    melds: Card[][];
    phase: GamePhase;
    finishingCard: Card | null;
    discardCard: Card | null;
  }): void {
    // Deep restore hand with new instances
    this.#playerHands[0] = snapshot.hand.map((card) => {
      const restored = new Card(card.suit, card.value);
      if (card.isFaceUp) restored.flip();
      return restored;
    });

    // Deep restore melds
    this.#playerMelds[0] = snapshot.melds.map((meld) =>
      meld.map((card) => {
        const restored = new Card(card.suit, card.value);
        if (card.isFaceUp) restored.flip();
        return restored;
      }),
    );

    if (snapshot.finishingCard !== undefined) {
      this.#finishingCard = snapshot.finishingCard;
    }

    if (snapshot.discardCard) {
      const restored = new Card(
        snapshot.discardCard.suit,
        snapshot.discardCard.value,
      );
      if (snapshot.discardCard.isFaceUp) restored.flip();

      const alreadyInPile = this.#deck.discardPile.some(
        (c) => c.id === restored.id,
      );
      if (!alreadyInPile) {
        this.#deck.discardPile.push(restored);
      }
    }
    this.#drewFromDiscard = false;
    this.#discardCardDrawnId = null;
    this.#phase = snapshot.phase;
    this.#finishingCardDrawn = false;
  }

  public drawFromDiscard(playerIndex: number): boolean {
    const gameState = this.#createValidatableState();
    const playerId = `player_${playerIndex}`;

    const validation = MoveValidator.canDrawFromDiscard(playerId, gameState);
    if (!validation.valid) {
      return false;
    }

    const card = this.#deck.discardPile.pop()!;
    card.flip();
    this.#playerHands[playerIndex].push(card);

    this.#drewFromDiscard = true;
    this.#discardCardDrawnId = card.id;

    this.#events.emit({
      type: GameEventType.CARD_DRAWN_FROM_DISCARD,
      timestamp: Date.now(),
      playerIndex,
      card,
      handSize: this.#playerHands[playerIndex].length,
    });

    this.setPhase(GamePhase.MELD);
    return true;
  }

  public undoLastDrawFromDiscard(playerIndex: number): boolean {
    if (!this.#drewFromDiscard || this.#discardCardDrawnId === null) return false;
    const hand = this.#playerHands[playerIndex];
    const idx = hand.findIndex((c) => c.id === this.#discardCardDrawnId);
    if (idx !== -1) {
      const card = hand[idx];
      card.flip();                                  // restore face-up state for discard pile
      hand.splice(idx, 1);
      this.#deck.discardPile.push(card);
    }
    this.#drewFromDiscard = false;
    this.#discardCardDrawnId = null;
    return true;
  }

  public takeFinishingCard(playerIndex: number): boolean {
    if (this.#finishingCardDrawn) return false;
    const gameState = this.#createValidatableState();
    const playerId = `player_${playerIndex}`;

    const validation = MoveValidator.canTakeFinishingCard(playerId, gameState);
    if (!validation.valid) {
      return false;
    }

    const card = this.#finishingCard;
    this.#finishingCard = null;

    if (card === null) return false;
    this.#finishingCardDrawn = true;
    card.flip();
    this.#playerHands[playerIndex].push(card);

    this.#events.emit({
      type: GameEventType.FINISHING_CARD,
      timestamp: Date.now(),
      playerIndex,
      card,
      handSize: this.#playerHands[playerIndex].length,
    });

    this.setPhase(GamePhase.MELD);
    return true;
  }

  public checkGameOver(): boolean {
    // Check if current player has no cards left
    const currentHand = this.#playerHands[this.#currentPlayer];
    if (currentHand.length === 0) {
      this.endGame(this.#currentPlayer);
      return true;
    }
    return false;
  }

  public validateMelds(
    playerIndex: number,
    selectedCards: Card[],
  ): MeldValidationResult {
    const hasOpened = this.#playersHaveOpened[playerIndex];

    // Use the validator's validateMelds method
    const result = ValidationBridge.validateMelds(selectedCards, hasOpened, 51);

    return {
      selectedCards,
      validMelds: result.validMelds as Card[][],
      invalidCards: result.invalidCards as Card[],
      totalScore: result.totalScore,
      meldScores: result.meldScores,
      meetsOpenRequirement: result.meetsOpenRequirement,
      minimumNeeded: result.minimumNeeded,
      hasOpened,
    };
  }

  public layDownMelds(playerIndex: number, melds: Card[][]): boolean {
    if (this.#phase !== GamePhase.MELD) {
      return false;
    }
    if (playerIndex !== this.#currentPlayer) return false;

    if (this.#turnNumber < this.#numPlayers) return false;

    // Validate all cards are in hand
    const hand = this.#playerHands[playerIndex];
    const allCardsInHand = melds.flat().every((card) => hand.includes(card));
    if (!allCardsInHand) return false;

    // Validate melds
    const allValid = melds.every(
      (meld) => this.#isValidSet(meld) || this.#isValidRun(meld),
    );
    if (!allValid) return false;

    // Check opening requirement
    const hasOpened = this.#playersHaveOpened[playerIndex];
    const totalScore = this.#calculateTotalMeldScore(melds);
    if (!hasOpened && totalScore < 51) return false;

    // Execute: Remove from hand, add to table
    melds.flat().forEach((card) => {
      const idx = hand.indexOf(card);
      if (idx > -1) hand.splice(idx, 1);
    });
    this.#playerMelds[playerIndex].push(...melds);

    const drawnCardUsedInMelds = melds.some((meld) =>
      meld.some((c) => c.id === this.#discardCardDrawnId),
    );
    if (drawnCardUsedInMelds) {
      this.#drewFromDiscard = false;
      this.#discardCardDrawnId = null;
    }

    // Update opened status
    if (!hasOpened) {
      this.#playersHaveOpened[playerIndex] = true;
      this.#openedThisTurn = true;
    }

    // Emit
    this.#events.emit({
      type: GameEventType.MELDS_LAID_DOWN,
      timestamp: Date.now(),
      playerIndex,
      melds: melds,
      meldScore: totalScore,
      playerHasOpened: this.#playersHaveOpened[playerIndex],
    });

    return true;
  }

  public addCardToMeld(
    playerIndex: number,
    card: Card,
    meldOwner: number,
    meldIndex: number,
  ): boolean {
    const hand = this.#playerHands[playerIndex];
    const meld = this.#playerMelds[meldOwner]?.[meldIndex];
    if (!meld) return false;

    // Check 1: Phase
    if (this.#phase !== GamePhase.MELD) {
      return false;
    }

    // Check 2: Current player
    if (playerIndex !== this.#currentPlayer) {
      return false;
    }

    // Check 3: Both players opened
    if (
      !this.#playersHaveOpened[playerIndex] ||
      !this.#playersHaveOpened[meldOwner]
    ) {
      return false;
    }

    if (!hand.includes(card)) return false;

    // Iterate ALL jokers; the one whose represented value matches the
    // played card is the one to replace (not just the first joker found).
    const jokerIndices = meld
      .map((c, i) => ({ c, i }))
      .filter((x) => this.#isJoker(x.c));

    for (const { c: joker, i: jokerIndex } of jokerIndices) {
      // Use bridge to check if this card can replace this joker
      if (!ValidationBridge.canCardReplaceJoker(card, joker, meld)) continue;

      // Execute replacement
      const idx = hand.indexOf(card);
      hand.splice(idx, 1);
      meld[jokerIndex] = card;

      // Return joker to hand
      hand.push(joker);
      if (meldOwner !== playerIndex) this.#addedToMeldThisTurn = true;

      // Emit event
      this.#events.emit({
        type: GameEventType.CARD_ADDED_TO_MELD,
        timestamp: Date.now(),
        playerIndex,
        card,
        meldIndex,
        meldOwner,
        replacedJoker: joker,
      });

      if (this.#drewFromDiscard && card.id === this.#discardCardDrawnId) {
        this.#drewFromDiscard = false;
        this.#discardCardDrawnId = null;
      }
      return true;
    }

    const position = ValidationBridge.canAddToMeld(card, meld, hand);

    // Check 6: ValidationBridge check
    if (!position) {
      return false;
    }
    // No joker replacement - just add the card normally
    const idx = hand.indexOf(card);
    hand.splice(idx, 1);
    if (meldOwner !== playerIndex) this.#addedToMeldThisTurn = true;
    if (position === "start") meld.unshift(card);
    else meld.push(card);
    if (this.#drewFromDiscard && card.id === this.#discardCardDrawnId) {
      this.#drewFromDiscard = false;
      this.#discardCardDrawnId = null;
    }
    // Emit
    this.#events.emit({
      type: GameEventType.CARD_ADDED_TO_MELD,
      timestamp: Date.now(),
      playerIndex,
      card,
      meldIndex,
      meldOwner,
      replacedJoker: null,
    });

    return true;
  }

  public discardCard(playerIndex: number, card: Card): boolean {
    const gameState = this.#createValidatableState();
    const playerId = `player_${playerIndex}`;

    // Get player hand for validation
    const hand = this.#playerHands[playerIndex];
    const handData = hand.map((c) => cardsToCardData([c])[0]);

    if (this.#drewFromDiscard) {
      return false;
    }

    const validation = MoveValidator.canDiscard(
      playerId,
      card.id,
      gameState,
      handData,
    );
    if (!validation.valid) {
      return false;
    }
    const idx = hand.indexOf(card);
    if (idx === -1) return false;

    // Execute
    hand.splice(idx, 1);
    this.#deck.discardPile.push(card);

    // Emit
    this.#events.emit({
      type: GameEventType.CARD_DISCARDED,
      timestamp: Date.now(),
      playerIndex,
      card,
      handSize: hand.length,
    });

    // Joker bonus discard logic
    if (this.#jokerDiscardPending) {
        this.#jokerDiscardPending = false;

        if (hand.length === 0) {
            this.endGame(playerIndex);
            return true;
        }

        this.endTurn();
        return true;
    }

    if (card.isJoker && hand.length < 14) {
        if (hand.length < 1) return false;
        this.#jokerDiscardPending = true;
        return true;
    }

    // Check win condition
    if (hand.length === 0) {
      this.endGame(playerIndex);
      return true;
    }

    // End turn
    this.endTurn();
    return true;
  }

  public reorderHand(
    playerIndex: number,
    fromIndex: number,
    toIndex: number,
  ): boolean {
    const hand = this.#playerHands[playerIndex];
    const playerId = `player_${playerIndex}`;
    const validation = MoveValidator.canReorderHand(
      playerId,
      fromIndex,
      toIndex,
      hand.length,
    );
    if (!validation.valid) return false;

    const [card] = hand.splice(fromIndex, 1);
    hand.splice(toIndex, 0, card);

    return true;
  }

  public getState(): GameStateSnapshot {
    return {
      currentPlayer: this.#currentPlayer,
      phase: this.#phase,
      numPlayers: this.#numPlayers,
      drawPileSize: this.#deck.drawPile.length,
      discardPileSize: this.#deck.discardPile.length,
      topDiscardCard:
        this.#deck.discardPile[this.#deck.discardPile.length - 1] || null,
      playersHaveOpened: [...this.#playersHaveOpened],
      handSizes: this.#playerHands.map((h) => h.length),
      turnNumber: this.#turnNumber,
    };
  }

  public getPlayerHand(playerIndex: number): Card[] {
    return [...(this.#playerHands[playerIndex] || [])];
  }

  public getPlayerMelds(playerIndex: number): Card[][] {
    return this.#playerMelds[playerIndex]?.map((meld) => [...meld]) || [];
  }

  public hasPlayerOpened(playerIndex: number): boolean {
    return this.#playersHaveOpened[playerIndex] || false;
  }

  public setPhase(newPhase: GamePhase): void {
    this.#phase = newPhase;
    this.#events.emit({
      type: GameEventType.PHASE_CHANGED,
      timestamp: Date.now(),
      newPhase,
      currentPlayer: this.#currentPlayer,
    });
  }

  public endTurn(): void {
    const previousPlayer = this.#currentPlayer;
    this.#currentPlayer = (this.#currentPlayer + 1) % this.#numPlayers;
    this.#turnNumber++;
    this.#openedThisTurn = false;
    this.#addedToMeldThisTurn = false;

    this.#jokerDiscardPending = false;

    this.#drewFromDiscard = false;
    this.#discardCardDrawnId = null;

    this.#events.emit({
      type: GameEventType.TURN_ENDED,
      timestamp: Date.now(),
      previousPlayer,
      nextPlayer: this.#currentPlayer,
    });

    this.setPhase(GamePhase.DRAW);

    this.#events.emit({
      type: GameEventType.PLAYER_TURN_STARTED,
      timestamp: Date.now(),
      playerIndex: this.#currentPlayer,
      phase: this.#phase,
    });
  }

  private endGame(winner: number): void {
    this.setPhase(GamePhase.GAME_OVER);

    const usedFinishingCard = this.#finishingCardDrawn;
    const openedAndFinished = this.#openedThisTurn && !this.#addedToMeldThisTurn;

    // Calculate final scores (simplified)
    const scores = this.#playerHands.map((hand) =>
      hand.reduce((sum, card) => sum + getCardPoints(card.toCardData()), 0),
    );

    this.#events.emit({
      type: GameEventType.GAME_OVER,
      timestamp: Date.now(),
      winner,
      scores,
      usedFinishingCard,
      openedAndFinished,
    });
  }

  #isValidSet(cards: Card[]): boolean {
    return ValidationBridge.isValidSet(cards); // Use Remi-specific version
  }

  #isValidRun(cards: Card[]): boolean {
    return ValidationBridge.isValidRun(cards);
  }

  #calculateTotalMeldScore(melds: Card[][]): number {
    return melds.reduce((sum, meld) => sum + this.#calculateMeldValue(meld), 0);
  }

  #calculateMeldValue(meld: Card[]): number {
    return ValidationBridge.calculateMeldScore(meld);
  }

  #shuffleDiscardIntoDeck(): void {
    const discard = this.#deck.discardPile;
    if (discard.length === 0) return;

    // Keep top card in discard; move the rest to the draw pile, face-down
    const topCard = discard.pop()!;
    for (const card of discard) {
      card.faceUp = false;
      this.#deck.drawPile.push(card);
    }
    discard.length = 0;
    discard.push(topCard);

    this.#deck.shuffle();
  }

  #isJoker(card: Card): boolean {
    return card.suit === "JOKER_RED" || card.suit === "JOKER_BLACK";
  }

  #shouldReshuffleHand(hand: Card[]): boolean {
    const counts = new Map<string, number>();
    for (const c of hand) {
      const key = `${c.suit}-${c.value}`;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    // 3+ copies of a single card
    for (const n of counts.values()) if (n >= 3) return true;
    // 3+ distinct pairs
    let pairs = 0;
    for (const n of counts.values()) if (n >= 2) pairs++;
    return pairs >= 3;
  }

  public getCurrentPlayer(): number {
    return this.#currentPlayer;
  }

  public get jokerDiscardPending(): boolean {
      return this.#jokerDiscardPending;
  }

  public getPhase(): GamePhase {
    return this.#phase; // GamePhase enum, but string is fine
  }

  public getDiscardPile(): Card[] {
    return [...this.#deck.discardPile];
  }
}
