// server/src/models/ServerGameState.ts
import { v4 as uuidv4 } from "uuid";
import {
  CardData,
  GamePhase,
  MeldValidator,
  MoveValidator,
  GAME_CONFIG,
  ErrorCode,
  createError,
  type GameError,
  getNumDecks,
  isJoker,
  calculateRoundScores as scoreRound,
  applyPredictionScoring as applyPredictionBonuses,
  nextPredictionStreak,
  calculateHandPenalty,
} from "../../../shared";

import logger from "../utils/logger";

// Import client-facing types
import type {
  GameStateDelta,
  GameStateUpdate,
  PlayerState,
} from "../../../shared/types/socket-events";

/**
 * Server-side authoritative game state
 * Uses shared validation to ensure rules are enforced
 */
export class ServerGameState {
  // Above this many discard->deck reshuffles in a single round, the game is
  // almost certainly stalled/looping and warrants an error-level signal.
  private static readonly DECK_RECYCLE_WARN_THRESHOLD = 5;
  private numDecks: number = GAME_CONFIG.NUM_DECKS;

  // Simple counter for generating unique card IDs (much faster than UUID)
  private static cardIdCounter = 0;
  // Game metadata
  private gameId: string;
  private playerOrder: string[]; // Player IDs in turn order
  private playerNames: Map<string, string> = new Map();
  private playerAvatarUrls: Map<string, string> = new Map();
  private currentPlayerIndex: number = 0;
  private phase: GamePhase = GamePhase.DRAW;
  private turnNumber: number = 0;
  private gameStartedAt: number;

  // Round system
  private currentRound: number = 1;
  private totalRounds: number = 10; // Configurable
  private cumulativeScores: Map<string, number> = new Map();
  private roundWinners: Map<number, string> = new Map(); // round -> winnerId
  private roundScores: Map<number, Map<string, number>> = new Map(); // round -> playerId -> score
  private version: number = 0;

  // Card management
  private drawPile: CardData[] = [];
  private discardPile: CardData[] = [];
  // Metric: discard->deck reshuffles this round (see shuffleDiscardIntoDeck).
  private deckRecycleCount = 0;
  private finishingCard: CardData | null = null;
  private finishingCardDrawn: boolean = false;
  private finishingCardDrewByPlayerId: string | null = null;
  // Track discard draw to prevent immediate discard of same card
  private drewFromDiscard: boolean = false;
  private discardCardDrawnId: string | null = null;
  private jokerDiscardPending: boolean = false;

  private openedThisTurn: boolean = false;
  private addedToOpponentMeldThisTurn: boolean = false;

  // Player data
  private playerHands: Map<string, CardData[]> = new Map();
  private playerMelds: Map<string, CardData[][]> = new Map();
  private playersOpened: Set<string> = new Set();
  private playerConnected: Map<string, boolean> = new Map();

  private predictionStreaks: Map<string, number> = new Map(); // persists across rounds
  private roundPredictions: Map<string, boolean> = new Map(); // "NONE" → true/false per deal
  private predictionRevealed: boolean = false;

  private undoSnapshot: {
    hand: CardData[];
    melds: CardData[][];
    discardPile: CardData[];
    finishingCard: CardData | null;
    finishingCardDrawn: boolean;
    type: "DISCARD" | "FINISHING_CARD";
    wasOpened: boolean;
  } | null = null;

  public ai: {
    getPlayerHand: (playerId: string) => CardData[];
    getPlayerMelds: (playerId: string) => CardData[][];
    getCurrentPlayerIndex: () => number;
    getCurrentPhase: () => GamePhase;
    getDrawPileSize: () => number;
    getDiscardPile: () => CardData[];
    getFinishingCard: () => CardData | null;
    hasDrawnFinishingCard: () => boolean;
    peekDeckCard: () => CardData | null;
    jokerDiscardPending: () => boolean;
    playersOpened: Set<string>;
    forcePhase: (phase: GamePhase) => void;
    forceNextTurn: () => void;
    getTurnNumber: () => number;
  };

  constructor(
    playerIds: string[],
    playerNames: Map<string, string>,
    totalRounds: number = 10,
    playerAvatarUrls?: Map<string, string>,
  ) {
    this.gameId = uuidv4();
    this.playerOrder = [...playerIds];
    this.playerNames = playerNames;
    if (playerAvatarUrls) this.playerAvatarUrls = playerAvatarUrls;
    this.gameStartedAt = Date.now();
    this.totalRounds = totalRounds;
    this.numDecks = getNumDecks(playerIds.length);

    this.ai = {
      getPlayerHand: (id) => this.getPlayerHand(id),
      getPlayerMelds: (id) => this.getPlayerMelds(id),
      getCurrentPlayerIndex: () => this.currentPlayerIndex,
      getCurrentPhase: () => this.phase,
      getDrawPileSize: () => this.drawPile.length,
      getDiscardPile: () => [...this.discardPile],
      getFinishingCard: () => this.finishingCard,
      hasDrawnFinishingCard: () => this.finishingCardDrawn,
      peekDeckCard: () =>
        this.drawPile.length > 0
          ? this.drawPile[this.drawPile.length - 1]
          : null,
      jokerDiscardPending: () => this.jokerDiscardPending,
      getTurnNumber: () => this.turnNumber,
      playersOpened: this.playersOpened,
      forcePhase: (phase) => {
        logger.warn(
          { gameId: this.gameId, from: this.phase, to: phase },
          "🛠️ AI forcePhase override",
        );
        this.phase = phase;
        this.incrementVersion();
      },
      forceNextTurn: () => {
        logger.warn(
          { gameId: this.gameId, from: this.getCurrentPlayerId() },
          "🛠️ AI forceNextTurn override",
        );
        this.nextTurn();
        // Unlike the internal callers of nextTurn() (which bump the version
        // once after the whole action), a forced turn skip has no wrapper, so
        // it must announce the change itself or clients never see it.
        this.incrementVersion();
      },
    };

    // Initialize player connection status
    playerIds.forEach((id) => this.playerConnected.set(id, true));
    playerIds.forEach((id) => {
      this.cumulativeScores.set(id, 0);
    });

    playerIds.forEach((id) => this.predictionStreaks.set(id, 0));

    // Initialize decks
    this.initializeDecks();

    // Deal initial hands
    this.dealInitialHands();

    // Select finishing card
    this.selectFinishingCard();
    this.phase = GamePhase.MELD;

    this.incrementVersion(); // Initial state version = 1

    logger.info(
      {
        gameId: this.gameId,
        playerCount: playerIds.length,
        totalRounds,
      },
      "🎮 Game session instance successfully created on server",
    );
  }

  // ==========================================================================
  // GAME ACTIONS
  // ==========================================================================
  //
  private incrementVersion(): number {
    return ++this.version;
  }

  private logMutation(
    action: string,
    playerId: string,
    details?: Record<string, unknown>,
  ): void {
    // Bail out before computing any of the payload fields: this runs on every
    // mutation, and hand/meld sizes are not free. Debug-disabled is the norm.
    if (!logger.isLevelEnabled("debug")) return;
    logger.debug(
      {
        action,
        playerId,
        playerName: this.playerNames.get(playerId) || "Unknown", // 👤 Added for readability
        turn: this.turnNumber,
        phase: this.phase,
        handSize: this.getPlayerHand(playerId).length,
        meldCount: this.getPlayerMelds(playerId).length,
        drawPileSize: this.drawPile.length,
        discardTopId: this.discardPile[this.discardPile.length - 1]?.id,
        finishingCardId: this.finishingCard?.id,
        ...details, // Merge extra transactional details gracefully
      },
      `🎲 MUTATION: ${action}`,
    );
  }

  /**
   * Player draws a card from the deck
   */
  drawCard(playerId: string): {
    success: boolean;
    error?: GameError;
    card?: CardData;
  } {
    // Handle empty deck
    if (this.drawPile.length === 0) {
      this.shuffleDiscardIntoDeck();
    }

    // Validate move using internal state format
    const validation = MoveValidator.canDrawFromDeck(
      playerId,
      this.getInternalState(),
    );
    if (!validation.valid) {
      return {
        success: false,
        error: createError(validation.errorCode as ErrorCode, validation.error),
      };
    }

    this.undoSnapshot = null;

    // Draw card
    const card = this.drawPile.pop()!;
    card.isFaceUp = true;

    // Add to player's hand
    const hand = this.getPlayerHand(playerId);
    hand.push(card);

    // Change phase
    this.phase = GamePhase.MELD;

    this.logMutation("DRAW_CARD", playerId, { cardId: card.id });
    this.incrementVersion();

    return { success: true, card };
  }

  /**
   * Player draws from discard pile
   */
  drawFromDiscard(playerId: string): {
    success: boolean;
    error?: GameError;
    card?: CardData;
  } {
    // Validate move
    const validation = MoveValidator.canDrawFromDiscard(
      playerId,
      this.getInternalState(),
    );
    if (!validation.valid) {
      return {
        success: false,
        error: createError(validation.errorCode as ErrorCode, validation.error),
      };
    }

    // Save snapshot BEFORE drawing (for potential undo)
    const hand = this.getPlayerHand(playerId);
    const melds = this.getPlayerMelds(playerId);
    this.undoSnapshot = {
      hand: [...hand],
      melds: melds.map((m) => [...m]),
      discardPile: [...this.discardPile],
      finishingCard: this.finishingCard,
      finishingCardDrawn: this.finishingCardDrawn,
      type: "DISCARD",
      wasOpened: this.playersOpened.has(playerId),
    };

    // Draw card
    const card = this.discardPile.pop()!;
    card.isFaceUp = true;

    this.drewFromDiscard = true;
    this.discardCardDrawnId = card.id;

    // Add to player's hand
    hand.push(card);

    // Change phase
    this.phase = GamePhase.MELD;

    this.logMutation("DRAW_FROM_DISCARD", playerId, {
      cardId: card.id,
      fromDiscard: true,
    });
    this.incrementVersion();

    return { success: true, card };
  }

  /**
   * Player takes the finishing card
   */
  takeFinishingCard(playerId: string): {
    success: boolean;
    error?: GameError;
    card?: CardData;
  } {
    // Validate move
    const validation = MoveValidator.canTakeFinishingCard(
      playerId,
      this.getInternalState(),
    );
    if (!validation.valid) {
      return {
        success: false,
        error: createError(validation.errorCode as ErrorCode, validation.error),
      };
    }

    // Save snapshot BEFORE taking (for potential undo)
    const hand = this.getPlayerHand(playerId);
    const melds = this.getPlayerMelds(playerId);
    this.undoSnapshot = {
      hand: [...hand],
      melds: melds.map((m) => [...m]),
      discardPile: [...this.discardPile],
      finishingCard: this.finishingCard,
      finishingCardDrawn: this.finishingCardDrawn,
      type: "FINISHING_CARD",
      wasOpened: this.playersOpened.has(playerId),
    };

    // Take card
    const card = this.finishingCard!;
    card.isFaceUp = true;
    this.finishingCard = null;
    this.finishingCardDrawn = true;
    this.finishingCardDrewByPlayerId = playerId;

    // Add to player's hand
    hand.push(card);

    // Change phase
    this.phase = GamePhase.MELD;

    this.logMutation("TAKE_FINISHING_CARD", playerId, { cardId: card.id });
    this.incrementVersion();
    return { success: true, card };
  }

  /**
   * Player lays down melds
   */
  layMelds(
    playerId: string,
    meldIds: string[][], // Array of arrays of card IDs
  ): { success: boolean; error?: GameError; melds?: CardData[][] } {
    // Convert card IDs to CardData
    const hand = this.getPlayerHand(playerId);
    const melds: CardData[][] = [];

    for (const meldCardIds of meldIds) {
      const meld: CardData[] = [];
      for (const cardId of meldCardIds) {
        const card = hand.find((c) => c.id === cardId);
        if (!card) {
          return {
            success: false,
            error: createError(ErrorCode.CARD_NOT_IN_HAND),
          };
        }
        meld.push(card);
      }
      melds.push(meld);
    }

    // Validate move
    const validation = MoveValidator.canLayMelds(
      playerId,
      melds,
      this.getInternalState(),
      GAME_CONFIG.OPENING_REQUIREMENT,
    );

    if (!validation.valid) {
      return {
        success: false,
        error: createError(validation.errorCode as ErrorCode, validation.error),
      };
    }

    // Remove cards from hand
    for (const meld of melds) {
      for (const card of meld) {
        const index = hand.findIndex((c) => c.id === card.id);
        if (index !== -1) {
          hand.splice(index, 1);
        }
      }
    }

    if (this.drewFromDiscard) {
      const usedDrawnCard = melds.some((meld) =>
        meld.some((c) => c.id === this.discardCardDrawnId),
      );
      if (usedDrawnCard) {
        this.drewFromDiscard = false;
        this.discardCardDrawnId = null;
      }
    }

    const wasOpened = this.playersOpened.has(playerId);
    if (!wasOpened) {
      this.openedThisTurn = true;
    }
    // Add to player's melds
    const playerMelds = this.getPlayerMelds(playerId);
    playerMelds.push(...melds);

    // Mark player as opened
    this.playersOpened.add(playerId);

    // Stay in MELD phase - player still needs to discard
    // (No phase change here)

    const totalScore = melds.reduce(
      (sum, meld) => sum + MeldValidator.calculateMeldScore(meld),
      0,
    );

    this.logMutation("LAY_MELDS", playerId, {
      meldCount: melds.length,
      totalScore,
    });
    this.incrementVersion();

    return { success: true, melds };
  }

  /**
   * Player adds a card to an existing meld
   */
  addToMeld(
    playerId: string,
    cardId: string,
    meldOwner: string,
    meldIndex: number,
  ): {
    success: boolean;
    error?: GameError;
    card?: CardData;
    replacedJoker?: CardData;
  } {
    // Get the card
    const hand = this.getPlayerHand(playerId);
    const card = hand.find((c) => c.id === cardId);

    if (!card) {
      logger.warn(
        {
          playerId,
          cardId,
          handCardCount: hand.length,
        },
        "⚠️ addToMeld failed: Card not found in player hand",
      );
      return {
        success: false,
        error: createError(ErrorCode.CARD_NOT_IN_HAND),
      };
    }

    // Validate move
    const validation = MoveValidator.canAddToMeld(
      playerId,
      cardId,
      meldOwner,
      meldIndex,
      this.getInternalState(),
    );

    if (!validation.valid) {
      logger.warn(
        {
          playerId,
          cardId,
          cardDetails: { suit: card.suit, value: card.value },
          meldOwner,
          meldIndex,
          validationError: validation.error,
          validationErrorCode: validation.errorCode,
        },
        `❌ addToMeld failed validation: ${validation.error}`,
      );
      return {
        success: false,
        error: createError(validation.errorCode as ErrorCode, validation.error),
      };
    }

    // Get the meld
    const ownerMelds = this.getPlayerMelds(meldOwner);
    const meld = ownerMelds[meldIndex];

    if (meldOwner !== playerId) {
      this.addedToOpponentMeldThisTurn = true;
    }

    // Check for joker replacement
    let replacedJoker: CardData | undefined;

    // Iterate ALL jokers; the one whose represented value matches the
    // played card is the one to replace (not just the first joker found).
    const jokerIndices = meld
      .map((c, i) => ({ c, i }))
      .filter((x) => x.c.suit === "JOKER_RED" || x.c.suit === "JOKER_BLACK");

    for (const { c: joker, i: jokerIndex } of jokerIndices) {
      // Check if this card can replace this joker
      if (!this.doesCardReplaceJoker(card, joker, meld)) continue;

      replacedJoker = joker;

      // Validate handIndex exists FIRST
      const handIndex = hand.findIndex((c) => c.id === cardId);
      if (handIndex === -1)
        return {
          success: false,
          error: createError(ErrorCode.CARD_NOT_IN_HAND),
        };

      // Execute replacement: put card where joker was
      meld[jokerIndex] = card;

      // Remove card from hand
      hand.splice(handIndex, 1);

      // Give joker back to player's hand
      hand.push(joker);

      this.logMutation("ADD_TO_MELD", playerId, {
        cardId,
        meldOwner,
        meldIndex,
        isJokerReplacement: true,
        replacedJokerId: joker.id,
      });
      if (this.drewFromDiscard && cardId === this.discardCardDrawnId) {
        this.drewFromDiscard = false;
        this.discardCardDrawnId = null;
      }
      this.incrementVersion();
      return { success: true, card, replacedJoker };
    }

    // Remove card from hand first
    const handIndex = hand.findIndex((c) => c.id === cardId);
    if (handIndex === -1) {
      return { success: false, error: createError(ErrorCode.CARD_NOT_IN_HAND) };
    }

    hand.splice(handIndex, 1);

    if (this.drewFromDiscard && cardId === this.discardCardDrawnId) {
      this.drewFromDiscard = false;
      this.discardCardDrawnId = null;
    }

    // Add card to meld (at correct position based on meld type)
    // Check if getAddPosition exists, otherwise default to 'end'
    if (typeof MeldValidator.getAddPosition === "function") {
      const position = MeldValidator.getAddPosition(card, meld, hand);
      if (position === "start") {
        meld.unshift(card);
      } else {
        meld.push(card);
      }
    } else {
      meld.push(card);
    }

    // ✅ Success Log (Kept at debug/mutation level)
    this.logMutation("ADD_TO_MELD", playerId, {
      cardId,
      meldOwner,
      meldIndex,
      isJokerReplacement: !!replacedJoker,
    });

    this.incrementVersion();
    return { success: true, card, replacedJoker };
  }

  /**
   * Player discards a card
   */
  discardCard(
    playerId: string,
    cardId: string,
  ): {
    success: boolean;
    error?: GameError;
    card?: CardData;
    roundOver?: boolean;
    winner?: string;
    usedFinishingCard?: boolean;
    openedAndFinished?: boolean;
    jokerDiscardBonus?: boolean;
  } {
    if (this.getCurrentPlayerId() !== playerId) {
      return {
        success: false,
        error: createError(ErrorCode.INVALID_MOVE, "Not your turn"),
      };
    }

    // 2. IMPORTANT: Ensure they are in the correct game phase
    if (this.phase !== GamePhase.MELD && this.phase !== GamePhase.DISCARD) {
      return {
        success: false,
        error: createError(
          ErrorCode.WRONG_PHASE,
          "You must draw a card before discarding",
        ),
      };
    }

    if (this.drewFromDiscard) {
      return {
        success: false,
        error: createError(
          ErrorCode.INVALID_MOVE,
          "You must use the card drawn from the discard pile in a meld before discarding",
        ),
      };
    }

    const validation = MoveValidator.canDiscard(
      playerId,
      cardId,
      this.getInternalState(),
    );

    if (!validation.valid) {
      return {
        success: false,
        error: createError(validation.errorCode as ErrorCode, validation.error),
      };
    }

    // Get card from hand
    const hand = this.getPlayerHand(playerId);
    const cardIndex = hand.findIndex((c) => c.id === cardId);
    if (cardIndex === -1)
      return { success: false, error: createError(ErrorCode.CARD_NOT_IN_HAND) };
    const [card] = hand.splice(cardIndex, 1);

    // Add to discard pile
    this.discardPile.push(card);

    // --- Joker bonus discard logic ---
    if (this.jokerDiscardPending) {
      // This is the bonus discard after a joker — end turn normally
      this.jokerDiscardPending = false;

      if (hand.length === 0 && this.playersOpened.has(playerId)) {
        const usedFinishingCard = this.finishingCardDrawn;
        const openedAndFinished =
          this.openedThisTurn && !this.addedToOpponentMeldThisTurn;
        this.logMutation("DISCARD_CARD", playerId, {
          cardId,
          roundOver: true,
        });
        this.incrementVersion();
        return {
          success: true,
          card,
          roundOver: true,
          winner: playerId,
          usedFinishingCard,
          openedAndFinished,
        };
      }

      this.openedThisTurn = false;
      this.addedToOpponentMeldThisTurn = false;
      this.nextTurn();
      this.logMutation("DISCARD_CARD", playerId, {
        cardId,
        roundOver: false,
      });
      this.incrementVersion();
      return { success: true, card };
    }

    if (isJoker(card) && this.playersOpened.has(playerId)) {
      // Joker discard by an opened player. Must have at least one other card
      // to potentially make the bonus discard with.
      if (hand.length < 1) {
        hand.push(card);
        this.discardPile.pop();
        return {
          success: false,
          error: createError(
            ErrorCode.INVALID_MOVE,
            "You need at least one more card to discard after a joker",
          ),
        };
      }

      // The forced bonus discard only applies to a normal-sized hand (3–14
      // cards before the discard). With exactly two cards the joker is an
      // ordinary discard: the other card is the player's last regular card,
      // which the lone-joker rule makes undiscardable, so there is no bonus
      // to force. (A hand can never be all-jokers, so this cannot strand a
      // player holding a lone joker.)
      const handSizeBeforeDiscard = hand.length + 1; // hand is post-splice
      if (handSizeBeforeDiscard >= 3 && handSizeBeforeDiscard < 15) {
        this.jokerDiscardPending = true;
        this.logMutation("DISCARD_CARD", playerId, {
          cardId,
          roundOver: false,
          jokerDiscardBonus: true,
        });
        this.incrementVersion();
        return { success: true, card, jokerDiscardBonus: true };
      }
      // Otherwise fall through: discard the joker and end the turn normally.
    }
    // --- End joker bonus logic ---

    if (hand.length === 0 && this.playersOpened.has(playerId)) {
      const usedFinishingCard = this.finishingCardDrawn;
      const openedAndFinished =
        this.openedThisTurn && !this.addedToOpponentMeldThisTurn;
      this.logMutation("DISCARD_CARD", playerId, {
        cardId,
        roundOver: !!(hand.length === 0 && this.playersOpened.has(playerId)),
      });
      this.incrementVersion();
      return {
        success: true,
        card,
        roundOver: true,
        winner: playerId,
        usedFinishingCard,
        openedAndFinished,
      };
    }

    this.openedThisTurn = false;
    this.addedToOpponentMeldThisTurn = false;
    // Next turn
    logger.debug(
      { playerId, currentIndex: this.currentPlayerIndex },
      "Advancing turn after discard",
    );
    // Auto-pass prediction if player hasn't predicated during their first turn
    if (this.isPredictionWindowOpen() && !this.roundPredictions.has(playerId)) {
      this.roundPredictions.set(playerId, false);
    }
    this.nextTurn();
    logger.debug(
      { playerId, newIndex: this.currentPlayerIndex },
      "Turn advanced",
    );
    this.logMutation("DISCARD_CARD", playerId, {
      cardId,
      roundOver: !!(hand.length === 0 && this.playersOpened.has(playerId)),
    });
    this.incrementVersion();
    return { success: true, card };
  }

  /**
   * Authoritative turn-timeout enforcement: auto-draw if needed, cancel any
   * pending joker bonus / drew-from-discard constraint, force-discard a
   * random hand card, and advance the turn.
   */
  forceDiscardForTimeout(playerId: string): {
    success: boolean;
    roundOver?: boolean;
    winner?: string;
    usedFinishingCard?: boolean;
    openedAndFinished?: boolean;
  } {
    if (this.getCurrentPlayerId() !== playerId) {
      return { success: false };
    }
    if (this.phase === GamePhase.DRAW) {
      this.drawCard(playerId);
    }
    this.jokerDiscardPending = false;
    this.drewFromDiscard = false;
    this.discardCardDrawnId = null;

    const hand = this.getPlayerHand(playerId);
    if (hand.length === 0) {
      this.nextTurn();
      this.incrementVersion();
      return { success: true };
    }
    const [card] = hand.splice(Math.floor(Math.random() * hand.length), 1);
    this.discardPile.push(card);

    if (hand.length === 0 && this.playersOpened.has(playerId)) {
      this.logMutation("DISCARD_CARD", playerId, {
        cardId: card.id,
        roundOver: true,
      });
      this.incrementVersion();
      return {
        success: true,
        roundOver: true,
        winner: playerId,
        usedFinishingCard: this.finishingCardDrawn,
        openedAndFinished:
          this.openedThisTurn && !this.addedToOpponentMeldThisTurn,
      };
    }

    this.openedThisTurn = false;
    this.addedToOpponentMeldThisTurn = false;
    this.nextTurn();
    this.logMutation("DISCARD_CARD", playerId, {
      cardId: card.id,
      roundOver: false,
    });
    this.incrementVersion();
    return { success: true };
  }

  /**
   * Skip meld phase (go directly to discard)
   */
  skipMeld(playerId: string): { success: boolean; error?: GameError } {
    if (this.getCurrentPlayerId() !== playerId) {
      return {
        success: false,
        error: createError(ErrorCode.NOT_YOUR_TURN),
      };
    }

    if (this.phase !== GamePhase.MELD) {
      return {
        success: false,
        error: createError(ErrorCode.WRONG_PHASE),
      };
    }

    this.phase = GamePhase.DISCARD;
    this.logMutation("SKIP_MELD", playerId);
    this.incrementVersion();
    return { success: true };
  }

  /**
   * Reorder cards in hand (no validation needed - purely visual)
   */
  reorderHand(
    playerId: string,
    fromIndex: number,
    toIndex: number,
  ): { success: boolean } {
    const hand = this.getPlayerHand(playerId);

    if (
      fromIndex < 0 ||
      fromIndex >= hand.length ||
      toIndex < 0 ||
      toIndex >= hand.length
    ) {
      return { success: false };
    }

    const [card] = hand.splice(fromIndex, 1);
    hand.splice(toIndex, 0, card);

    return { success: true };
  }

  undoSpecialDraw(playerId: string): {
    success: boolean;
    error?: GameError;
    newCard?: CardData;
    undoType?: "DISCARD" | "FINISHING_CARD";
  } {
    // Must be current player
    if (this.getCurrentPlayerId() !== playerId) {
      return {
        success: false,
        error: createError(ErrorCode.NOT_YOUR_TURN),
      };
    }

    // Must be in MELD phase
    if (this.phase !== GamePhase.MELD) {
      return {
        success: false,
        error: createError(
          ErrorCode.WRONG_PHASE,
          "Can only undo before discarding",
        ),
      };
    }

    // Must have a snapshot to restore
    if (!this.undoSnapshot) {
      return {
        success: false,
        error: createError(ErrorCode.INVALID_MOVE, "No action to undo"),
      };
    }

    const snapshot = this.undoSnapshot;

    if (snapshot.wasOpened) {
      this.playersOpened.add(playerId);
    } else {
      this.playersOpened.delete(playerId);
    }

    // Restore hand (removes drawn card AND any cards used in melds this turn)
    const hand = this.getPlayerHand(playerId);
    hand.length = 0;
    hand.push(...snapshot.hand);

    // Restore melds (removes any melds laid this turn)
    this.playerMelds.set(
      playerId,
      snapshot.melds.map((m) => [...m]),
    );

    // Restore discard pile
    this.discardPile = [...snapshot.discardPile];

    // Restore finishing card state
    this.finishingCard = snapshot.finishingCard;
    this.finishingCardDrawn = snapshot.finishingCardDrawn;

    // Reset tracking
    this.drewFromDiscard = false;
    this.discardCardDrawnId = null;
    this.finishingCardDrewByPlayerId = null;

    this.openedThisTurn = false;
    this.addedToOpponentMeldThisTurn = false;

    // Clear snapshot
    this.undoSnapshot = null;

    // Draw from deck instead
    if (this.drawPile.length === 0) {
      this.shuffleDiscardIntoDeck();
    }

    let newCard: CardData | undefined;
    if (this.drawPile.length > 0) {
      newCard = this.drawPile.pop()!;
      newCard.isFaceUp = true;
      hand.push(newCard);
    }

    this.logMutation("UNDO_SPECIAL_DRAW", playerId, {
      undoType: snapshot.type,
    });
    this.incrementVersion();
    return { success: true, newCard };
  }

  /**
   * Set player connection status
   */
  setPlayerConnected(playerId: string, connected: boolean): void {
    const changed = this.playerConnected.get(playerId) !== connected;
    this.playerConnected.set(playerId, connected);
    // Only bump version when it actually matters (reconnect, which is
    // broadcast). On disconnect no broadcast follows, so the bump would
    // silently advance the authoritative counter without any client seeing it.
    if (changed && connected) {
      this.incrementVersion();
    }
  }

  // ==========================================================================
  // STATE ACCESS
  // ==========================================================================

  /**
   * Get game state formatted for client (GameStateUpdate format)
   * This is what gets sent over the socket to each player
   */
  getState(forPlayerId: string): GameStateUpdate {
    const currentPlayerId = this.getCurrentPlayerId();

    return {
      //Round info (NEW)
      currentRound: this.currentRound,
      totalRounds: this.totalRounds,
      // Turn info
      currentPlayerId,
      currentPlayerName: this.playerNames.get(currentPlayerId) || "Unknown",
      phase: this.phase as "DRAW" | "MELD" | "DISCARD" | "GAME_OVER",
      cumulativeScores: Array.from(this.cumulativeScores.entries()).map(
        ([id, score]) => ({
          playerId: id,
          playerName: this.getPlayerName(id),
          score,
        }),
      ),
      // Players (without their hands - just public info)
      players: this.playerOrder.map((id) =>
        this.getPlayerStateForClient(id, currentPlayerId),
      ),
      jokerDiscardPending: this.jokerDiscardPending,
      discardCardDrawnId: this.drewFromDiscard ? this.discardCardDrawnId : null,
      drewFinishingCard: this.finishingCardDrewByPlayerId === forPlayerId,
      // Shared game elements
      drawPileSize: this.drawPile.length,
      discardPileTop: this.discardPile[this.discardPile.length - 1] || null,
      finishingCard: this.finishingCard,
      finishingCardDrawn: this.finishingCardDrawn,
      predictionRevealed: this.predictionRevealed,
      playerPredictions: this.predictionRevealed
        ? this.playerOrder.map((id) => ({
            playerId: id,
            predictedWin: this.roundPredictions.get(id) || false,
          }))
        : undefined,

      // THIS PLAYER'S HAND - the key fix!
      myHand: this.getPlayerHand(forPlayerId),
      version: this.version,

      // Metadata
      turnNumber: this.turnNumber,
      gameStartTime: this.gameStartedAt, // Note: client expects gameStartTime, not gameStartedAt
    };
  }

  getPublicState(): GameStateUpdate {
    const currentPlayerId = this.getCurrentPlayerId();
    return {
      currentRound: this.currentRound,
      totalRounds: this.totalRounds,
      currentPlayerId,
      currentPlayerName: this.playerNames.get(currentPlayerId) || "Unknown",
      phase: this.phase as "DRAW" | "MELD" | "DISCARD" | "GAME_OVER",
      cumulativeScores: Array.from(this.cumulativeScores.entries()).map(
        ([id, score]) => ({
          playerId: id,
          playerName: this.getPlayerName(id),
          score,
        }),
      ),
      players: this.playerOrder.map((id) =>
        this.getPlayerStateForClient(id, currentPlayerId),
      ),
      discardCardDrawnId: this.drewFromDiscard ? this.discardCardDrawnId : null,
      drawPileSize: this.drawPile.length,
      discardPileTop: this.discardPile[this.discardPile.length - 1] || null,
      finishingCard: this.finishingCard,
      finishingCardDrawn: this.finishingCardDrawn,
      predictionRevealed: this.predictionRevealed,
      playerPredictions: this.predictionRevealed
        ? this.playerOrder.map((id) => ({
            playerId: id,
            predictedWin: this.roundPredictions.get(id) || false,
          }))
        : undefined,
      version: this.version,
      turnNumber: this.turnNumber,
      gameStartTime: this.gameStartedAt,
    };
  }

  getPrivateState(playerId: string): {
    myHand: CardData[];
    drewFinishingCard: boolean;
  } {
    return {
      myHand: this.getPlayerHand(playerId),
      drewFinishingCard: this.finishingCardDrewByPlayerId === playerId,
    };
  }

  /**
   * Build a lightweight mid-turn patch for one player's action. Cheaper than
   * getPublicState(): it only materializes the acting player's public state plus
   * the shared scalars that can change during a turn.
   */
  getPublicDeltaFor(playerId: string): GameStateDelta {
    const currentPlayerId = this.getCurrentPlayerId();
    return {
      version: this.version,
      currentPlayerId,
      phase: this.phase as "DRAW" | "MELD" | "DISCARD" | "GAME_OVER",
      drawPileSize: this.drawPile.length,
      discardPileTop: this.discardPile[this.discardPile.length - 1] || null,
      discardCardDrawnId: this.drewFromDiscard ? this.discardCardDrawnId : null,
      jokerDiscardPending: this.jokerDiscardPending,
      changedPlayer: this.getPlayerStateForClient(playerId, currentPlayerId),
    };
  }

  /**
   * Get internal state format (for validators)
   * This uses the ValidatableGameState interface
   */
  private getInternalState() {
    return {
      currentPlayerIndex: this.currentPlayerIndex,
      currentPlayerId: this.getCurrentPlayerId(),
      phase: this.phase,
      turnNumber: this.turnNumber,
      players: this.playerOrder.map((id) => ({
        id,
        name: this.playerNames.get(id) || "Unknown",
        handSize: this.getPlayerHand(id).length,
        hand: [...this.getPlayerHand(id)],
        melds: this.getPlayerMelds(id).map((meld) => [...meld]),
        hasOpened: this.playersOpened.has(id),
        isConnected: this.playerConnected.get(id) ?? true,
        score: this.calculatePlayerScore(id),
      })),
      drawPileSize: this.drawPile.length,
      discardPileTop:
        this.discardPile.length > 0
          ? { ...this.discardPile[this.discardPile.length - 1] }
          : null,
      finishingCard: this.finishingCard ? { ...this.finishingCard } : null,
      finishingCardDrawn: this.finishingCardDrawn,
      gameStartedAt: this.gameStartedAt,
      lastActionAt: Date.now(),
    };
  }

  /**
   * Get player state for client (PlayerState format - no hand)
   */
  private getPlayerStateForClient(
    playerId: string,
    currentPlayerId: string,
  ): PlayerState {
    const melds = this.getPlayerMelds(playerId);
    const handSize = this.getPlayerHand(playerId).length;

    return {
      id: playerId,
      name: this.playerNames.get(playerId) || "Unknown",
      handSize,
      hasOpened: this.playersOpened.has(playerId),
      melds,
      isCurrentPlayer: playerId === currentPlayerId,
      isConnected: this.playerConnected.get(playerId) ?? true,
      score: this.cumulativeScores.get(playerId) || 0,
      predictionStreak: this.predictionStreaks.get(playerId) || 0,
      avatarUrl: this.playerAvatarUrls.get(playerId),
    };
  }

  public updatePlayerAvatarUrl(playerId: string, url: string): void {
    this.playerAvatarUrls.set(playerId, url);
  }

  /**
   * Calculate a player's current meld score
   */
  private calculatePlayerScore(playerId: string): number {
    const melds = this.getPlayerMelds(playerId);
    return melds.reduce(
      (sum, meld) => sum + MeldValidator.calculateMeldScore(meld),
      0,
    );
  }

  /**
   * Get game statistics for end screen
   */
  getCurrentRound(): number {
    return this.currentRound;
  }

  getTotalRounds(): number {
    return this.totalRounds;
  }

  // --- Cheap diagnostic accessors (no full state build) ---

  /** Monotonic state version — increments on every mutation. */
  getVersion(): number {
    return this.version;
  }

  /** Per-player hand sizes. O(players); safe to call in diagnostics. */
  getHandSizes(): Record<string, number> {
    const sizes: Record<string, number> = {};
    for (const id of this.playerOrder) {
      sizes[id] = this.getPlayerHand(id).length;
    }
    return sizes;
  }

  /** IDs of players who have opened (laid their first melds) this round. */
  getOpenedPlayerIds(): string[] {
    return Array.from(this.playersOpened);
  }

  isRoundOver(): { roundOver: boolean; winner?: string } {
    for (const playerId of this.playerOrder) {
      const hand = this.getPlayerHand(playerId);
      if (hand.length === 0 && this.playersOpened.has(playerId)) {
        return { roundOver: true, winner: playerId };
      }
    }
    return { roundOver: false };
  }

  /**
   * Scoring flags for the turn that just ended the round. Only meaningful while
   * the round is over and before the next turn resets them (the win paths in
   * discardCard / forceDiscardForTimeout intentionally do not advance the turn,
   * so these still describe the winner's final turn).
   */
  getRoundEndFlags(): {
    usedFinishingCard: boolean;
    openedAndFinished: boolean;
  } {
    return {
      usedFinishingCard: this.finishingCardDrawn,
      openedAndFinished:
        this.openedThisTurn && !this.addedToOpponentMeldThisTurn,
    };
  }

  getCumulativeScores(): Map<string, number> {
    return new Map(this.cumulativeScores);
  }

  getPlayerName(playerId: string): string {
    return this.playerNames.get(playerId) ?? "Unknown Player";
  }

  isFinalRound(): boolean {
    return this.currentRound >= this.totalRounds;
  }

  /**
   * Public getters exposed specifically for server-side AI processing
   */
  public get currentPlayerIndexValue(): number {
    return this.currentPlayerIndex;
  }

  public get currentPhase(): string {
    return this.phase;
  }

  public get playerOrderIds(): string[] {
    return [...this.playerOrder];
  }

  public getDiscardPileCopy() {
    return [...this.discardPile];
  }

  public getPlayerHandCopy(playerId: string) {
    return [...this.getPlayerHand(playerId)];
  }

  public hasPlayerOpened(playerId: string): boolean {
    return this.playersOpened.has(playerId);
  }

  getRoundResults(): Array<{
    round: number;
    winnerId: string;
    winnerName: string;
    scores: Array<{ playerId: string; playerName: string; score: number }>;
  }> {
    const results = [];

    for (let round = 1; round <= this.currentRound; round++) {
      const winnerId = this.roundWinners.get(round);
      const roundScores = this.roundScores.get(round);

      if (winnerId && roundScores) {
        results.push({
          round,
          winnerId,
          winnerName: this.playerNames.get(winnerId) || "Unknown",
          scores: Array.from(roundScores.entries()).map(
            ([playerId, score]) => ({
              playerId,
              playerName: this.playerNames.get(playerId) || "Unknown",
              score,
            }),
          ),
        });
      }
    }

    return results;
  }

  getGameStats(winnerId: string) {
    const finalScores = this.playerOrder.map((playerId) => {
      const deadwood = this.calculatePlayerDeadwood(playerId);
      const cumulativeScore = this.cumulativeScores.get(playerId) || 0;

      return {
        playerId,
        playerName: this.playerNames.get(playerId) || "Unknown",
        finalScore: cumulativeScore, // This is already cumulative
        deadwood,
      };
    });

    const gameWinnerId = this.playerOrder.reduce((best, current) => {
      const bestScore = this.cumulativeScores.get(best) ?? Infinity;
      const currentScore = this.cumulativeScores.get(current) ?? Infinity;
      return currentScore < bestScore ? current : best;
    });

    return {
      winner: {
        id: gameWinnerId,
        name: this.playerNames.get(winnerId) || "Unknown",
        score: this.cumulativeScores.get(gameWinnerId) || 0,
      },
      finalScores,
      roundResults: this.getRoundResults(),
      totalRounds: this.totalRounds,
      totalTurns: this.turnNumber,
      gameLength: Math.floor((Date.now() - this.gameStartedAt) / 1000),
    };
  }

  // ==========================================================================
  // PRIVATE HELPERS
  // ==========================================================================

  /**
   * Sort a meld for proper display
   */
  /**
   * Check if a card can replace a joker in a meld
   */
  private doesCardReplaceJoker(
    card: CardData,
    joker: CardData,
    meld: CardData[],
  ): boolean {
    return MeldValidator.canCardReplaceJoker(card, joker, meld);
  }

  private getCurrentPlayerId(): string {
    return this.playerOrder[this.currentPlayerIndex];
  }

  private static generateCardId(): string {
    return `card_${Date.now()}_${++ServerGameState.cardIdCounter}`;
  }

  private getPlayerHand(playerId: string): CardData[] {
    if (!this.playerHands.has(playerId)) {
      this.playerHands.set(playerId, []);
    }
    return this.playerHands.get(playerId)!;
  }

  private getPlayerMelds(playerId: string): CardData[][] {
    if (!this.playerMelds.has(playerId)) {
      this.playerMelds.set(playerId, []);
    }
    return this.playerMelds.get(playerId)!;
  }

  private nextTurn(): void {
    const oldIndex = this.currentPlayerIndex;
    this.currentPlayerIndex =
      (this.currentPlayerIndex + 1) % this.playerOrder.length;
    logger.debug(
      {
        oldIndex,
        newIndex: this.currentPlayerIndex,
        nextPlayerId: this.getCurrentPlayerId(),
      },
      "nextTurn executed",
    );
    this.drewFromDiscard = false;
    this.jokerDiscardPending = false;
    this.discardCardDrawnId = null;
    this.undoSnapshot = null;
    this.phase = GamePhase.DRAW;
    this.turnNumber++;
    // Check if all players have completed their first turn
    if (
      this.turnNumber >= this.playerOrder.length &&
      !this.predictionRevealed
    ) {
      this.predictionRevealed = true;
      logger.debug(
        { turnNumber: this.turnNumber, playerCount: this.playerOrder.length },
        "🔮 Prediction window closed — all first turns complete",
      );
    }
    this.openedThisTurn = false;
    this.addedToOpponentMeldThisTurn = false;
  }

  private initializeDecks(): void {
    const suits: Array<"HEART" | "DIAMOND" | "SPADE" | "CLUB"> = [
      "HEART",
      "DIAMOND",
      "SPADE",
      "CLUB",
    ];

    // Create 2 standard decks
    for (let deck = 0; deck < this.numDecks; deck++) {
      // Add regular cards (1-13)
      for (const suit of suits) {
        for (let value = 1; value <= 13; value++) {
          this.drawPile.push({
            id: ServerGameState.generateCardId(),
            suit,
            value,
            isFaceUp: false,
          });
        }
      }

      // Add jokers
      this.drawPile.push({
        id: ServerGameState.generateCardId(),
        suit: "JOKER_RED",
        value: 14,
        isFaceUp: false,
      });

      this.drawPile.push({
        id: ServerGameState.generateCardId(),
        suit: "JOKER_BLACK",
        value: 14,
        isFaceUp: false,
      });
    }

    // Shuffle
    this.shuffleDeck();
  }

  private shuffleDeck(): void {
    for (let i = this.drawPile.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [this.drawPile[i], this.drawPile[j]] = [
        this.drawPile[j],
        this.drawPile[i],
      ];
    }
  }

  private shouldReshuffleHand(hand: CardData[]): boolean {
    const counts = new Map<string, number>();
    let distinctPairsCount = 0;

    for (const card of hand) {
      if (card.suit === "JOKER_RED" || card.suit === "JOKER_BLACK") continue;

      const key = `${card.suit}|${card.value}`;
      const newCount = (counts.get(key) ?? 0) + 1;
      counts.set(key, newCount);

      // CONDITION 1: A single card type appears 3 or more times
      if (newCount >= 3) {
        return true;
      }

      // CONDITION 2: Keep track of distinct pairs
      // The moment a card hits exactly 2, we found another unique pair
      if (newCount === 2) {
        distinctPairsCount++;
        if (distinctPairsCount >= 3) {
          return true;
        }
      }
    }

    return false;
  }

  private dealInitialHands(): void {
    const MAX_ATTEMPTS = 20;
    let attempt = 0;
    let handsNeedReshuffle = false;

    do {
      // 1. Return any dealt cards back to the draw pile
      for (const playerId of this.playerOrder) {
        const hand = this.getPlayerHand(playerId);
        if (hand.length > 0) {
          this.drawPile.push(...hand);
          hand.length = 0;
        }
      }

      this.shuffleDeck();

      // 2. Deal round-robin style
      for (let i = 0; i < GAME_CONFIG.INITIAL_HAND_SIZE; i++) {
        for (const playerId of this.playerOrder) {
          const card = this.drawPile.pop()!;
          card.isFaceUp = true; // visible to the owning player, draggable on client
          this.getPlayerHand(playerId).push(card);
        }
      }

      attempt++;

      // 3. Check if ANY player triggers a reshuffle condition
      handsNeedReshuffle = this.playerOrder.some((id) =>
        this.shouldReshuffleHand(this.getPlayerHand(id)),
      );
    } while (attempt < MAX_ATTEMPTS && handsNeedReshuffle);

    const startingPlayerId = this.playerOrder[this.currentPlayerIndex];
    const startingHand = this.getPlayerHand(startingPlayerId);
    const extraCard = this.drawPile.pop()!;
    extraCard.isFaceUp = true;
    startingHand.push(extraCard);

    // --- Logging and Guardrails ---

    if (attempt >= MAX_ATTEMPTS && handsNeedReshuffle) {
      logger.error(
        { gameId: this.gameId, maxAttempts: MAX_ATTEMPTS },
        "🚨 Reached max deal attempts; game starting with a potentially invalid hand configuration.",
      );
    } else if (attempt > 1) {
      logger.info(
        { gameId: this.gameId, attempts: attempt },
        "🔀 Initial hands re-dealt due to duplicate-card check",
      );
    }

    logger.debug(
      { gameId: this.gameId, initialHandSize: GAME_CONFIG.INITIAL_HAND_SIZE },
      "🃏 Initial hands successfully dealt to all active players",
    );
  }
  private selectFinishingCard(): void {
    // Find a non-joker card
    const nonJokers = this.drawPile.filter(
      (card) => card.suit !== "JOKER_RED" && card.suit !== "JOKER_BLACK",
    );

    if (nonJokers.length > 0) {
      const randomIndex = Math.floor(Math.random() * nonJokers.length);
      this.finishingCard = nonJokers[randomIndex];
      this.finishingCard.isFaceUp = true; // Finishing card is visible

      // Remove from draw pile
      const index = this.drawPile.indexOf(this.finishingCard);
      this.drawPile.splice(index, 1);

      logger.debug(
        {
          finishingCardId: this.finishingCard?.id,
          finishingCardDetails: this.finishingCard
            ? { suit: this.finishingCard.suit, value: this.finishingCard.value }
            : null,
        },
        "✨ Upcard / finishing card selected for the round",
      );
    }
  }

  private shuffleDiscardIntoDeck(): void {
    if (this.discardPile.length === 0) {
      // Guard: nothing left to recycle, so drawing cannot proceed. Surface it
      // loudly instead of silently leaving an empty deck behind.
      logger.error(
        { gameId: this.gameId, round: this.currentRound },
        "🚨 Deck exhausted with an empty discard pile — no cards available to recycle",
      );
      return;
    }

    // Keep top card in discard
    const topCard = this.discardPile.pop()!;

    // Move rest to draw pile
    this.drawPile.push(...this.discardPile);
    this.discardPile = [topCard];

    // Shuffle and flip cards face down
    for (const card of this.drawPile) {
      card.isFaceUp = false;
    }
    this.shuffleDeck();

    this.deckRecycleCount++;

    const payload = {
      gameId: this.gameId,
      recycledCount: this.drawPile.length,
      deckTopId: this.drawPile[this.drawPile.length - 1]?.id,
      recycleCount: this.deckRecycleCount,
    };
    if (this.deckRecycleCount > ServerGameState.DECK_RECYCLE_WARN_THRESHOLD) {
      logger.error(
        {
          ...payload,
          threshold: ServerGameState.DECK_RECYCLE_WARN_THRESHOLD,
        },
        "🚨 Deck reshuffled abnormally often this round — possible stalled game",
      );
    } else {
      logger.info(
        payload,
        "🔄 Empty main deck safety fallback triggered: Shuffled discard pile back into deck",
      );
    }
  }

  /** Metric: times the discard pile was reshuffled into the deck this round. */
  getDeckRecycleCount(): number {
    return this.deckRecycleCount;
  }

  // ==========================================================================
  // ROUND MANAGEMENT
  // ==========================================================================

  /**
   * Calculate scores when a round ends
   */

  private calculateRoundScores(
    winnerId: string,
    usedFinishingCard: boolean,
    openedAndFinished: boolean,
  ): Map<string, number> {
    const hands = new Map<string, readonly CardData[]>();
    for (const playerId of this.playerOrder) {
      hands.set(playerId, this.getPlayerHand(playerId));
    }

    return scoreRound(
      this.playerOrder,
      winnerId,
      hands,
      (playerId) => this.playersOpened.has(playerId),
      { usedFinishingCard, openedAndFinished },
    );
  }

  /**
   * Calculate deadwood for a specific player
   */
  private calculatePlayerDeadwood(playerId: string): number {
    return calculateHandPenalty(
      this.playersOpened.has(playerId),
      this.getPlayerHand(playerId),
    );
  }

  private applyPredictionScoring(
    winnerId: string,
    roundScores: Map<string, number>,
  ): void {
    // Stake is based on the streak *before* this round's result, so bonuses are
    // applied first and the streak map is updated afterwards.
    applyPredictionBonuses(
      this.playerOrder,
      winnerId,
      roundScores,
      this.roundPredictions,
      this.predictionStreaks,
    );

    for (const playerId of this.playerOrder) {
      if (!this.roundPredictions.get(playerId)) continue;
      this.predictionStreaks.set(
        playerId,
        nextPredictionStreak(
          this.predictionStreaks.get(playerId) || 0,
          playerId === winnerId,
        ),
      );
    }
  }

  registerPrediction(playerId: string): {
    success: boolean;
    error?: GameError;
  } {
    if (!this.isPredictionWindowOpen()) {
      return {
        success: false,
        error: createError(
          ErrorCode.INVALID_MOVE,
          "Prediction window is closed",
        ),
      };
    }
    if (this.roundPredictions.has(playerId)) {
      return {
        success: false,
        error: createError(
          ErrorCode.INVALID_MOVE,
          "Already registered a prediction",
        ),
      };
    }
    this.roundPredictions.set(playerId, true);
    this.logMutation("PREDICT_WIN", playerId);
    return { success: true };
  }

  isPredictionWindowOpen(): boolean {
    return (
      this.turnNumber < this.playerOrder.length && !this.predictionRevealed
    );
  }

  isPredictionRevealed(): boolean {
    return this.predictionRevealed;
  }

  getPredictionRevealData(): {
    predictors: Array<{ playerId: string; playerName: string }>;
  } {
    const predictors: Array<{ playerId: string; playerName: string }> = [];
    for (const [playerId, predicted] of this.roundPredictions) {
      if (predicted) {
        predictors.push({
          playerId,
          playerName: this.playerNames.get(playerId) || "Unknown",
        });
      }
    }
    return { predictors };
  }

  /**
   * Handle round end logic
   */
  handleRoundEnd(
    winnerId: string,
    usedFinishingCard: boolean = false,
    openedAndFinished: boolean = false,
  ): {
    roundScores: Map<string, number>;
    cumulativeScores: Map<string, number>;
    isFinalRound: boolean;
  } {
    // Calculate round scores
    const roundScores = this.calculateRoundScores(
      winnerId,
      usedFinishingCard,
      openedAndFinished,
    );

    // Apply prediction bonuses/penalties
    this.applyPredictionScoring(winnerId, roundScores);
    // Store winner
    this.roundWinners.set(this.currentRound, winnerId);

    // Update cumulative scores
    roundScores.forEach((score, playerId) => {
      const current = this.cumulativeScores.get(playerId) || 0;
      this.cumulativeScores.set(playerId, current + score);
    });

    return {
      roundScores,
      cumulativeScores: new Map(this.cumulativeScores), // Return copy
      isFinalRound: this.currentRound >= this.totalRounds,
    };
  }

  /**
   * Start a new round
   */
  startNewRound(): void {
    if (this.currentRound > this.totalRounds) {
      throw new Error("Cannot start new round - game is over");
    }

    this.currentRound++;

    // Reset round-specific state
    this.resetForNewRound();
    this.logMutation("START_NEW_ROUND", "system", {
      newRound: this.currentRound,
    });
    this.incrementVersion();
  }
  private resetForNewRound(): void {
    this.drawPile = [];
    this.discardPile = [];
    this.deckRecycleCount = 0;
    this.finishingCard = null;
    this.finishingCardDrawn = false;
    this.drewFromDiscard = false;
    this.discardCardDrawnId = null;
    this.undoSnapshot = null;
    this.finishingCardDrewByPlayerId = null;
    this.jokerDiscardPending = false;

    this.openedThisTurn = false;
    this.addedToOpponentMeldThisTurn = false;

    this.playerHands.clear();
    this.playerMelds.clear();
    this.playersOpened.clear();

    this.roundPredictions.clear();
    this.predictionRevealed = false;

    const totalPlayers = this.playerOrder.length;
    const startingIndex = (this.currentRound - 1) % totalPlayers;
    this.currentPlayerIndex = startingIndex;
    this.phase = GamePhase.MELD;
    this.turnNumber = 0;

    this.initializeDecks();
    this.dealInitialHands();
    this.selectFinishingCard();
  }
}
