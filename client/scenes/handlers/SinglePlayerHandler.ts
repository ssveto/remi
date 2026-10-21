// client/scenes/handlers/
// .ts
import * as Phaser from "phaser";
import { Card } from "../../lib/card";
import { Remi } from "../../lib/remi";
import { GameEventType } from "../../lib/game-event";
import type {
  CardAddedToMeldEvent,
  CardDiscardedEvent,
  CardDrawnEvent,
  GameEventMap,
  GameOverEvent,
  GameStartedEvent,
  MeldsLaidDownEvent,
  PhaseChangedEvent,
  PlayerTurnStartedEvent,
  PredictionRevealEvent,
  TurnEndedEvent,
} from "../../lib/game-event";
import { UIHelpers } from "../../lib/ui-helpers";

// Import managers
import {
  HandManager,
  MeldManager,
  PlayerIconManager,
  DragDropManager,
  AIManager,
  AI_TIMING,
  CardGameObject,
  HAND_LAYOUT,
  PlayerMeld,
} from "../managers";
import {
  GamePhase,
  MoveValidator,
  ErrorCode,
  ERROR_MESSAGES,
  calculateRoundScores as scoreRound,
  cardsToCardData,
  calculateHandPenalty as calculateHandPenaltyShared,
} from "@shared/index";
import { SinglePlayerUndo } from "../../lib/single-player-undo";
import { snapPx, snapTweenPosition } from "../managers/hand-layout";

// =============================================================================
// TYPES
// =============================================================================

interface RoundResults {
  round: number;
  winner: number;
  scores: number[];
  totalScores: Map<number, number>;
}

interface FinalResults {
  winner: number;
  totalScores: Map<number | string, number>;
}

export interface GameSceneInterface {
  // Phaser scene
  scale: Phaser.Scale.ScaleManager;
  add: Phaser.GameObjects.GameObjectFactory;
  tweens: Phaser.Tweens.TweenManager;
  time: Phaser.Time.Clock;

  // Managers
  handManager: HandManager;
  meldManager: MeldManager;
  playerIconManager: PlayerIconManager;
  dragDropManager: DragDropManager;
  aiManager: AIManager;

  // Game objects
  discardPileSprite: Phaser.GameObjects.Image | null;
  finishingCardSprite: Phaser.GameObjects.Image | null;

  // State
  isMyTurn: boolean;
  currentPhase: GamePhase;
  setTurnNumber: (number: number) => void;

  addRoundScore: (playerId: number | string, score: number) => void;
  setCurrentRound: (round: number) => void;
  //showRoundResults: (results: RoundResults) => void;
  showFinalResults: (results: FinalResults) => void;
  showRoundEndBanner?(winnerName: string): void;
  hideRoundEndBanner?(): void;
  triggerVictoryCelebration: () => void;
  updateScoreDisplay?: () => void;
  getTotalScores: () => Map<number | string, number>; // ADD THIS LINE

  // Prediction ("guess the round") UI hooks
  setPredictionRevealed?: (value: boolean) => void;
  resetPredictionUI?: () => void;

  showUndoOption: (
    cardGO: CardGameObject,
    onUndo: () => void,
    onCancel: () => void,
  ) => void;
  showFinishingCardUndoOption: (
    cardGO: CardGameObject,
    onUndo: () => void,
    onCancel: () => void,
  ) => void;

  // Methods
  showMessage: (text: string, duration?: number) => void;
  updatePhaseUI: () => void;
  updateMeldUI: () => void;
  createDrawPile: () => void;
  createDiscardPile: () => void;
  createFinishingCardDisplay: () => void;
  destroyDrawPile: () => void;
  destroyDiscardPile: () => void;
  destroyFinishingCard: () => void;

  // Setters for state
  setIsMyTurn: (value: boolean) => void;
  setCurrentPhase: (phase: GamePhase) => void;
  getTurnNumber: () => number;
}

export interface SinglePlayerConfig {
  numPlayers?: number;
  numRounds?: number; // ADD
  /** Enable the "guess the round" prediction bet (defaults to on). */
  predictionEnabled?: boolean;
  layout: {
    DRAW_PILE: { x: number; y: number };
    DISCARD_PILE: { x: number; y: number };
    FINISHING_CARD: { x: number; y: number };
  };
}

// =============================================================================
// SINGLE PLAYER HANDLER
// =============================================================================

/**
 * Handles all single-player game logic, events, and AI coordination.
 *
 * Responsibilities:
 * - Setting up game logic (Remi) and event listeners
 * - Handling all game events (card draws, melds, discards, etc.)
 * - Coordinating with AIManager for AI turns
 * - Managing undo/snapshot state
 * - Handling game over
 */
export class SinglePlayerHandler {
  private gameScene: GameSceneInterface;
  private config: SinglePlayerConfig;

  // Game logic
  private logic: Remi | null = null;
  // Unsubscribe callbacks returned by logic.on(...). Kept so destroy() can
  // detach every handler instead of leaking them for the life of the scene.
  private logicUnsubscribers: Array<() => void> = [];

  // Undo state
  private undoEnabled: boolean = false;

  private undo = new SinglePlayerUndo();
  private discardCardDrawn: Card | null = null;
  private jokerBonusPending: boolean = false;

  constructor(gameScene: GameSceneInterface, config: SinglePlayerConfig) {
    this.gameScene = gameScene;
    this.config = config;
  }

  private currentRound: number = 1;
  private totalRounds: number = 3;

  // ===========================================================================
  // PUBLIC API
  // ===========================================================================

  /**
   * Initialize and start a new single-player game
   */
  setup(): void {
    console.log("🎮 Setting up single-player mode");

    // Initialize game logic
    this.logic = new Remi();

    const { width, height } = this.gameScene.scale;

    // Subscribe to events
    this.setupEventListeners();

    // Initialize AI via manager
    this.gameScene.aiManager.initialize();

    // Start game
    const numPlayers = this.config.numPlayers ?? 4; // Change default to 4 to match GameScene
    this.totalRounds = this.config.numRounds ?? 3; // Use from config
    this.logic.newGame(numPlayers, 0, {
      predictionEnabled: this.config.predictionEnabled ?? true,
    });

    // Initialize meld storage
    this.gameScene.meldManager.initializeForPlayers(numPlayers);

    this.gameScene.setIsMyTurn(true);

    console.log("✅ Single-player game started");
  }

  /**
   * Get the game logic instance
   */
  getLogic(): Remi | null {
    return this.logic;
  }

  /**
   * Check if player has opened (laid melds)
   */
  hasPlayerOpened(playerIndex: number = 0): boolean {
    return this.logic?.hasPlayerOpened(playerIndex) ?? false;
  }

  /**
   * Get current meld score
   */
  // getCurrentScore(): number {
  //   return this.logic?.currentScore() ?? 0;
  // }

  /**
   * Get player melds data
   */
  getPlayerMelds(playerIndex: number): Card[][] {
    return this.logic?.getPlayerMelds(playerIndex) ?? [];
  }

  // ===========================================================================
  // PREDICTION ("guess the round")
  // ===========================================================================

  /** Whether the bet feature is enabled for this game. */
  isPredictionEnabled(): boolean {
    return this.logic?.isPredictionEnabled() ?? false;
  }

  /** Whether the human (player 0) has already bet or skipped this round. */
  hasPredicted(): boolean {
    return this.logic?.hasPredicted(0) ?? false;
  }

  /** Register the human's "I will win this round" bet. */
  predictWin(): boolean {
    return this.logic?.registerPrediction(0) ?? false;
  }

  /** Explicitly decline the bet for the human. */
  skipPrediction(): void {
    this.logic?.skipPrediction(0);
  }

  /** Current prediction streak for a player. */
  getPredictionStreak(playerIndex: number): number {
    return this.logic?.getPredictionStreak(playerIndex) ?? 0;
  }

  /**
   * Clean up handler
   */
  destroy(): void {
    this.gameScene.aiManager.cancelTurn(); // ensure this stops any scheduled AI actions
    // Detach every logic listener; the Remi instance may otherwise outlive the
    // scene and keep calling into destroyed UI.
    for (const unsubscribe of this.logicUnsubscribers) unsubscribe();
    this.logicUnsubscribers = [];
    if (this.logic) {
      this.logic = null;
    }
    this.undoEnabled = false;
    this.currentRound = 1;
  }

  // ===========================================================================
  // USER ACTIONS
  // ===========================================================================

  /**
   * Handle draw pile click
   */
  handleDrawPileClick(): boolean {
    if (!this.logic) return false;
    return this.logic.drawCard(0);
  }

  /**
   * Handle discard pile click (draw from discard)
   */
  handleDiscardPileClick(): boolean {
    if (!this.logic) return false;
    this.undo.saveSnapshot(this.logic);
    this.undoEnabled = true;
    const result = this.logic.drawFromDiscard(0);
    if (result) {
      const hand = this.logic.getPlayerHand(0);
      this.discardCardDrawn = hand[hand.length - 1]; // last card = just drawn
      this.undo.setDiscardCard(this.discardCardDrawn);
      this.undo.setDrewFromDiscard(true);
    }

    return result;
  }

  /**
   * Handle finishing card click
   */
  handleFinishingCardClick(): boolean {
    if (!this.logic) return false;

    if (this.logic.hasPlayerOpened(0)) {
      this.gameScene.showMessage(
        "You can't take the finishing card if you already have melds!",
      );
      return false;
    }

    this.undo.saveSnapshot(this.logic);

    this.undoEnabled = true;
    return this.logic.takeFinishingCard(0);
  }

  /**
   * Handle discard drop
   */
  handleDiscard(card: Card, cardGO: CardGameObject): boolean {
    const { width, height } = this.gameScene.scale;
    if (!this.logic) return false;

    // Check 1: Drew from discard but didn't use the card
    if (this.discardCardDrawn) {
      const cardWasUsed = this.checkIfDiscardCardWasUsed();
      if (!cardWasUsed) {
        this.gameScene.showUndoOption(
          cardGO,
          () => this.executeUndo(),
          () =>
            this.gameScene.showMessage(
              "Moras ili odigrati uzetu kartu ili se vratiti na pocetak poteza!",
              10000,
            ),
        );
        return false; // Don't discard yet
      }
    }

    // Check 2: Drew finishing card but won't finish
    if (this.logic.hasDrawnFinishingCard()) {
      const handSize = this.gameScene.handManager.getHandCards().length;
      if (handSize > 1) {
        this.gameScene.showFinishingCardUndoOption(
          cardGO,
          () => this.executeFinishingCardUndo(),
          () =>
            this.gameScene.showMessage(
              "Moras ili zavrsiti igru ili se vratiti na pocetak poteza!",
              10000,
            ),
        );
        return false; // Don't discard yet
      }
    }
    // Check 3: Never allow a discard that would leave only jokers in hand.
    if (
      MoveValidator.wouldLeaveOnlyJokers(this.logic.getPlayerHand(0), card.id)
    ) {
      this.gameScene.showMessage(ERROR_MESSAGES[ErrorCode.JOKER_LAST_CARD]);
      return false;
    }

    const success = this.logic.discardCard(0, card);

    if (success) {
      cardGO.disableInteractive();

      // Remove from hand arrays (but don't destroy yet - we'll animate first)
      this.gameScene.handManager.removeCard(card);

      // Update hand display immediately to close the gap
      this.gameScene.handManager.updateHandDisplay();
      this.gameScene.handManager.updateHandDropZones();

      // Get the frame for the discarded card now (before any state changes)
      const cardFrame = this.gameScene.handManager.getCardFrame(card);

      // Animate the card to discard pile
      this.gameScene.tweens.add({
        targets: cardGO,
        x: snapPx(width * this.config.layout.DISCARD_PILE.x),
        y: snapPx(height * this.config.layout.DISCARD_PILE.y),
        duration: 150,
        ease: "Power2",
        onUpdate: () => snapTweenPosition(cardGO),
        onComplete: () => {
          // Show the discarded card on the pile
          if (this.gameScene.discardPileSprite) {
            this.gameScene.discardPileSprite
              .setFrame(cardFrame)
              .setVisible(true);
          }
          // Destroy the animated card
          this.gameScene.handManager.destroyCardSafely(cardGO);
        },
      });

      if (this.logic.jokerDiscardPending) {
        this.jokerBonusPending = true;
        this.gameScene.showMessage("Odloži još jednu kartu (joker bonus)");
        return true;
      }

      this.gameScene.playerIconManager.updateAll();
      this.undoEnabled = false;
      this.discardCardDrawn = null;
      this.undo.clear();
      return true;
    }

    return false;
  }

  /**
   * Handle add card to meld
   */
  handleAddToMeld(card: Card, meldOwner: number, meldIndex: number): boolean {
    if (!this.logic) return false;
    return this.logic.addCardToMeld(0, card, meldOwner, meldIndex);
  }

  /**
   * Handle laying melds
   */
  handleLayMelds(selectedCards: Card[]): boolean {
    if (!this.logic) return false;

    const validation = this.logic.validateMelds(0, selectedCards);

    if (!validation.validMelds || validation.validMelds.length === 0) {
      this.gameScene.showMessage("Invalid melds");
      return false;
    }

    if (!this.logic.hasPlayerOpened(0) && validation.totalScore < 51) {
      this.gameScene.showMessage("Need at least 51 points to open");
      return false;
    }

    // Check must keep one card for discard
    const handSize = this.gameScene.handManager.getHandCards().length;
    if (handSize === selectedCards.length) {
      this.gameScene.showMessage("Must keep at least one card to discard");
      return false;
    }

    return this.logic.layDownMelds(0, validation.validMelds);
  }

  /**
   * Handle hand reorder
   */
  handleReorderHand(fromIndex: number, toIndex: number): void {
    this.logic?.reorderHand(0, fromIndex, toIndex);
  }

  /**
   * Execute undo (if available)
   */
  private executeUndo(): void {
    const snap = this.undo.getSnapshot();
    if (!this.logic || !snap) return;

    const initialMeldsCount = snap.melds.length;
    this.gameScene.meldManager.clearMeldsAfterIndex(0, initialMeldsCount);

    this.logic.restoreTurnState(snap);

    this.updateDiscardPileVisual();
    const restoredHand = this.logic.getPlayerHand(0);
    this.gameScene.handManager.setHand(restoredHand);

    this.gameScene.time.delayedCall(300, () => {
      const success = this.logic?.drawCard(0);
      if (success) {
        this.gameScene.showMessage("Drew from deck instead");
        this.discardCardDrawn = null;
        this.undo.clear();
      }
    });
  }

  private executeFinishingCardUndo(): void {
    const snap = this.undo.getSnapshot();
    if (!this.logic || !snap) return;

    const initialMeldsCount = snap.melds.length;
    this.gameScene.meldManager.clearMeldsAfterIndex(0, initialMeldsCount);

    const finishingCardToRestore = snap.finishingCard;
    this.logic.restoreTurnState(snap);

    const restoredHand = this.logic.getPlayerHand(0);
    this.gameScene.handManager.setHand(restoredHand);

    if (finishingCardToRestore && this.gameScene.finishingCardSprite) {
      this.gameScene.finishingCardSprite.setVisible(true);
    }

    this.gameScene.time.delayedCall(300, () => {
      this.logic?.drawCard(0);
      this.gameScene.showMessage("Drew from deck instead");
      this.undo.clear();
      this.undoEnabled = false;
      this.discardCardDrawn = null;
    });
  }

  /**
   * Check if undo is available
   */
  canUndo(): boolean {
    return this.undoEnabled && this.undo.hasSnapshot();
  }

  // ===========================================================================
  // PRIVATE - EVENT SETUP
  // ===========================================================================

  private setupEventListeners(): void {
    if (!this.logic) return;

    // Reset any previous subscriptions (setup() may be called again).
    for (const unsubscribe of this.logicUnsubscribers) unsubscribe();
    this.logicUnsubscribers = [];

    const on = <T extends GameEventType>(
      event: T,
      handler: (e: GameEventMap[T]) => void,
    ): void => {
      this.logicUnsubscribers.push(this.logic!.on(event, handler));
    };

    on(GameEventType.GAME_STARTED, (e) => this.onGameStarted(e));
    on(GameEventType.CARD_DRAWN_FROM_DECK, (e) => this.onCardDrawn(e));
    on(GameEventType.CARD_DRAWN_FROM_DISCARD, (e) =>
      this.onCardDrawnFromDiscard(e),
    );
    on(GameEventType.FINISHING_CARD, (e) => this.onFinishingCardDrawn(e));
    on(GameEventType.CARD_DISCARDED, (e) => this.onCardDiscarded(e));
    on(GameEventType.MELDS_LAID_DOWN, (e) => this.onMeldsLaidDown(e));
    on(GameEventType.CARD_ADDED_TO_MELD, (e) => this.onCardAddedToMeld(e));
    on(GameEventType.PHASE_CHANGED, (e) => this.onPhaseChanged(e));
    on(GameEventType.TURN_ENDED, (e) => this.onTurnEnded(e));
    on(GameEventType.PLAYER_TURN_STARTED, (e) => this.onPlayerTurnStarted(e));
    on(GameEventType.PREDICTION_REVEAL, (e) => this.onPredictionReveal(e));
    on(GameEventType.GAME_OVER, (e) => this.onGameOver(e));
  }

  // ===========================================================================
  // PRIVATE - EVENT HANDLERS
  // ===========================================================================

  private onGameStarted(_event: GameStartedEvent): void {
    const { width, height } = this.gameScene.scale;
    console.log("🎲 Game started event received");

    // New round: re-arm the prediction prompt if the bet is enabled.
    this.gameScene.resetPredictionUI?.();

    this.gameScene.destroyDrawPile();
    this.gameScene.destroyDiscardPile();
    this.gameScene.destroyFinishingCard();
    // Create game board elements
    this.gameScene.createDrawPile();
    this.gameScene.createDiscardPile();
    this.gameScene.createFinishingCardDisplay();

    // Create discard drop zone
    this.gameScene.dragDropManager.createDiscardDropZone({
      x: width * this.config.layout.DISCARD_PILE.x,
      y: height * this.config.layout.DISCARD_PILE.y,
    });

    // Create player icons
    this.gameScene.playerIconManager.createIcons();

    // Set initial hand
    const hand = this.logic!.getPlayerHand(0);
    this.gameScene.handManager.setHand(hand);

    // The engine starts every round in MELD phase — the round's starting player
    // was dealt the extra "first draw" card (15 cards), so there is no draw to
    // make on their opening turn. Mirror that phase into the UI or the client
    // stays in DRAW and blocks the starter's discard.
    this.gameScene.setCurrentPhase(this.logic!.getState().phase);

    // Show initial discard pile card (Remi starts with one card on discard pile)
    this.updateDiscardPileVisual();

    this.gameScene.updatePhaseUI();
    this.gameScene.updateScoreDisplay?.();
  }

  private onCardDrawn(event: CardDrawnEvent): void {
    const { width, height } = this.gameScene.scale;
    if (event.playerIndex !== 0) return;

    const card = event.card;
    this.gameScene.handManager.addCard(
      card,
      width * this.config.layout.DRAW_PILE.x,
      height * this.config.layout.DRAW_PILE.y,
    );
    this.gameScene.playerIconManager.updateAll();

    this.gameScene.setCurrentPhase(GamePhase.MELD);
    this.gameScene.updatePhaseUI();
    this.gameScene.updateMeldUI();
  }

  private onCardDrawnFromDiscard(event: CardDrawnEvent): void {
    const { width, height } = this.gameScene.scale;

    if (event.playerIndex !== 0) return;

    const card = event.card;
    this.gameScene.handManager.addCard(
      card,
      width * this.config.layout.DISCARD_PILE.x,
      height * this.config.layout.DISCARD_PILE.y,
    );

    // Update discard pile visual after animation
    this.gameScene.time.delayedCall(HAND_LAYOUT.ANIMATION_DURATION, () => {
      this.updateDiscardPileVisual();
    });

    this.gameScene.setCurrentPhase(GamePhase.MELD);
    this.gameScene.updatePhaseUI();
    this.gameScene.updateMeldUI();
  }

  private onFinishingCardDrawn(event: CardDrawnEvent): void {
    const { width, height } = this.gameScene.scale;

    if (event.playerIndex !== 0) return;

    const card = event.card;
    this.gameScene.handManager.addCard(
      card,
      width * this.config.layout.FINISHING_CARD.x,
      height * this.config.layout.FINISHING_CARD.y,
    );

    // Hide finishing card sprite
    if (this.gameScene.finishingCardSprite) {
      this.gameScene.finishingCardSprite.setVisible(false);
    }

    this.gameScene.showMessage(
      "Drew finishing card - you must go all out this turn!",
    );
  }

  private onCardDiscarded(event: CardDiscardedEvent): void {
    // For player 0, the visual is handled in handleDiscard's tween onComplete
    // For AI players, we need to update the visual here
    if (event.playerIndex !== 0) {
      this.updateDiscardPileVisual();
      this.gameScene.playerIconManager.updateCardCount(event.playerIndex);
      this.gameScene.playerIconManager.highlightCardCountChange(
        event.playerIndex,
        false,
      );
    }
  }

  private onMeldsLaidDown(event: MeldsLaidDownEvent): void {
    const { playerIndex, melds } = event;

    // Get existing meld count to calculate correct index
    const existingMeldsCount =
      this.gameScene.meldManager.getPlayerMelds(playerIndex).length;

    // If human player, detach the laid cards from hand and hand their sprites
    // to the meld table instead of destroying and re-creating them.
    let spriteOverrides: Map<string, Phaser.GameObjects.Image> | undefined;
    if (playerIndex === 0) {
      const meldCardIds = new Set<string>(melds.flat().map((c) => c.id));
      const sprites =
        this.gameScene.handManager.removeCardsByIds(meldCardIds) ?? [];
      spriteOverrides = new Map(
        sprites.map((sprite) => [
          (sprite.cardData as Card).id,
          sprite as Phaser.GameObjects.Image,
        ]),
      );
    }

    melds.forEach((meld: Card[], idx: number) => {
      const meldIndex = existingMeldsCount + idx; // Offset by existing melds
      const isLast = idx === melds.length - 1;
      this.gameScene.meldManager.createMeldVisual(
        playerIndex,
        meld,
        meldIndex,
        !isLast,
        spriteOverrides,
      );
    });

    this.gameScene.updateMeldUI();
    this.gameScene.playerIconManager.updateMeldStatus(playerIndex, true);

    // Flash indicator for AI
    if (playerIndex !== 0) {
      this.gameScene.playerIconManager.flashMeldIndicator(playerIndex);
    }
  }

  private onCardAddedToMeld(event: CardAddedToMeldEvent): void {
    const { playerIndex, card, meldOwner, meldIndex, replacedJoker } = event;

    const meld = this.gameScene.meldManager.getMeld(meldOwner, meldIndex);
    if (!meld) {
      console.error("Meld not found");
      return;
    }

    // 1. Get the meld data from logic layer
    const rawMeldData =
      this.logic?.getPlayerMelds(meldOwner)?.[meldIndex] ?? [];

    // 2. CLONE the data to avoid "frozen" state issues
    const sortedMeldData = [...rawMeldData];

    if (sortedMeldData.length > 0) {
      // Check if all cards have the same suit (indicating a Run)
      const nonJokers = sortedMeldData.filter(
        (c: Card) => !c.suit.includes("JOKER"),
      );

      // Detect if it's a RUN (all non-jokers have the same suit)
      const isRun =
        nonJokers.length > 0 &&
        nonJokers.every((c: Card) => c.suit === nonJokers[0].suit);

      sortedMeldData.sort((a: Card, b: Card) => {
        // Handle Jokers: If comparing Joker vs Non-Joker, we need a strategy.
        // Strategy: Treat Joker as having a value that fits the sequence?
        // For simplicity in the View Layer: Sort non-jokers, then append/prepend jokers?
        // BETTER: Try to sort naturally, but if one is Joker, we handle it specially.

        const aIsJoker = a.suit.includes("JOKER");
        const bIsJoker = b.suit.includes("JOKER");

        // If both are Jokers, sort by suit/color
        if (aIsJoker && bIsJoker) return a.suit.localeCompare(b.suit);

        // If only one is Joker
        if (aIsJoker && !bIsJoker) return 1; // Push Jokers to end
        if (!aIsJoker && bIsJoker) return -1;

        // Normal Card Comparison
        if (isRun) {
          // RUN: Sort by Value (Ascending)
          return a.value - b.value;
        } else {
          // SET: Sort by Suit (Bridge Order), then Value
          const suitOrder: Record<string, number> = {
            CLUB: 0,
            DIAMOND: 1,
            HEART: 2,
            SPADE: 3,
          };

          const suitDiff =
            (suitOrder[a.suit] || 99) - (suitOrder[b.suit] || 99);
          if (suitDiff !== 0) return suitDiff;

          return a.value - b.value;
        }
      });
    }

    if (playerIndex === 0) {
      // HUMAN adding a card
      const cardGO = this.gameScene.handManager.removeCard(card);
      if (!cardGO) {
        console.error("Card not found in hand:", card.id);
        return;
      }

      if (replacedJoker) {
        const result = this.gameScene.meldManager.handleJokerReplacement(
          meld,
          cardGO,
          card,
          replacedJoker,
          sortedMeldData, // Pass sorted data
        );
        if (result) {
          this.gameScene.handManager.addCard(
            replacedJoker,
            result.jokerStartPosition.x,
            result.jokerStartPosition.y,
          );
        }
      } else {
        this.gameScene.meldManager.addCardToMeldVisual(
          meld,
          cardGO,
          card,
          sortedMeldData,
        );
      }

      this.gameScene.handManager.updateHandDisplay();
      this.gameScene.handManager.updateHandDropZones();

      if (this.gameScene.handManager.getHandCards().length === 0) {
        this.gameScene.time.delayedCall(500, () => {
          this.logic?.checkGameOver();
        });
      }
    } else {
      // AI adding a card
      if (meldOwner === 0) {
        // AI adding to MY meld
        const startPos = { x: 100 + playerIndex * 200, y: 100 };
        const cardSprite = this.gameScene.handManager.createCardSprite(
          card,
          startPos.x,
          startPos.y,
        );

        if (replacedJoker) {
          const result = this.gameScene.meldManager.handleJokerReplacement(
            meld,
            cardSprite,
            card,
            replacedJoker,
            sortedMeldData,
          );
          this.gameScene.showMessage(`AI replaced your Joker!`);
        } else {
          this.gameScene.meldManager.addCardToMeldVisual(
            meld,
            cardSprite,
            card,
            sortedMeldData,
          );
          this.gameScene.showMessage(`AI added card to your meld!`);
        }
      } else {
        const startPos = { x: 100 + playerIndex * 200, y: 100 };
        const cardSprite = this.gameScene.handManager.createCardSprite(
          card,
          startPos.x,
          startPos.y,
        );

        // 2. Add to visual manager
        this.gameScene.meldManager.addCardToMeldVisual(
          meld,
          cardSprite,
          card,
          sortedMeldData,
        );

        // 3. Handle Visibility: Hide if we aren't currently viewing this opponent
        const isThisPlayerDisplayed =
          this.gameScene.meldManager.getDisplayedOpponentIndex() ===
          playerIndex;

        if (!isThisPlayerDisplayed) {
          cardSprite.setVisible(false);
        }
      }

      this.gameScene.playerIconManager.updateCardCount(playerIndex);
    }

    this.gameScene.meldManager.refreshMeldViewIfOpen((pi) =>
      this.getPlayerMelds(pi),
    );
  }

  private onPhaseChanged(event: PhaseChangedEvent): void {
    this.gameScene.setCurrentPhase(event.newPhase);
    this.gameScene.setTurnNumber(this.logic?.getState().turnNumber ?? 0);
    this.gameScene.updatePhaseUI();
    this.gameScene.updateMeldUI();

    // Highlight discard zone when appropriate
    const shouldHighlight =
      this.gameScene.isMyTurn &&
      (event.newPhase === GamePhase.DISCARD ||
        event.newPhase === GamePhase.MELD);
  }

  private onTurnEnded(_event: TurnEndedEvent): void {
    // Turn ended - reset undo state
    this.undoEnabled = false;
    this.discardCardDrawn = null;
    this.undo.clear();
    this.jokerBonusPending = false;
  }

  private onPlayerTurnStarted(event: PlayerTurnStartedEvent): void {
    const { playerIndex } = event;

    // Keep the client phase in lockstep with the engine, including the opening
    // turn of a round where the starting player is already in MELD.
    if (event.phase) {
      this.gameScene.setCurrentPhase(event.phase);
    }

    this.gameScene.setIsMyTurn(playerIndex === 0);
    this.gameScene.setTurnNumber(this.logic?.getState().turnNumber ?? 0);
    this.gameScene.updatePhaseUI();
    this.gameScene.playerIconManager.setCurrentPlayer(playerIndex);

    if (playerIndex !== 0) {
      // AI turn
      this.gameScene.playerIconManager.pulseIcon(playerIndex);
      this.gameScene.time.delayedCall(AI_TIMING.TURN_PAUSE, () => {
        this.gameScene.aiManager.runTurn();
      });
    }
  }

  private onPredictionReveal(event: PredictionRevealEvent): void {
    const predictorIds = new Set(event.predictors.map((i) => String(i)));
    this.gameScene.playerIconManager.updatePredictions(predictorIds, "0");
    this.gameScene.setPredictionRevealed?.(true);
  }

  private onGameOver(event: GameOverEvent): void {
    const { winner, usedFinishingCard, openedAndFinished } = event;
    if (!this.logic) return;
    const numPlayers = this.logic.getState().numPlayers || 3;

    // Cancel any pending AI turns to prevent updates to destroyed UI
    this.gameScene.aiManager.cancelTurn();

    // Base round scoring is shared with the server so the two modes cannot
    // drift; prediction bonuses are layered on top by the engine.
    const players = Array.from({ length: numPlayers }, (_, i) => i);
    const hands = new Map(
      players.map((i) => [i, cardsToCardData(this.logic!.getPlayerHand(i))]),
    );
    const scoreMap = scoreRound(
      players,
      winner,
      hands,
      (i) => this.logic!.hasPlayerOpened(i),
      { usedFinishingCard, openedAndFinished },
    );
    const roundScores = players.map((i) => scoreMap.get(i) ?? 0);

    this.logic.applyPredictionScoring(winner, roundScores);

    for (let i = 0; i < numPlayers; i++) {
      // Update GameScene with round scores
      this.gameScene.addRoundScore(i, roundScores[i]);
    }

    // Update the handler's round tracking
    this.currentRound++;

    if (this.currentRound <= this.totalRounds) {
      // Show message about next round
      const winnerName = winner === 0 ? "Igrac" : `Bot ${winner + 1}`;
      this.gameScene.showRoundEndBanner?.(winnerName);

      // Wait a moment, then start next round
      this.gameScene.time.delayedCall(3000, () => {
        console.log(
          `🎮 Starting round ${this.currentRound} of ${this.totalRounds}`,
        );
        this.gameScene.setCurrentRound(this.currentRound);
        this.gameScene.hideRoundEndBanner?.();

        // Reset logic for new round - ONLY called here after delay!
        this.resetForNewRound();
      });
    } else {
      // Game is completely over - show final results
      this.gameScene.showMessage("Game Over!", 3000);

      if (winner === 0) {
        this.gameScene.triggerVictoryCelebration();
      }

      const finalResults = {
        winner,
        totalScores: this.gameScene.getTotalScores(),
      };
      this.gameScene.showFinalResults(finalResults);
    }
  }

  private resetForNewRound(): void {
    if (!this.logic) return;

    // Cancel any pending AI turns first
    this.gameScene.aiManager.cancelTurn();

    // Reinitialize AI manager with correct player count
    const numPlayers = this.config.numPlayers ?? 4;
    this.gameScene.aiManager.initializeForPlayers(numPlayers, 0);

    // Clear meld visuals + hide opponent panel (icons are rebuilt by onGameStarted)
    this.gameScene.handManager.clearHand();
    this.gameScene.meldManager.clearAllMelds();
    this.gameScene.meldManager.hideOpponentMelds();

    // Start new game — onGameStarted handles ALL board/pile/hand/icon recreation.
    // Rotate the starting player each round, mirroring the server.
    const startingPlayer = (this.currentRound - 1) % numPlayers;
    this.logic.newGame(numPlayers, startingPlayer, {
      predictionEnabled: this.config.predictionEnabled ?? true,
    });
  }

  /**
   * Calculates the total penalty value of cards remaining in a player's hand.
   * This is called at the end of a round.
   */
  public calculateHandPenalty(playerIndex: number): number {
    if (!this.logic) return 0;

    return calculateHandPenaltyShared(
      this.logic.hasPlayerOpened(playerIndex),
      cardsToCardData(this.logic.getPlayerHand(playerIndex)),
    );
  }

  // ===========================================================================
  // PRIVATE - HELPERS
  // ===========================================================================

  private updateDiscardPileVisual(): void {
    if (!this.logic || !this.gameScene.discardPileSprite) {
      console.log("⚠️ updateDiscardPileVisual: missing logic or sprite");
      return;
    }

    const topCard = this.logic.getState().topDiscardCard;

    if (topCard) {
      const frame = this.gameScene.handManager.getCardFrame(topCard);
      this.gameScene.discardPileSprite.setFrame(frame).setVisible(true);
    } else {
      this.gameScene.discardPileSprite.setVisible(false);
    }
  }
  validateSelection(selectedCards: Card[]): {
    score: number;
    isValid: boolean;
    meetsOpenRequirement: boolean;
  } {
    if (!this.logic || selectedCards.length < 3) {
      return { score: 0, isValid: false, meetsOpenRequirement: false };
    }

    const result = this.logic.validateMelds(0, selectedCards);
    return {
      score: result.totalScore,
      isValid: result.validMelds.length > 0 && result.invalidCards.length === 0,
      meetsOpenRequirement: result.meetsOpenRequirement,
    };
  }
  private checkIfDiscardCardWasUsed(): boolean {
    if (!this.logic || !this.discardCardDrawn) return true;
    const numPlayers = this.logic.getState().numPlayers;
    for (let i = 0; i < numPlayers; i++) {
      const melds = this.logic.getPlayerMelds(i);
      if (
        melds.some((meld) =>
          meld.some((c) => c.id === this.discardCardDrawn!.id),
        )
      )
        return true;
    }
    return false;
  }
}
