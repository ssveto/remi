import * as Phaser from "phaser";
import { requestMenu } from "../../lib/game-bridge";
import { Card } from "../../lib/card";
import { validateMeldSelection } from "../../lib/meld-selection";
import { resolveErrorMessage } from "../../lib/error-messages";
import { classifySpecialDraw } from "../../lib/draw-from-discard";
import { NetworkManager } from "../../lib/network-manager";
import type { ConnectionState } from "../../lib/network-manager";
import { StateSync, StateChangeTracker } from "../../managers/state-sync";
import { SCENE_KEYS } from "../common";
import { ErrorCode, MoveValidator } from "../../../shared";
import {
  SocketEvent,
  GameStateUpdate,
  GameOverData,
  ErrorResponse,
  CardData,
  RoundStartedData,
  RoundEndedData,
  PlayerLeftData,
  PlayerReconnectedData,
  CardAddedToMeldData,
  JoinRoomResponse,
  FinalResults,
  ChatMessage,
  GamePhase,
  MyHandUpdatePayload,
  GameStateDelta,
  PredictionRevealData,
} from "../../../shared/types/socket-events";
import type { PlayerScoreEntry } from "../../../shared/types/player.types";

import {
  HandManager,
  MeldManager,
  PlayerIconManager,
  DragDropManager,
  CardGameObject,
  HAND_LAYOUT,
} from "../managers";

// =============================================================================
// TYPES
// =============================================================================

/**
 * Errors after which the client may genuinely be out of step with the server,
 * so a full state resync is worth the round trip. Everything else is the server
 * rejecting an action (wrong turn, invalid meld, rate limit, …) where local
 * state is still valid.
 */
const RESYNC_ERROR_CODES: ReadonlySet<string> = new Set([
  ErrorCode.INVALID_GAME_STATE,
  ErrorCode.STATE_SYNC_FAILED,
  ErrorCode.MISSING_HAND_DATA,
  ErrorCode.INTERNAL_SERVER_ERROR,
  ErrorCode.UNKNOWN_ERROR,
]);

export interface MultiplayerSceneInterface {
  scale: Phaser.Scale.ScaleManager;
  add: Phaser.GameObjects.GameObjectFactory;
  tweens: Phaser.Tweens.TweenManager;
  time: Phaser.Time.Clock;

  handManager: HandManager;
  meldManager: MeldManager;
  playerIconManager: PlayerIconManager;
  dragDropManager: DragDropManager;

  discardPileSprite: Phaser.GameObjects.Image | null;
  finishingCardSprite: Phaser.GameObjects.Image | null;

  isMyTurn: boolean;
  currentPhase: GamePhase;

  addRoundScore: (playerId: string, score: number) => void;
  setCurrentRound: (round: number) => void;
  setNumRounds: (round: number) => void;
  showRoundResults?: (results: RoundEndedData) => void;
  getTotalScores: () => Map<string | number, number>;
  showFinalResults?: (results: FinalResults) => void;
  showRoundEndBanner?(winnerName: string): void;
  hideRoundEndBanner?(): void;
  triggerVictoryCelebration: () => void;
  updateScores: () => void;
  showChatMessage: (playerName: string, message: string, isMe: boolean) => void;

  showMessage: (text: string, duration?: number) => void;
  updatePhaseUI: () => void;
  updateMeldUI: () => void;
  createDrawPile: () => void;
  createDiscardPile: () => void;
  createFinishingCardFromServer: (card: CardData) => void;
  createFinishingCardDisplay?: () => void; // NEW: Optional method for creating finishing card
  destroyDrawPile: () => void;
  destroyDiscardPile: () => void;
  destroyFinishingCard: () => void;
  setIsMyTurn: (value: boolean) => void;
  setCurrentPhase: (phase: GamePhase) => void;
  setTurnNumber: (value: number) => void;
  getTurnNumber: () => number;
  setNumPlayers: (value: number) => void;
  updateLayout: (
    gameSize: Phaser.Structs.Size | Phaser.Scale.ScaleManager,
  ) => void;
  showConnectionOverlay: (message: string, onRetry?: () => void) => void;
  hideConnectionOverlay: () => void;

  setPredictionRevealed: (value: boolean) => void;
  resetPredictionUI: () => void;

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
}

export interface MultiplayerConfig {
  networkManager: NetworkManager;
  myPlayerId: string;
  roomId?: string;
  layout: {
    DRAW_PILE: { x: number; y: number };
    DISCARD_PILE: { x: number; y: number };
    FINISHING_CARD: { x: number; y: number }; // ADDED: Finishing card position
  };
}

// =============================================================================
// MULTIPLAYER HANDLER
// =============================================================================

export class MultiplayerHandler {
  private gameScene: MultiplayerSceneInterface;
  private config: MultiplayerConfig;

  private networkManager: NetworkManager;
  private myPlayerId: string;

  private currentServerState: GameStateUpdate | null = null;
  private stateChangeTracker: StateChangeTracker = new StateChangeTracker();
  private boardCreated: boolean = false;
  //private lastDrawnFromDiscardId: string | null = null;
  private tookFinishingCard: boolean = false;
  private drawnFinishingCardId: string | null = null;
  private isDiscardInProgress: boolean = false;
  private specialDrawReset: boolean = false;

  private lastProcessedVersion: number = 0;
  private isActionPending: boolean = false;
  private pendingActionVersion: number | null = null;
  private jokerBonusPending: boolean = false;

  // Undo/guard tracking
  private drewFromDiscardId: string | null = null;
  private drawnCardUsedInMeld: boolean = false;

  private previousHandIds: Set<string> = new Set();

  private currentRound: number = 1;
  private totalRounds: number = 10;

  private hasPredictedThisRound: boolean = false;
  private predictorIds: Set<string> = new Set(); // player IDs who predicted win
  private predictionRevealed: boolean = false;

  private actionTimeoutId: ReturnType<typeof setTimeout> | null = null;
  private resyncTimeoutId: ReturnType<typeof setTimeout> | null = null;

  private resyncPending: boolean = false;
  private actionRejected: boolean = false;

  constructor(gameScene: MultiplayerSceneInterface, config: MultiplayerConfig) {
    this.gameScene = gameScene;
    this.config = config;
    this.networkManager = config.networkManager;
    this.myPlayerId = config.myPlayerId;
  }

  // ===========================================================================
  // PUBLIC API
  // ===========================================================================

  setup(): void {
    console.log("🌐 Setting up multiplayer mode");
    this.setupEventListeners();

    const cachedState = this.networkManager.getLastGameState();
    if (cachedState) {
      console.log("📊 Processing cached game state");
      this.handleGameStateUpdate(cachedState);
    } else {
      console.log("⏳ Waiting for game state from server...");
    }

    console.log("✅ Multiplayer listeners registered");
  }

  getServerState(): GameStateUpdate | null {
    return this.currentServerState;
  }

  predictWin(): void {
    this.hasPredictedThisRound = true;
    this.networkManager.predictWin();
  }
  skipPrediction(): void {
    this.hasPredictedThisRound = true;
  }

  hasPredicted(): boolean {
    return this.hasPredictedThisRound;
  }

  getMyPlayerId(): string {
    return this.myPlayerId;
  }

  getMyPlayerIndex(): number {
    if (!this.currentServerState) return 0;
    return this.currentServerState.players.findIndex(
      (p) => p.id === this.myPlayerId,
    );
  }

  hasPlayerOpened(playerIndex: number): boolean {
    return this.currentServerState?.players[playerIndex]?.hasOpened ?? false;
  }

  getPlayerMelds(playerIndex: number): CardData[][] {
    return this.currentServerState?.players[playerIndex]?.melds ?? [];
  }

  destroy(): void {
    const events = [
      SocketEvent.GAME_STARTED,
      SocketEvent.GAME_STATE_UPDATE,
      SocketEvent.GAME_STATE_DELTA,
      SocketEvent.MY_HAND_UPDATE,
      SocketEvent.GAME_OVER,
      SocketEvent.ERROR,
      SocketEvent.PLAYER_LEFT,
      SocketEvent.PLAYER_RECONNECTED,
      SocketEvent.ROUND_STARTED,
      SocketEvent.ROUND_ENDED,
      SocketEvent.CARD_ADDED_TO_MELD,
      SocketEvent.PREDICTION_REVEAL,
      SocketEvent.UNDO_CONFIRMED,
      "disconnected",
      "reconnecting",
      "reconnected",
      "reconnect_failed",
      "connection_state",
      SocketEvent.ROOM_JOINED,
      SocketEvent.CHAT_MESSAGE,
    ];
    events.forEach((e) => this.networkManager.removeAllListeners(e));
    this.currentServerState = null;
    this.stateChangeTracker.reset(); // add this method if not exists
    this.boardCreated = false;
    this.pendingActionVersion = null;
    this.resetDrawTracking();
    if (this.resyncTimeoutId) {
      clearTimeout(this.resyncTimeoutId);
      this.resyncTimeoutId = null;
    }
  }

  // ===========================================================================
  // USER ACTIONS
  // ===========================================================================

  handleDrawPileClick(): void {
    if (this.isActionPending) {
      this.gameScene.showMessage("Molim sacekajte, potez je u toku...");
      return;
    }

    if (this.resyncPending) {
      this.gameScene.showMessage("Re‑syncing, molim sacekajte...");
      return;
    }

    if (!this.currentServerState) {
      // State was lost during round transition — try to recover
      const cached = this.networkManager.getLastGameState();
      if (cached && cached.currentRound === this.currentRound) {
        // Silently recover from the cached state
        this.handleGameStateUpdate(cached);
      } else {
        this.gameScene.showMessage("Waiting for game state...");
        return;
      }
    }

    this.isActionPending = true;
    this.pendingActionVersion = (this.currentServerState?.version ?? 0) + 1;

    this.startActionTimeout();

    this.networkManager.drawCard();
    this.drewFromDiscardId = null;
    this.tookFinishingCard = false;
    this.drawnCardUsedInMeld = false;
  }

  handleDiscardPileClick(): void {
    if (this.isActionPending) {
      this.gameScene.showMessage("Molim sacekajte, potez je u toku...");
      return;
    }

    if (this.resyncPending) {
      this.gameScene.showMessage("Re‑syncing, molim sacekajte...");
      return;
    }

    if (
      this.gameScene.getTurnNumber() <
      (this.currentServerState?.players.length ?? 0)
    ) {
      this.gameScene.showMessage("Sacekaj da svi odigraju prvi krug");
      return;
    }

    this.isActionPending = true;
    this.pendingActionVersion = (this.currentServerState?.version ?? 0) + 1;
    this.startActionTimeout();

    if (this.currentServerState?.discardPileTop) {
      this.drewFromDiscardId = this.currentServerState.discardPileTop.id;

      this.drawnCardUsedInMeld = false;
    }

    this.tookFinishingCard = false;
    this.networkManager.drawFromDiscard();
  }

  handleFinishingCardClick(): void {
    if (this.isActionPending) {
      this.gameScene.showMessage("Molim sacekajte, potez je u toku...");
      return;
    }

    if (this.resyncPending) {
      this.gameScene.showMessage("Re‑syncing, molim sacekajte...");
      return;
    }
    if (
      this.gameScene.getTurnNumber() <
      (this.currentServerState?.players.length ?? 0)
    ) {
      this.gameScene.showMessage("Sacekaj da svi odigraju prvi krug");
      return;
    }

    const myIndex = this.getMyPlayerIndex();
    if (this.hasPlayerOpened(myIndex)) {
      this.gameScene.showMessage(
        "Ne mozes uzeti ovu kartu ukoliko si se vec otvorio!",
      );
      return;
    }

    this.isActionPending = true;
    this.pendingActionVersion = (this.currentServerState?.version ?? 0) + 1;
    this.startActionTimeout();

    if (this.currentServerState?.finishingCard) {
      this.drawnFinishingCardId = this.currentServerState.finishingCard.id;
    }

    this.tookFinishingCard = true;
    this.drewFromDiscardId = null;
    this.drawnCardUsedInMeld = false;
    this.networkManager.takeFinishingCard();
    this.gameScene.showMessage(
      "Ako si pogrijesio, izbaci bilo koju kartu da ponovo vuces!",
      7000,
    );
  }

  handleDiscard(card: Card, cardGO: CardGameObject): boolean {
    if (this.isActionPending && !this.jokerBonusPending) {
      this.snapBackCard(cardGO);
      this.gameScene.showMessage("Molim sacekajte...");
      return false;
    }

    if (this.resyncPending) {
      this.gameScene.showMessage("Re‑syncing, molim sacekajte...");
      return false;
    }

    const cardId = card.serverId;
    const { width, height } = this.gameScene.scale;

    if (this.isDiscardInProgress && !this.jokerBonusPending) {
      this.snapBackCard(cardGO);
      return false;
    }
    this.isDiscardInProgress = true;

    if (!cardId) {
      console.error("Card missing serverId:", card);
      this.isDiscardInProgress = false;
      return false;
    }

    if (this.jokerBonusPending) {
      this.jokerBonusPending = false;
    } else {
      this.isActionPending = true;
      this.pendingActionVersion = (this.currentServerState?.version ?? 0) + 1;
      this.startActionTimeout();
    }

    // Guard: Wait for server state to be ready (especially after round transitions)
    if (!this.currentServerState) {
      this.gameScene.showMessage("Waiting for game state...");
      this.snapBackCard(cardGO);
      this.isDiscardInProgress = false;
      return false;
    }

    const handCards = this.gameScene.handManager.getHandCards();
    const specialDraw = classifySpecialDraw(
      {
        drewFromDiscardId: this.drewFromDiscardId,
        tookFinishingCard: this.tookFinishingCard,
      },
      {
        count: handCards.length,
        serverIds: handCards.map((c) => c.serverId || c.id),
      },
    );

    if (specialDraw === "use-drawn-from-discard") {
      this.gameScene.showUndoOption(
        cardGO,
        () => {
          this.networkManager.undoSpecialDraw();
          this.specialDrawReset = true;
          this.resetDrawTracking();
        },
        () => {
          this.isDiscardInProgress = false;
          this.isActionPending = false;
          this.clearActionTimeout();
          this.gameScene.showMessage("Dodaj izvučenu kartu u meld prvo!");
        },
      );
      return false;
    }

    if (specialDraw === "finish-with-drawn-card") {
      this.gameScene.showFinishingCardUndoOption(
        cardGO,
        () => {
          this.networkManager.undoSpecialDraw();
          this.specialDrawReset = true;
          this.resetDrawTracking();
        },
        () => {
          this.isDiscardInProgress = false;
          this.isActionPending = false;
          this.pendingActionVersion = null;
          this.clearActionTimeout();
          this.gameScene.showMessage("Odloži sve karte da završiš igru!");
        },
      );
      return false;
    }

    // Validate locally
    const canDiscard = MoveValidator.canDiscard(
      this.myPlayerId,
      cardId,
      this.currentServerState!,
      this.currentServerState.myHand ?? [],
    );

    if (!canDiscard.valid) {
      this.gameScene.showMessage(canDiscard.error || "Cannot discard");
      this.snapBackCard(cardGO);
      this.isDiscardInProgress = false;
      return false;
    }

    this.currentServerState = {
      ...this.currentServerState!,
      myHand: (this.currentServerState!.myHand ?? []).filter(
        (c) => c.id !== cardId,
      ),
    };

    // Optimistic update
    cardGO.disableInteractive();
    this.gameScene.handManager.removeCard(card);
    this.gameScene.handManager.updateHandDisplay();
    this.gameScene.handManager.updateHandDropZones();

    this.resetDrawTracking();

    // Animate and send to server
    this.gameScene.tweens.add({
      targets: cardGO,
      x: width * this.config.layout.DISCARD_PILE.x,
      y: height * this.config.layout.DISCARD_PILE.y,
      duration: 150,
      ease: "Power2",
      onComplete: () => {
        this.isDiscardInProgress = false;
        this.isActionPending = false;
        this.clearActionTimeout();
        this.networkManager.discardCard(cardId);
        this.gameScene.handManager.destroyCardSafely(cardGO);

        if (this.gameScene.discardPileSprite) {
          const frame = this.gameScene.handManager.getCardFrame(card);
          this.gameScene.discardPileSprite.setFrame(frame).setVisible(true);
        }
      },
    });

    return true;
  }

  /**
   * IMPROVED: Handle add card to meld with joker replacement support
   */
  handleAddToMeld(
    card: Card,
    cardGO: CardGameObject,
    meldOwner: number,
    meldIndex: number,
  ): boolean {
    if (this.isActionPending) {
      this.gameScene.showMessage("Molim sacekajte, potez je u toku...");
      return false;
    }

    if (this.resyncPending) {
      this.gameScene.showMessage("Re‑syncing, molim sacekajte...");
      return false;
    }

    const cardId = card.serverId;

    if (!cardId) {
      console.error("Card missing serverId");
      return false;
    }

    // Check if this is the drawn card being used
    if (this.drewFromDiscardId && cardId === this.drewFromDiscardId) {
      this.drawnCardUsedInMeld = true;
      this.drewFromDiscardId = null;
    }

    // Validate locally first
    const canAdd = MoveValidator.canAddToMeld(
      this.myPlayerId,
      cardId,
      meldOwner,
      meldIndex,
      this.currentServerState!,
      this.currentServerState?.myHand,
    );

    if (!canAdd.valid) {
      this.gameScene.showMessage(canAdd.error || "Nije moguce dodati tu kartu");
      this.snapBackCard(cardGO);
      return false;
    }
    this.isActionPending = true;
    this.pendingActionVersion = (this.currentServerState?.version ?? 0) + 1;
    this.startActionTimeout();

    cardGO.disableInteractive();
    // removeCard only detaches the sprite now; the meld is rebuilt from server
    // state, so dispose this hand sprite explicitly.
    this.gameScene.handManager.removeCard(card);
    this.gameScene.handManager.destroyCardSafely(cardGO);

    const meldOwnerId = this.currentServerState!.players[meldOwner].id;
    // Send to server
    this.networkManager.addCardToMeld(cardId, meldOwnerId, meldIndex);
    // Sort meld data for proper visual display

    return true;
  }

  /**
   * IMPROVED: Handle laying melds with proper validation and splitting
   */
  handleLayMelds(selectedCards: Card[]): boolean {
    if (this.isActionPending) {
      this.gameScene.showMessage("Sacekaj, potez u toku...");
      return false;
    }

    if (this.resyncPending) {
      this.gameScene.showMessage("Re‑syncing, molim sacekaj...");
      return false;
    }

    const validation = this.validateSelection(selectedCards);

    if (!validation.isValid) {
      if (validation.invalidCards.length > 0) {
        this.gameScene.showMessage("Some cards cannot form valid melds");
      } else {
        this.gameScene.showMessage("Invalid melds");
      }
      return false;
    }

    if (!validation.meetsOpenRequirement) {
      this.gameScene.showMessage(
        `Need 51 points to open (have ${validation.score})`,
      );
      return false;
    }

    // Check must keep one card for discard
    const handSize = this.gameScene.handManager.getHandCards().length;
    if (handSize === selectedCards.length) {
      this.gameScene.showMessage(
        "Moras izbaciti posljednju kartu kako bi pobijedio",
      );
      return false;
    }

    // Track if drawn card is being used
    if (this.drewFromDiscardId) {
      const drawnCardUsed = selectedCards.some(
        (c) => c.serverId === this.drewFromDiscardId,
      );
      if (drawnCardUsed) {
        this.drawnCardUsedInMeld = true;
      }
    }

    // IMPROVED: Convert valid melds to card ID arrays (properly split)
    const meldIds = validation.validMelds.map((meld) =>
      meld.map((card) => card.serverId || card.id),
    );

    this.isActionPending = true;
    this.pendingActionVersion = (this.currentServerState?.version ?? 0) + 1;
    this.startActionTimeout();

    this.networkManager.layMelds(meldIds);
    this.gameScene.handManager.clearSelection();
    return true;
  }

  handleReorderHand(fromIndex: number, toIndex: number): void {
    //this.gameScene.handManager.reorderCard(fromIndex, toIndex);
    this.networkManager.reorderHand(fromIndex, toIndex);
  }

  handleSkipMeld(): void {
    if (this.isActionPending) {
      this.gameScene.showMessage("Sacekaj, potez u toku...");
      return;
    }

    if (this.resyncPending) {
      this.gameScene.showMessage("Re‑syncing, molim sacekaj...");
      return;
    }
    if (!this.gameScene.isMyTurn) {
      this.gameScene.showMessage("Nije tvoj red");
      return;
    }

    if (this.currentServerState?.phase !== "MELD") {
      this.gameScene.showMessage("Can only skip during meld phase");
      return;
    }

    this.isActionPending = true;
    this.pendingActionVersion = (this.currentServerState?.version ?? 0) + 1;
    this.startActionTimeout();

    this.networkManager.skipMeld();
  }

  async leaveRoom(): Promise<void> {
    await this.networkManager.leaveRoom();
  }

  disconnect(): void {
    this.networkManager.disconnect();
  }

  // ===========================================================================
  // IMPROVED VALIDATION
  // ===========================================================================

  /**
   * IMPROVED: Validate selection with proper meld splitting
   * Now matches single-player functionality
   */
  validateSelection(selectedCards: Card[]): {
    score: number;
    isValid: boolean;
    meetsOpenRequirement: boolean;
    validMelds: Card[][];
    invalidCards: Card[];
  } {
    return validateMeldSelection(
      selectedCards,
      this.hasPlayerOpened(this.getMyPlayerIndex()),
    );
  }

  // ===========================================================================
  // PRIVATE - EVENT SETUP
  // ===========================================================================

  private setupEventListeners(): void {
    this.networkManager.on(
      SocketEvent.GAME_STATE_UPDATE,
      (state: GameStateUpdate) => {
        this.handleGameStateUpdate(state);
      },
    );

    this.networkManager.on(
      SocketEvent.GAME_STATE_DELTA,
      (delta: GameStateDelta) => {
        this.handleGameStateDelta(delta);
      },
    );

    this.networkManager.on(SocketEvent.GAME_STARTED, () => {
      this.lastProcessedVersion = 0;
      // Also reset other session-scoped fields that should reflect a fresh game
      this.boardCreated = false;
      this.currentServerState = null;
      this.stateChangeTracker.reset();
      this.previousHandIds.clear();
      // action-pending / resync locks if they survive across games
      this.isActionPending = false;
      this.pendingActionVersion = null;
      this.clearActionTimeout();
      this.resyncPending = false;
      if (this.resyncTimeoutId) {
        clearTimeout(this.resyncTimeoutId);
        this.resyncTimeoutId = null;
      }
    });

    this.networkManager.on(
      SocketEvent.MY_HAND_UPDATE,
      (payload: MyHandUpdatePayload) => this.handleMyHandUpdate(payload),
    );

    this.networkManager.on(SocketEvent.GAME_OVER, (result: GameOverData) => {
      this.handleGameOver(result);
    });

    this.networkManager.on(SocketEvent.ERROR, (error: ErrorResponse) => {
      this.handleError(error);
    });

    this.networkManager.on(SocketEvent.PLAYER_LEFT, (data: PlayerLeftData) => {
      this.handlePlayerLeft(data);
    });

    this.networkManager.on(
      SocketEvent.PLAYER_RECONNECTED,
      (data: PlayerReconnectedData) => {
        this.handlePlayerReconnected(data);
      },
    );

    this.networkManager.on(
      SocketEvent.PREDICTION_REVEAL,
      (data: PredictionRevealData) => {
        this.predictionRevealed = true;
        this.predictorIds = new Set(data.predictors.map((p) => p.playerId));
        this.gameScene.playerIconManager.updatePredictions(
          this.predictorIds,
          this.myPlayerId,
        );
      },
    );

    this.networkManager.on(
      SocketEvent.UNDO_CONFIRMED,
      (data: { type: string }) => {
        if (
          data.type === "FINISHING_CARD" ||
          data.type === "DRAW_FROM_DISCARD"
        ) {
          this.gameScene.showMessage(
            "Undo successful – drew from deck instead",
          );
        }

        // --- MANUAL CARD REMOVAL ---
        // Remove the card that was drawn during the special draw
        if (this.drewFromDiscardId) {
          const cardToRemove = this.gameScene.handManager
            .getHandCards()
            .find((c) => (c.serverId || c.id) === this.drewFromDiscardId);
          if (cardToRemove) {
            const removed = this.gameScene.handManager.removeCard(cardToRemove);
            if (removed) this.gameScene.handManager.destroyCardSafely(removed);
            this.gameScene.handManager.updateHandDisplay();
            this.gameScene.handManager.updateHandDropZones();
            this.previousHandIds.delete(this.drewFromDiscardId);
          }
          this.drewFromDiscardId = null;
        }

        if (this.drawnFinishingCardId) {
          const cardToRemove = this.gameScene.handManager
            .getHandCards()
            .find((c) => (c.serverId || c.id) === this.drawnFinishingCardId);
          if (cardToRemove) {
            const removed = this.gameScene.handManager.removeCard(cardToRemove);
            if (removed) this.gameScene.handManager.destroyCardSafely(removed);
            this.gameScene.handManager.updateHandDisplay();
            this.gameScene.handManager.updateHandDropZones();
          }
          this.previousHandIds.delete(this.drawnFinishingCardId || "");

          this.drawnFinishingCardId = null;
        }

        // Reset other tracking
        this.resetDrawTracking();
        this.specialDrawReset = true;
        this.isActionPending = false;
        this.pendingActionVersion = null;
        this.clearActionTimeout();
      },
    );

    this.networkManager.on(
      SocketEvent.ROUND_STARTED,
      (data: RoundStartedData) => {
        this.handleRoundStarted(data);
      },
    );

    this.networkManager.on(SocketEvent.ROUND_ENDED, (data: RoundEndedData) => {
      this.handleRoundEnded(data);
    });

    // IMPROVED: Listen for card added to meld events
    this.networkManager.on(
      SocketEvent.CARD_ADDED_TO_MELD,
      (data: CardAddedToMeldData) => {
        this.handleCardAddedToMeldEvent(data);
      },
    );

    this.networkManager.on("disconnected", (reason: string) => {
      console.log("🔌 MultiplayerHandler: socket disconnected —", reason);
      this.isActionPending = false;
      this.pendingActionVersion = null;
      this.clearActionTimeout();
      // The banner itself is driven by the unified `connection_state` event
      // below so browser-level offline and socket drops render consistently.
    });

    this.networkManager.on("reconnecting", (attemptNumber: number) => {
      console.log(`🔄 MultiplayerHandler: reconnect attempt ${attemptNumber}`);
    });

    this.networkManager.on("reconnected", () => {
      console.log("🔄 MultiplayerHandler: socket reconnected");
      this.gameScene.hideConnectionOverlay();
      this.gameScene.showMessage("Reconnected", 2000);

      // Release any in-flight action lock so the user isn't stuck
      this.isActionPending = false;
      this.pendingActionVersion = null;
      this.clearActionTimeout();

      // Ask the server for a fresh snapshot so we can detect drift
      this.resyncPending = true;
      this.networkManager.rejoinRoom();

      if (this.resyncTimeoutId) {
        clearTimeout(this.resyncTimeoutId);
        this.resyncTimeoutId = null;
      }
      this.resyncTimeoutId = setTimeout(() => {
        this.resyncTimeoutId = null;
        if (this.resyncPending) {
          console.warn("⚠️ Resync safety timeout fired — releasing lock");
          this.resyncPending = false;
        }
      }, 5000);
    });

    this.networkManager.on("reconnect_failed", () => {
      // Do NOT disconnect or eject to the menu. socket.io has exhausted its
      // automatic attempts; the player keeps their seat and can retry from the
      // banner without losing local state.
      console.error("❌ MultiplayerHandler: automatic reconnect failed");
    });

    // Single source of truth for the online/offline banner. Replaces the old
    // behaviour that started the menu scene on `reconnect_failed`.
    this.networkManager.on("connection_state", (state: ConnectionState) => {
      switch (state.status) {
        case "offline":
          this.gameScene.showConnectionOverlay(
            "You are offline. Check your connection and retry.",
            () => this.networkManager.retryConnection(),
          );
          break;
        case "disconnected":
          this.gameScene.showConnectionOverlay(
            "Connection lost. Retry to continue.",
            () => this.networkManager.retryConnection(),
          );
          break;
        case "reconnecting":
          this.gameScene.showConnectionOverlay(
            state.attempt
              ? `Reconnecting… (attempt ${state.attempt})`
              : "Reconnecting…",
          );
          break;
        case "connected":
          this.gameScene.hideConnectionOverlay();
          break;
      }
    });

    this.networkManager.on(
      SocketEvent.ROOM_JOINED,
      (_data: JoinRoomResponse) => {
        if (this.resyncPending) {
          console.log("📡 Rejoin confirmed — explicitly requesting game state");
          this.networkManager.getGameState();
        }
      },
    );

    this.networkManager.on(SocketEvent.CHAT_MESSAGE, (message: ChatMessage) => {
      const isMe = message.playerId === this.myPlayerId;
      this.gameScene.showChatMessage(message.playerName, message.message, isMe);
    });
  }

  // ===========================================================================
  // PRIVATE - STATE HANDLING
  // ===========================================================================

  private handleGameStateUpdate(state: GameStateUpdate): void {
    if (
      state.version !== undefined &&
      state.version < this.lastProcessedVersion
    ) {
      console.log(
        `⏭️ Ignoring stale state version ${state.version} (current ${this.lastProcessedVersion})`,
      );
      return;
    }

    // Update last processed version
    if (state.version !== undefined) {
      this.lastProcessedVersion = state.version;
    }

    if (this.isActionPending && state.version !== undefined) {
      if (state.version >= this.pendingActionVersion!) {
        this.isActionPending = false;
        this.pendingActionVersion = null;
        this.clearActionTimeout();
      }
      // else: still waiting for our action's response — don't release
    } else {
      this.isActionPending = false;
      this.pendingActionVersion = null;
      this.clearActionTimeout();
    }

    const previousState = this.currentServerState;
    this.currentServerState = state;

    const changes = this.stateChangeTracker.detectChanges(state);

    if (!this.boardCreated) {
      this.createGameBoard();
      this.boardCreated = true;
    }

    if (state.totalRounds !== undefined) {
      this.totalRounds = state.totalRounds;
      this.gameScene.setNumRounds(state.totalRounds);
    }

    if (state.currentRound !== undefined) {
      this.currentRound = state.currentRound;
      this.gameScene.setCurrentRound(state.currentRound);
    }

    if (state.cumulativeScores) {
      const totalScoresMap = this.gameScene.getTotalScores();

      if (Array.isArray(state.cumulativeScores)) {
        // Handle array formatting: [{ playerId: 'abc', score: 120 }]
        state.cumulativeScores.forEach(
          (item: PlayerScoreEntry & { id?: string }) => {
            const pId = item.playerId || item.id;
            if (pId) totalScoresMap.set(pId, item.score);
          },
        );
      } else {
        // Handle key-value dictionary formatting: { 'abc': 120 }
        Object.entries(state.cumulativeScores).forEach(([pId, score]) => {
          totalScoresMap.set(pId, score as number);
        });
      }
    }

    this.gameScene.updateScores();

    if (state.myHand && (changes.handChanged || this.actionRejected)) {
      this.updateHand(state.myHand);
      this.actionRejected = false;
    }

    if (changes.meldsChanged) {
      this.updateMelds(state);
      this.handleJokerReplacementFromServer(state, previousState);
    }
    this.jokerBonusPending = state.jokerDiscardPending ?? false;
    this.checkForNewlyOpenedPlayers(state, previousState);

    if (changes.discardChanged) {
      const myIndex = this.getMyPlayerIndex();
      const isMe = state.currentPlayerId === this.myPlayerId;
      if (isMe && state.discardPileTop && this.drewFromDiscardId) {
        // Delay discard pile update until card animation completes
        this.gameScene.time.delayedCall(HAND_LAYOUT.ANIMATION_DURATION, () => {
          if (state.discardPileTop) {
            this.updateDiscardPile(state.discardPileTop!);
          }
        });
      } else if (state.discardPileTop) {
        this.updateDiscardPile(state.discardPileTop);
      } else if (this.gameScene.discardPileSprite) {
        this.gameScene.discardPileSprite.setVisible(false);
      }
    }

    if (state.finishingCard) {
      if (this.gameScene.finishingCardSprite) {
        // FIX: If sprite exists, just update its frame to the new card
        const frame = this.gameScene.handManager.getCardFrame(
          state.finishingCard,
        );
        this.gameScene.finishingCardSprite.setFrame(frame).setVisible(true);
      } else {
        // If sprite doesn't exist, create it
        this.gameScene.createFinishingCardFromServer(state.finishingCard);
      }
    } else if (this.gameScene.finishingCardSprite) {
      // Card was drawn or doesn't exist — hide it
      this.gameScene.finishingCardSprite.setVisible(false);
    }

    if (state.predictionRevealed) {
      this.predictionRevealed = true;
      if (state.playerPredictions) {
        this.predictorIds = new Set(
          state.playerPredictions
            .filter((p) => p.predictedWin)
            .map((p) => p.playerId),
        );
        this.gameScene.playerIconManager.updatePredictions(
          this.predictorIds,
          this.myPlayerId,
        );
      }
      this.gameScene.setPredictionRevealed?.(true);
    }

    this.gameScene.setIsMyTurn(StateSync.isMyTurn(state, this.myPlayerId));
    this.gameScene.setCurrentPhase(state.phase as GamePhase);
    this.gameScene.setTurnNumber(state.turnNumber);
    this.gameScene.setNumPlayers(state.players.length);

    this.gameScene.updatePhaseUI();

    this.gameScene.meldManager.refreshMeldViewIfOpen((pi) =>
      this.getPlayerMelds(pi),
    );

    if (changes.turnChanged) {
      const currentPlayerIndex = state.players.findIndex(
        (p) => p.id === state.currentPlayerId,
      );
      this.gameScene.playerIconManager.setCurrentPlayer(currentPlayerIndex);

      if (currentPlayerIndex !== this.getMyPlayerIndex()) {
        this.gameScene.playerIconManager.pulseIcon(currentPlayerIndex);
      }
      //this.lastDrawnFromDiscardId = null;
      this.resetDrawTracking();
    }

    if (state.drewFinishingCard) {
      this.tookFinishingCard = true;
    }
    // Detect confirmed discard-draw transition and show the "if you made a mistake"
    const prevDiscardDraw = previousState?.discardCardDrawnId ?? null;
    if (
      state.currentPlayerId === this.myPlayerId &&
      state.discardCardDrawnId &&
      !prevDiscardDraw
    ) {
      this.gameScene.showMessage(
        "Ako si pogrijesio, izbaci bilo koju kartu da ponovo vuces!",
        7000,
      );
    }

    if (state.currentPlayerId === this.myPlayerId) {
      this.drewFromDiscardId = state.discardCardDrawnId || null;
    }

    // Track card count changes for other players
    if (previousState) {
      state.players.forEach((player, index) => {
        if (player.id === this.myPlayerId) return;

        const prevPlayer = previousState.players.find(
          (p) => p.id === player.id,
        );
        if (prevPlayer && prevPlayer.handSize !== player.handSize) {
          const increased = player.handSize > prevPlayer.handSize;
          this.gameScene.playerIconManager.highlightCardCountChange(
            index,
            increased,
          );
        }
      });

      if (state.myHand) {
        this.previousHandIds = new Set(state.myHand.map((c) => c.id));
      }
    }
    if (this.resyncPending) {
      this.resyncPending = false;
      if (this.resyncTimeoutId) {
        clearTimeout(this.resyncTimeoutId);
        this.resyncTimeoutId = null;
      }
      this.gameScene.showMessage("Re‑sync gotov.", 2000);
    }
  }

  /**
   * Apply a mid-turn patch (AI sub-steps) on top of the last full state and
   * re-render the visuals it can affect. A full GAME_STATE_UPDATE always follows
   * at the end of the turn, so this only needs to cover the incremental changes.
   */
  private handleGameStateDelta(delta: GameStateDelta): void {
    const prev = this.currentServerState;
    if (!prev) return; // no full snapshot yet — wait for one

    if (
      delta.version !== undefined &&
      delta.version < this.lastProcessedVersion
    ) {
      return;
    }

    const changed = delta.changedPlayer;
    const changedIndex = prev.players.findIndex((p) => p.id === changed.id);
    const prevChanged =
      changedIndex >= 0 ? prev.players[changedIndex] : undefined;
    const justOpened = !!changed.hasOpened && !prevChanged?.hasOpened;

    const players = prev.players.map((p, i) => {
      if (i === changedIndex) return { ...changed };
      if (p.isCurrentPlayer && p.id !== delta.currentPlayerId) {
        return { ...p, isCurrentPlayer: false };
      }
      if (p.id === delta.currentPlayerId && !p.isCurrentPlayer) {
        return { ...p, isCurrentPlayer: true };
      }
      return p;
    });

    const next: GameStateUpdate = {
      ...prev,
      phase: delta.phase,
      currentPlayerId: delta.currentPlayerId,
      drawPileSize: delta.drawPileSize,
      discardPileTop: delta.discardPileTop,
      discardCardDrawnId: delta.discardCardDrawnId,
      jokerDiscardPending: delta.jokerDiscardPending,
      players,
      version: delta.version,
    };

    this.currentServerState = next;
    if (delta.version !== undefined) this.lastProcessedVersion = delta.version;
    this.jokerBonusPending = delta.jokerDiscardPending ?? false;

    // Re-render the parts of the board a mid-turn step can change. A delta only
    // carries the acting player's melds; every other player's entry in `next`
    // is the untouched object from `prev`, so rebuilding them was pure churn
    // (hundreds of sprite/drop-zone create+destroys on a full table).
    if (changedIndex >= 0 && changed.melds) {
      this.gameScene.meldManager.updatePlayerFromServerState(
        changedIndex,
        changed.melds,
        (cards) => StateSync.serverCardsToClient(cards),
      );
    }
    this.gameScene.updateScores();
    this.gameScene.meldManager.refreshMeldViewIfOpen((pi) =>
      this.getPlayerMelds(pi),
    );

    if (justOpened && changedIndex >= 0) {
      this.gameScene.meldManager.showOpponentMelds(changedIndex, changed.melds);
      this.gameScene.playerIconManager.flashMeldIndicator(changedIndex);
    }

    const prevTop = prev.discardPileTop;
    const nextTop = delta.discardPileTop;
    if (nextTop && nextTop.id !== prevTop?.id) {
      this.updateDiscardPile(nextTop);
    }

    this.gameScene.setCurrentPhase(next.phase);
    this.gameScene.setIsMyTurn(next.currentPlayerId === this.myPlayerId);
    this.gameScene.updatePhaseUI();
  }

  private handleMyHandUpdate(payload: MyHandUpdatePayload): void {
    if (!this.currentServerState) return;
    if (
      payload.version !== undefined &&
      this.lastProcessedVersion > payload.version
    )
      return;
    this.currentServerState.myHand = payload.myHand;
    this.currentServerState.drewFinishingCard = payload.drewFinishingCard;
    this.updateHand(payload.myHand);
    this.previousHandIds = new Set(payload.myHand.map((c) => c.id));
  }

  private handleRoundStarted(data: RoundStartedData): void {
    this.gameScene.hideRoundEndBanner?.();

    if (data.totalRounds !== undefined) {
      this.totalRounds = data.totalRounds;
      this.gameScene.setNumRounds?.(data.totalRounds);
    }

    this.currentRound = data.round;
    this.gameScene.setCurrentRound?.(this.currentRound);
    this.gameScene.showMessage(`Runda broj ${this.currentRound}`, 2000);

    // Reset scene state explicitly — prevents stale phase/turn blocking draws
    this.gameScene.setIsMyTurn(false); // ← add
    this.gameScene.updatePhaseUI(); // ← add

    this.boardCreated = false;
    this.tookFinishingCard = false;
    this.specialDrawReset = true;
    this.previousHandIds.clear();
    this.resetDrawTracking();
    this.stateChangeTracker.reset();
    this.currentServerState = null;
    this.hasPredictedThisRound = false;
    this.predictionRevealed = false;
    this.predictorIds.clear();
    this.gameScene.resetPredictionUI();

    this.hasPredictedThisRound = false;
    this.predictorIds.clear();

    this.isActionPending = false;
    this.clearActionTimeout();
    this.pendingActionVersion = null;
    // Clear any resync state carried over from the previous round
    this.resyncPending = false;
    if (this.resyncTimeoutId) {
      clearTimeout(this.resyncTimeoutId);
      this.resyncTimeoutId = null;
    }
    this.actionRejected = false;

    this.gameScene.destroyDrawPile();
    this.gameScene.destroyDiscardPile();
    this.gameScene.destroyFinishingCard();
    this.gameScene.dragDropManager.resetForNewRound();
    this.gameScene.meldManager.clearAllMelds();
    this.gameScene.handManager.clearHand();
    this.gameScene.meldManager.hideOpponentMelds();
    // Make-up state pull: the server should have broadcast GAME_STATE_UPDATE
    // + MY_HAND_UPDATE after starting the round, but if the broadcast arrives
    // during our synchronous cleanup (currentServerState = null at line 1099),
    // handleMyHandUpdate early-returns. A short defer gives the server time to
    // flush both emits, while the version filter makes a redundant pull harmless.
    if (this.config.roomId) {
      setTimeout(() => {
        this.networkManager.getGameState();
      }, 100);
    }
  }

  private handleRoundEnded(data: RoundEndedData): void {
    const { round, winner, roundScores, cumulativeScores } = data;

    this.currentRound = round;

    if (typeof this.gameScene.addRoundScore === "function") {
      roundScores.forEach(({ playerId, score }) => {
        this.gameScene.addRoundScore(playerId, score);
      });
    }

    // Only show the between-round banner on intermediate rounds.
    // On the final round, handleGameOver → triggerVictoryCelebration
    // already takes over the screen.
    if (round < this.totalRounds) {
      this.gameScene.showRoundEndBanner?.(winner.name);
    }
  }

  private createGameBoard(): void {
    this.gameScene.destroyDrawPile();
    this.gameScene.destroyDiscardPile();
    this.gameScene.destroyFinishingCard();
    this.gameScene.createDrawPile();
    this.gameScene.createDiscardPile();
    this.previousHandIds = new Set();
    const { width, height } = this.gameScene.scale;

    this.gameScene.dragDropManager.createDiscardDropZone({
      x: width * this.config.layout.DISCARD_PILE.x,
      y: height * this.config.layout.DISCARD_PILE.y,
    });

    this.gameScene.playerIconManager.createIcons();
    this.gameScene.updateLayout(this.gameScene.scale);
  }

  private updateHand(serverCards: CardData[]): void {
    const currentHandIds = new Set(serverCards.map((c) => c.id));
    const { width, height } = this.gameScene.scale;

    const newCards = serverCards.filter((c) => !this.previousHandIds.has(c.id));
    const removedIds = [...this.previousHandIds].filter(
      (id) => !currentHandIds.has(id),
    );

    if (
      this.previousHandIds.size === 0 ||
      removedIds.length > 2 ||
      newCards.length > 3 ||
      this.specialDrawReset
    ) {
      const newHand = StateSync.serverCardsToClient(serverCards);
      this.gameScene.handManager.setHand(newHand);
    } else {
      for (const removedId of removedIds) {
        const card = this.gameScene.handManager
          .getHandCards()
          .find((c) => c.serverId === removedId || c.id === removedId);
        if (card) {
          const removed = this.gameScene.handManager.removeCard(card);
          if (removed) this.gameScene.handManager.destroyCardSafely(removed);
        }
      }

      for (const serverCard of newCards) {
        const clientCard = StateSync.serverCardToClient(serverCard);

        let sourceX = width * this.config.layout.DRAW_PILE.x;
        let sourceY = height * this.config.layout.DRAW_PILE.y;
        // Animate from discard pile if this card was drawn from discard
        if (serverCard.id === this.drewFromDiscardId) {
          sourceX = width * this.config.layout.DISCARD_PILE.x;
          sourceY = height * this.config.layout.DISCARD_PILE.y;
        }

        // Animate from finishing card position if this is the finishing card
        if (serverCard.id === this.drawnFinishingCardId) {
          sourceX = width * this.config.layout.FINISHING_CARD.x;
          sourceY = height * this.config.layout.FINISHING_CARD.y;
          if (this.gameScene.finishingCardSprite) {
            this.gameScene.finishingCardSprite.setVisible(false);
          }
        }

        this.gameScene.handManager.addCard(clientCard, sourceX, sourceY);
      }

      this.gameScene.handManager.updateHandDisplay();
    }

    this.previousHandIds = currentHandIds;
    if (this.specialDrawReset) {
      this.specialDrawReset = false;
    }
  }

  private updateMelds(state: GameStateUpdate): void {
    this.gameScene.meldManager.updateFromServerState(
      state.players,
      this.myPlayerId,
      (cards) => StateSync.serverCardsToClient(cards),
    );
  }

  private updateDiscardPile(topCard: CardData): void {
    if (this.gameScene.discardPileSprite) {
      const frame = this.gameScene.handManager.getCardFrame(topCard);
      this.gameScene.discardPileSprite.setFrame(frame).setVisible(true);
    }
  }

  private checkForNewlyOpenedPlayers(
    state: GameStateUpdate,
    previousState: GameStateUpdate | null,
  ): void {
    state.players.forEach((player, index) => {
      if (player.id === this.myPlayerId) return;

      const previousPlayer = previousState?.players.find(
        (p) => p.id === player.id,
      );
      const justOpened = player.hasOpened && !previousPlayer?.hasOpened;

      if (justOpened) {
        this.gameScene.meldManager.showOpponentMelds(index, player.melds);
        this.gameScene.playerIconManager.flashMeldIndicator(index);
      }
    });
  }

  // ===========================================================================
  // IMPROVED - JOKER REPLACEMENT HANDLING
  // ===========================================================================

  /**
   * IMPROVED: Handle joker replacement when server state shows joker in hand
   */
  private handleJokerReplacementFromServer(
    state: GameStateUpdate,
    previousState: GameStateUpdate | null,
  ): void {
    if (!previousState) return;

    const myCurrentHand = state.myHand || [];
    const myPreviousHand = previousState.myHand || [];

    // Check if a joker appeared in hand that wasn't there before
    const newJokers = myCurrentHand.filter((card) => {
      const isJoker = card.suit === "JOKER_RED" || card.suit === "JOKER_BLACK";
      const wasInPreviousHand = myPreviousHand.some((c) => c.id === card.id);
      return isJoker && !wasInPreviousHand;
    });

    if (newJokers.length > 0) {
      this.gameScene.showMessage("🃏 Dzoker je u tvojoj ruci");
    }
  }

  /**
   * Handle CARD_ADDED_TO_MELD socket event
   */
  private handleCardAddedToMeldEvent(data: CardAddedToMeldData): void {
    const { playerId, replacedJoker } = data;

    // If another player added to a meld, update visuals
    if (playerId !== this.myPlayerId) {
      const playerName =
        this.currentServerState?.players.find((p) => p.id === playerId)?.name ||
        "Player";

      if (replacedJoker) {
        this.gameScene.showMessage(`${playerName} sada ima dzokera!`);
      }

      // Refresh meld view if open
      this.gameScene.meldManager.refreshMeldViewIfOpen((pi) =>
        this.getPlayerMelds(pi),
      );
    }

    this.gameScene.playerIconManager.updateAll();
  }

  // ===========================================================================
  // PRIVATE - EVENT HANDLERS
  // ===========================================================================

  private handleGameOver(result: GameOverData): void {
    const liveId = this.networkManager?.getPlayerId?.();
    const isWinner: boolean = result.winner?.id === (liveId ?? this.myPlayerId);

    const finalResults: FinalResults = {
      winner: result.winner,
      totalScores: result.finalScores || [],
      roundResults: result.roundResults || [],
    };

    if (typeof this.gameScene.showFinalResults === "function") {
      this.gameScene.showFinalResults?.(finalResults);
    }

    if (isWinner) {
      this.gameScene.triggerVictoryCelebration();
    }
  }

  private handleError(error: ErrorResponse): void {
    console.error("❌ Network error:", error);
    this.isActionPending = false;
    this.pendingActionVersion = null;
    this.clearActionTimeout();
    this.resyncPending = false;
    if (this.resyncTimeoutId) {
      clearTimeout(this.resyncTimeoutId);
      this.resyncTimeoutId = null;
    }

    this.actionRejected = true;
    this.specialDrawReset = true;

    if (error.code === ErrorCode.PLAYER_NOT_FOUND) {
      this.networkManager.disconnect();
      // No MenuScene exists; the shell owns the menu now.
      (this.gameScene as unknown as Phaser.Scene).scene.stop(SCENE_KEYS.GAME);
      requestMenu();
      return;
    }

    // Only resync when the client may actually be out of step. Every other
    // error is the server rejecting an action, where local state is still
    // valid — and `getGameState()` is itself rate-limited, so resyncing on each
    // rejection could sustain a request loop.
    if (RESYNC_ERROR_CODES.has(error.code)) {
      this.networkManager.getGameState();
    }
    this.gameScene.showMessage(resolveErrorMessage(error), 7000);
  }

  private handlePlayerLeft(data: PlayerLeftData): void {
    const playerName = data.playerName || "A player";
    const disconnected = data.disconnected || false;

    if (disconnected) {
      this.gameScene.showMessage(
        `${playerName} disconnected - waiting for reconnection...`,
      );

      const playerIndex = this.currentServerState?.players.findIndex(
        (p) => p.id === data.playerId,
      );
      if (playerIndex !== undefined && playerIndex >= 0) {
        this.gameScene.playerIconManager.setPlayerDisconnected(
          playerIndex,
          true,
        );
      }
    } else {
      this.gameScene.showMessage(`${playerName} left the game`);
    }

    this.gameScene.playerIconManager.updateAll();
  }

  private handlePlayerReconnected(data: PlayerReconnectedData): void {
    const playerName = data.playerName || "A player";
    this.gameScene.showMessage(`${playerName} reconnected!`);

    const playerIndex = this.currentServerState?.players.findIndex(
      (p) => p.id === data.playerId,
    );
    if (playerIndex !== undefined && playerIndex >= 0) {
      this.gameScene.playerIconManager.setPlayerDisconnected(
        playerIndex,
        false,
      );
    }
  }

  // ===========================================================================
  // PRIVATE - HELPERS
  // ===========================================================================

  private resetDrawTracking(): void {
    this.drewFromDiscardId = null;
    this.tookFinishingCard = false;
    this.drawnCardUsedInMeld = false;
    this.drawnFinishingCardId = null;
    this.isDiscardInProgress = false;
    this.jokerBonusPending = false;
  }

  private startActionTimeout(): void {
    this.clearActionTimeout();
    this.actionTimeoutId = setTimeout(() => {
      if (this.isActionPending) {
        this.isActionPending = false;
        this.pendingActionVersion = null;
        this.resyncPending = true;
        this.gameScene.showMessage("Action timed out – please retry", 3000);
        this.networkManager.getGameState();
        this.specialDrawReset = true;
        console.warn("⚠️ Action timeout – lock released");
        // Safety net: if the resync request is lost or arrives stale,
        // release resyncPending after 5s so the player isn't stuck forever.
        if (this.resyncTimeoutId) clearTimeout(this.resyncTimeoutId);
        this.resyncTimeoutId = setTimeout(() => {
          this.resyncTimeoutId = null;
          if (this.resyncPending) {
            console.warn("⚠️ Resync safety timeout fired — releasing lock");
            this.resyncPending = false;
          }
        }, 5000);
      }
      this.actionTimeoutId = null;
    }, 5000); // 5 seconds
  }

  private clearActionTimeout(): void {
    if (this.actionTimeoutId) {
      clearTimeout(this.actionTimeoutId);
      this.actionTimeoutId = null;
    }
  }

  public snapBackCard(cardGO: CardGameObject): void {
    const origX = cardGO.getData("origX") as number;
    const origY = cardGO.getData("origY") as number;

    if (origX !== undefined && origY !== undefined) {
      this.gameScene.tweens.killTweensOf(cardGO);
      this.gameScene.tweens.add({
        targets: cardGO,
        x: origX,
        y: origY,
        duration: 150,
        ease: "Back.easeOut",
      });
    }
  }
}
