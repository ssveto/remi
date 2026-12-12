import * as Phaser from "phaser";
import { requestMenu } from "../../lib/game-bridge";
import { Card } from "../../lib/card";
import { validateMeldSelection } from "../../lib/meld-selection";
import { resolveErrorMessage } from "../../lib/error-messages";
import { classifySpecialDraw } from "../../lib/draw-from-discard";
import { NetworkManager } from "../../lib/network-manager";
import type {
  ActionEmitResult,
  ConnectionState,
} from "../../lib/network-manager";
import { StateSync, StateChangeTracker } from "../../managers/state-sync";
import {
  GameStateStore,
  deriveGameView,
  type GameView,
} from "../../managers/game-state-store";
import { ActionStateMachine, createRequestId } from "../../lib/action-state";
import { snapPx, snapTweenPosition } from "../managers/hand-layout";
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
  JoinRoomResponse,
  FinalResults,
  ChatMessage,
  GamePhase,
  MyHandUpdatePayload,
  GameStateDelta,
  GameSyncPayload,
  ActionAck,
  PredictionRevealData,
  TurnDeadlinePayload,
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
  setTurnDeadline: (deadline: number | null, serverTime?: number) => void;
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

  private readonly gameState = new GameStateStore();
  private stateChangeTracker: StateChangeTracker = new StateChangeTracker();
  private boardCreated: boolean = false;
  //private lastDrawnFromDiscardId: string | null = null;
  private tookFinishingCard: boolean = false;
  private drawnFinishingCardId: string | null = null;
  private isDiscardInProgress: boolean = false;

  private lastProcessedVersion: number = 0;
  /** Single source of truth for "may the player act?". See ActionStateMachine. */
  private readonly actions = new ActionStateMachine();
  private jokerBonusPending: boolean = false;

  // Undo/guard tracking
  private drewFromDiscardId: string | null = null;
  private drawnCardUsedInMeld: boolean = false;

  private currentRound: number = 1;
  private totalRounds: number = 10;

  private hasPredictedThisRound: boolean = false;
  private predictorIds: Set<string> = new Set(); // player IDs who predicted win
  private predictionRevealed: boolean = false;

  private actionTimeoutId: ReturnType<typeof setTimeout> | null = null;
  private resyncTimeoutId: ReturnType<typeof setTimeout> | null = null;
  /**
   * Highest state version an ack has confirmed for us.
   *
   * A snapshot older than this must never be applied: the server already told us
   * it moved past that version, so applying it would rewind the board.
   */
  private confirmedVersion: number = 0;
  /** Waits for the snapshot an ack promised, then asks for a resync. */
  private awaitVersionTimer: ReturnType<typeof setTimeout> | null = null;
  private awaitedVersion: number | null = null;

  /**
   * Sealed server snapshot. Reads return the frozen snapshot; writes go through
   * the store, which replaces it immutably instead of letting handlers mutate
   * the last server truth in place.
   */
  private get currentServerState(): GameStateUpdate | null {
    return this.gameState.snapshot;
  }

  private set currentServerState(state: GameStateUpdate | null) {
    this.gameState.replace(state);
  }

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
      // The hand is a separate slice now; replay it from its own cache so a
      // scene restart does not render an empty hand.
      const cachedHand = this.networkManager.getLastHand();
      if (cachedHand) this.handleMyHandUpdate(cachedHand);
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
    const view = this.getView();
    if (!view) return 0;
    return view.myIndex;
  }

  hasPlayerOpened(playerIndex: number): boolean {
    return this.currentServerState?.players[playerIndex]?.hasOpened ?? false;
  }

  getPlayerMelds(playerIndex: number): CardData[][] {
    return this.currentServerState?.players[playerIndex]?.melds ?? [];
  }

  /** Read-only projection of the current snapshot for this player. */
  getView(): GameView | null {
    return deriveGameView(this.currentServerState, this.myPlayerId);
  }

  destroy(): void {
    const events = [
      SocketEvent.GAME_STARTED,
      SocketEvent.GAME_STATE_UPDATE,
      SocketEvent.GAME_STATE_DELTA,
      SocketEvent.TURN_DEADLINE,
      SocketEvent.MY_HAND_UPDATE,
      SocketEvent.GAME_OVER,
      SocketEvent.ERROR,
      SocketEvent.PLAYER_LEFT,
      SocketEvent.PLAYER_RECONNECTED,
      SocketEvent.ROUND_STARTED,
      SocketEvent.ROUND_ENDED,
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
    this.gameState.clear();
    this.stateChangeTracker.reset(); // add this method if not exists
    this.boardCreated = false;
    this.actions.reset();
    this.clearActionTimeout();
    this.clearAwaitVersion();
    this.confirmedVersion = 0;
    this.endResync();
    this.resetDrawTracking();
  }

  // ===========================================================================
  // USER ACTIONS
  // ===========================================================================

  handleDrawPileClick(): void {
    if (this.actions.isPending) {
      this.gameScene.showMessage("Molim sačekajte, potez je u toku...");
      return;
    }

    if (this.actions.isResyncing) {
      this.gameScene.showMessage("Sinhronizacija u toku, molim sačekajte...");
      return;
    }

    if (!this.currentServerState) {
      // State was lost during round transition — try to recover
      const cached = this.networkManager.getLastGameState();
      if (cached && cached.currentRound === this.currentRound) {
        // Silently recover from the cached state
        this.handleGameStateUpdate(cached);
      } else {
        this.gameScene.showMessage("Čekam stanje igre...");
        return;
      }
    }

    if (!this.sendAction((id, ack) => this.networkManager.drawCard(id, ack))) {
      return;
    }
    this.drewFromDiscardId = null;
    this.tookFinishingCard = false;
    this.drawnCardUsedInMeld = false;
  }

  handleDiscardPileClick(): void {
    if (this.actions.isPending) {
      this.gameScene.showMessage("Molim sačekajte, potez je u toku...");
      return;
    }

    if (this.actions.isResyncing) {
      this.gameScene.showMessage("Sinhronizacija u toku, molim sačekajte...");
      return;
    }

    if (
      this.gameScene.getTurnNumber() <
      (this.currentServerState?.players.length ?? 0)
    ) {
      this.gameScene.showMessage("Sačekaj da svi odigraju prvi krug");
      return;
    }

    if (
      !this.sendAction((id, ack) =>
        this.networkManager.drawFromDiscard(id, ack),
      )
    ) {
      return;
    }

    if (this.currentServerState?.discardPileTop) {
      this.drewFromDiscardId = this.currentServerState.discardPileTop.id;

      this.drawnCardUsedInMeld = false;
    }

    this.tookFinishingCard = false;
  }

  handleFinishingCardClick(): void {
    if (this.actions.isPending) {
      this.gameScene.showMessage("Molim sačekajte, potez je u toku...");
      return;
    }

    if (this.actions.isResyncing) {
      this.gameScene.showMessage("Sinhronizacija u toku, molim sačekajte...");
      return;
    }
    if (
      this.gameScene.getTurnNumber() <
      (this.currentServerState?.players.length ?? 0)
    ) {
      this.gameScene.showMessage("Sačekaj da svi odigraju prvi krug");
      return;
    }

    const myIndex = this.getMyPlayerIndex();
    if (this.hasPlayerOpened(myIndex)) {
      this.gameScene.showMessage(
        "Ne možeš uzeti ovu kartu ako si se već otvorio!",
      );
      return;
    }

    if (
      !this.sendAction((id, ack) =>
        this.networkManager.takeFinishingCard(id, ack),
      )
    ) {
      return;
    }

    if (this.currentServerState?.finishingCard) {
      this.drawnFinishingCardId = this.currentServerState.finishingCard.id;
    }

    this.tookFinishingCard = true;
    this.drewFromDiscardId = null;
    this.drawnCardUsedInMeld = false;
    this.gameScene.showMessage(
      "Ako si pogriješio, izbaci bilo koju kartu da ponovo vučeš!",
      7000,
    );
  }

  handleDiscard(card: Card, cardGO: CardGameObject): boolean {
    if (this.actions.isPending && !this.jokerBonusPending) {
      this.snapBackCard(cardGO);
      this.gameScene.showMessage("Molim sačekajte...");
      return false;
    }

    if (this.actions.isResyncing) {
      this.gameScene.showMessage("Sinhronizacija u toku, molim sačekajte...");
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
    }

    // Guard: Wait for server state to be ready (especially after round transitions)
    if (!this.currentServerState) {
      this.gameScene.showMessage("Čekam stanje igre...");
      this.snapBackCard(cardGO);
      this.isDiscardInProgress = false;
      this.releaseAction();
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
          this.sendAction((id, ack) =>
            this.networkManager.undoSpecialDraw(id, ack),
          );
          this.resetDrawTracking();
        },
        () => {
          this.isDiscardInProgress = false;
          this.releaseAction();
          this.gameScene.showMessage("Dodaj izvučenu kartu u meld prvo!");
        },
      );
      return false;
    }

    if (specialDraw === "finish-with-drawn-card") {
      this.gameScene.showFinishingCardUndoOption(
        cardGO,
        () => {
          this.sendAction((id, ack) =>
            this.networkManager.undoSpecialDraw(id, ack),
          );
          this.resetDrawTracking();
        },
        () => {
          this.isDiscardInProgress = false;
          this.releaseAction();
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
      this.gameScene.showMessage(
        canDiscard.error || "Nije moguće izbaciti kartu",
      );
      this.snapBackCard(cardGO);
      this.isDiscardInProgress = false;
      // The action never reached the server, so do not leave the input locked
      // until the watchdog fires.
      this.releaseAction();
      return false;
    }

    // Optimistic update: the store replaces the snapshot, it never mutates it.
    this.gameState.removeCardFromHand(cardId);

    cardGO.disableInteractive();
    this.gameScene.handManager.removeCard(card);
    this.gameScene.handManager.updateHandDisplay();
    this.gameScene.handManager.updateHandDropZones();

    this.resetDrawTracking();

    // Animate and send to server
    this.gameScene.tweens.add({
      targets: cardGO,
      x: snapPx(width * this.config.layout.DISCARD_PILE.x),
      y: snapPx(height * this.config.layout.DISCARD_PILE.y),
      duration: 150,
      ease: "Power2",
      onUpdate: () => snapTweenPosition(cardGO),
      onComplete: () => {
        this.isDiscardInProgress = false;
        this.sendAction((id, ack) =>
          this.networkManager.discardCard(id, cardId, ack),
        );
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
    if (this.actions.isPending) {
      this.gameScene.showMessage("Molim sačekajte, potez je u toku...");
      return false;
    }

    if (this.actions.isResyncing) {
      this.gameScene.showMessage("Sinhronizacija u toku, molim sačekajte...");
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
      this.gameScene.showMessage(canAdd.error || "Nije moguće dodati tu kartu");
      this.snapBackCard(cardGO);
      return false;
    }
    cardGO.disableInteractive();
    // removeCard only detaches the sprite now; the meld is rebuilt from server
    // state, so dispose this hand sprite explicitly.
    this.gameScene.handManager.removeCard(card);
    this.gameScene.handManager.destroyCardSafely(cardGO);

    const meldOwnerId = this.currentServerState!.players[meldOwner].id;
    // Send to server
    this.sendAction((id, ack) =>
      this.networkManager.addCardToMeld(
        id,
        cardId,
        meldOwnerId,
        meldIndex,
        ack,
      ),
    );
    // Sort meld data for proper visual display

    return true;
  }

  /**
   * IMPROVED: Handle laying melds with proper validation and splitting
   */
  handleLayMelds(selectedCards: Card[]): boolean {
    if (this.actions.isPending) {
      this.gameScene.showMessage("Sačekaj, potez je u toku...");
      return false;
    }

    if (this.actions.isResyncing) {
      this.gameScene.showMessage("Sinhronizacija u toku, molim sačekaj...");
      return false;
    }

    const validation = this.validateSelection(selectedCards);

    if (!validation.isValid) {
      if (validation.invalidCards.length > 0) {
        this.gameScene.showMessage(
          "Neke karte ne mogu formirati ispravne meldove",
        );
      } else {
        this.gameScene.showMessage("Nevažeći meldovi");
      }
      return false;
    }

    if (!validation.meetsOpenRequirement) {
      this.gameScene.showMessage(
        `Potreban je 51 poen za otvaranje (imaš ${validation.score})`,
      );
      return false;
    }

    // Check must keep one card for discard
    const handSize = this.gameScene.handManager.getHandCards().length;
    if (handSize === selectedCards.length) {
      this.gameScene.showMessage(
        "Moraš izbaciti posljednju kartu kako bi pobijedio",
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

    const sent = this.sendAction((id, ack) =>
      this.networkManager.layMelds(id, meldIds, ack),
    );
    if (sent) this.gameScene.handManager.clearSelection();
    return true;
  }

  handleReorderHand(fromIndex: number, toIndex: number): void {
    //this.gameScene.handManager.reorderCard(fromIndex, toIndex);
    this.networkManager.reorderHand(fromIndex, toIndex);
  }

  handleSkipMeld(): void {
    if (this.actions.isPending) {
      this.gameScene.showMessage("Sačekaj, potez je u toku...");
      return;
    }

    if (this.actions.isResyncing) {
      this.gameScene.showMessage("Sinhronizacija u toku, molim sačekaj...");
      return;
    }
    if (!this.gameScene.isMyTurn) {
      this.gameScene.showMessage("Nije tvoj red");
      return;
    }

    if (this.currentServerState?.phase !== "MELD") {
      this.gameScene.showMessage("Možeš preskočiti samo u fazi meldovanja");
      return;
    }

    this.sendAction((id, ack) => this.networkManager.skipMeld(id, ack));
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

    // The server restarted (or cleared) the turn clock after an action that
    // carried no state change — hand reorder, chat, a rejected move. Without
    // this the local countdown kept running to zero even though the server had
    // just given the player a full turn of time back.
    this.networkManager.on(
      SocketEvent.TURN_DEADLINE,
      (payload: TurnDeadlinePayload) => {
        this.gameScene.setTurnDeadline(
          payload.turnDeadline,
          payload.serverTime,
        );
      },
    );

    this.networkManager.on(SocketEvent.GAME_STARTED, () => {
      this.lastProcessedVersion = 0;
      // Also reset other session-scoped fields that should reflect a fresh game
      this.boardCreated = false;
      this.currentServerState = null;
      this.stateChangeTracker.reset();
      // Locks must not survive into a fresh game.
      this.actions.reset();
      this.clearActionTimeout();
      this.clearAwaitVersion();
      this.confirmedVersion = 0;
      this.endResync();
    });

    this.networkManager.on(
      SocketEvent.MY_HAND_UPDATE,
      (payload: MyHandUpdatePayload) => this.handleMyHandUpdate(payload),
    );

    // One atomic snapshot: public state and private hand built from the same
    // server tick, used on join/reconnect/resync.
    this.networkManager.on(
      SocketEvent.GAME_SYNC,
      (payload: GameSyncPayload) => {
        this.handleGameStateUpdate(payload.state);
        this.handleMyHandUpdate(payload.hand);
      },
    );

    // The wire decoder lost track of the card dictionary (a payload was
    // missed). Ask for a full snapshot rather than rendering a broken table.
    this.networkManager.on("sync_required", () => {
      this.beginResync();
      this.networkManager.getGameState("decode-drift");
    });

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
            "Potez poništen — karta je izvučena iz špila",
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

          this.drawnFinishingCardId = null;
        }

        // Reset other tracking
        this.resetDrawTracking();
        this.releaseAction();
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

    this.networkManager.on("disconnected", (reason: string) => {
      console.log("🔌 MultiplayerHandler: socket disconnected —", reason);
      this.releaseAction();
      // The banner itself is driven by the unified `connection_state` event
      // below so browser-level offline and socket drops render consistently.
    });

    this.networkManager.on("reconnecting", (attemptNumber: number) => {
      console.log(`🔄 MultiplayerHandler: reconnect attempt ${attemptNumber}`);
    });

    this.networkManager.on("reconnected", () => {
      console.log("🔄 MultiplayerHandler: socket reconnected");
      this.gameScene.hideConnectionOverlay();
      this.gameScene.showMessage("Ponovno povezano", 2000);

      // Release any in-flight action lock so the user isn't stuck, then wait
      // for a fresh snapshot (the safety timer releases the lock if it never
      // arrives).
      this.releaseAction();
      this.beginResync();
      this.networkManager.rejoinRoom();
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
            "Nemaš vezu sa internetom. Provjeri vezu i pokušaj ponovo.",
            () => this.networkManager.retryConnection(),
          );
          break;
        case "disconnected":
          this.gameScene.showConnectionOverlay(
            "Veza je prekinuta. Pokušaj ponovo da nastaviš.",
            () => this.networkManager.retryConnection(),
          );
          break;
        case "reconnecting":
          this.gameScene.showConnectionOverlay(
            state.attempt
              ? `Ponovno povezivanje… (pokušaj ${state.attempt})`
              : "Ponovno povezivanje…",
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
        // The server answers a rejoin with a private GAME_SYNC, so there is
        // nothing to request here. Asking as well would duplicate the snapshot.
        if (this.actions.isResyncing) {
          console.log("📡 Rejoin confirmed — awaiting GAME_SYNC");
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
    // Never rewind past a version an ack already confirmed.
    const floor = Math.max(this.lastProcessedVersion, this.confirmedVersion);
    if (state.version < floor) {
      console.log(
        `⏭️ Ignoring stale state version ${state.version} (floor ${floor})`,
      );
      return;
    }

    // Update last processed version
    this.lastProcessedVersion = state.version;

    // The action lock is released by the ack for the action that produced this
    // state, never by comparing versions — a version match says nothing about
    // whether *our* move is the one that was applied.
    if (this.actions.isIdle) this.clearActionTimeout();

    const previousState = this.currentServerState;
    // Public snapshots never carry a private hand, so keep the slice we already
    // hold (it is refreshed separately by MY_HAND_UPDATE / GAME_SYNC).
    this.gameState.replace(
      state.myHand || !previousState?.myHand
        ? state
        : {
            ...state,
            myHand: previousState.myHand,
            drewFinishingCard: previousState.drewFinishingCard,
          },
    );

    const changes = this.stateChangeTracker.detectChanges(
      this.currentServerState!,
    );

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

    if (changes.meldsChanged) {
      this.updateMelds(state);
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

    const view = this.getView();
    this.gameScene.setIsMyTurn(view?.isMyTurn ?? false);
    this.gameScene.setCurrentPhase(state.phase as GamePhase);
    this.gameScene.setTurnNumber(state.turnNumber);
    this.gameScene.setNumPlayers(state.players.length);
    // The countdown belongs to whoever is on the clock, so every client sees it.
    this.gameScene.setTurnDeadline(
      state.turnDeadline ?? null,
      state.serverTime,
    );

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
        "Ako si pogriješio, izbaci bilo koju kartu da ponovo vučeš!",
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
    }
    if (this.actions.isResyncing) {
      this.endResync();
      this.gameScene.showMessage("Sinhronizacija je završena.", 2000);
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

    // A patch can touch more than the actor: adding to another player's meld
    // changes that owner's entry too. Re-render every entry it carries and
    // leave the untouched ones alone (rebuilding them was pure sprite churn).
    const changed = delta.changedPlayers
      .map((player) => ({
        player,
        index: prev.players.findIndex((p) => p.id === player.id),
      }))
      .filter(({ index }) => index >= 0);
    const newlyOpened = changed.filter(
      ({ player, index }) =>
        player.hasOpened && !prev.players[index]?.hasOpened,
    );

    const next = this.gameState.applyDelta(delta);
    if (!next) return;

    if (delta.version !== undefined) this.lastProcessedVersion = delta.version;
    this.jokerBonusPending = delta.jokerDiscardPending ?? false;

    for (const { player, index } of changed) {
      this.gameScene.meldManager.updatePlayerFromServerState(
        index,
        player.melds,
        (cards) => StateSync.serverCardsToClient(cards),
      );
    }
    this.gameScene.updateScores();
    this.gameScene.meldManager.refreshMeldViewIfOpen((pi) =>
      this.getPlayerMelds(pi),
    );

    // Only other players: this runs for the local player too when *I* lay my
    // melds, and switching the view to myself hid the opponent I was looking at.
    for (const { player, index } of newlyOpened) {
      if (index === this.getMyPlayerIndex()) continue;
      this.gameScene.meldManager.showOpponentMelds(index, player.melds);
      this.gameScene.playerIconManager.flashMeldIndicator(index);
    }

    const prevTop = prev.discardPileTop;
    const nextTop = delta.discardPileTop;
    if (nextTop && nextTop.id !== prevTop?.id) {
      this.updateDiscardPile(nextTop);
    }

    this.gameScene.setCurrentPhase(next.phase);
    this.gameScene.setIsMyTurn(next.currentPlayerId === this.myPlayerId);
    this.gameScene.setTurnDeadline(next.turnDeadline ?? null, next.serverTime);
    this.gameScene.updatePhaseUI();

    // A delta proves the state stream is flowing and decodable. Releasing the
    // resync lock only on a *full* snapshot meant one held here through an
    // entire chain of bot turns — all of which emit deltas only — so the human
    // came back to a locked board while their turn clock was already running.
    if (this.actions.isResyncing) {
      this.endResync();
    }
  }

  private handleMyHandUpdate(payload: MyHandUpdatePayload): void {
    if (!this.currentServerState) return;
    if (
      payload.version !== undefined &&
      this.lastProcessedVersion > payload.version
    )
      return;
    const previousHand = this.currentServerState.myHand ?? [];

    // Replace, never mutate: the previous snapshot stays sealed and intact.
    // The public state version is left alone — a hand payload is fresher than
    // the last public snapshot but does not itself advance it.
    this.gameState.setMyHand(payload.myHand, payload.drewFinishingCard);
    this.updateHand(payload.myHand);
    this.warnOnNewJoker(previousHand, payload.myHand);
  }

  /**
   * Tell the player when a joker lands in their hand (normally a replacement
   * returned from a meld).
   *
   * This belongs to the hand payload rather than the public snapshot: the hand
   * is the only place a joker can appear, and it arrives as its own slice.
   */
  private warnOnNewJoker(
    previousHand: readonly CardData[],
    currentHand: readonly CardData[],
  ): void {
    const previousIds = new Set(previousHand.map((card) => card.id));
    const newJoker = currentHand.find(
      (card) =>
        !previousIds.has(card.id) &&
        (card.suit === "JOKER_RED" || card.suit === "JOKER_BLACK"),
    );
    if (newJoker) this.gameScene.showMessage("🃏 Džoker je u tvojoj ruci");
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
    this.resetDrawTracking();
    this.stateChangeTracker.reset();
    this.gameState.clear();
    this.hasPredictedThisRound = false;
    this.predictionRevealed = false;
    this.predictorIds.clear();
    this.gameScene.resetPredictionUI();

    this.hasPredictedThisRound = false;
    this.predictorIds.clear();

    // Locks must not survive a round transition.
    this.actions.reset();
    this.clearActionTimeout();
    this.clearAwaitVersion();
    this.confirmedVersion = 0;
    this.endResync();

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
        this.networkManager.getGameState("timeout");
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
    // Placed from the shared layout; `updateLayout` below repositions it too.
    this.gameScene.dragDropManager.createDiscardDropZone();

    this.gameScene.playerIconManager.createIcons();
    this.gameScene.updateLayout(this.gameScene.scale);
  }

  /**
   * Render the private hand from a server snapshot.
   *
   * One reconciliation pass handles every case — a full snapshot, a single
   * drawn card, a discard, an undo. Cards are matched by id, so survivors keep
   * their sprites and only genuinely new cards animate in from their source.
   */
  private updateHand(serverCards: CardData[]): void {
    const { width, height } = this.gameScene.scale;
    const cards = StateSync.serverCardsToClient(serverCards);

    if (this.drawnFinishingCardId) {
      this.gameScene.finishingCardSprite?.setVisible(false);
    }

    this.gameScene.handManager.reconcile(cards, {
      sourcePosition: (cardId) => {
        if (cardId === this.drewFromDiscardId) {
          return {
            x: width * this.config.layout.DISCARD_PILE.x,
            y: height * this.config.layout.DISCARD_PILE.y,
          };
        }
        if (cardId === this.drawnFinishingCardId) {
          return {
            x: width * this.config.layout.FINISHING_CARD.x,
            y: height * this.config.layout.FINISHING_CARD.y,
          };
        }
        return {
          x: width * this.config.layout.DRAW_PILE.x,
          y: height * this.config.layout.DRAW_PILE.y,
        };
      },
    });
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
    this.releaseAction();
    this.endResync();

    if (error.code === ErrorCode.PLAYER_NOT_FOUND) {
      this.networkManager.disconnect();
      // No MenuScene exists; the shell owns the menu now. Reveal it even if
      // stopping the scene throws, or the player is stranded on a dead board.
      try {
        (this.gameScene as unknown as Phaser.Scene).scene.stop(SCENE_KEYS.GAME);
      } finally {
        requestMenu();
      }
      return;
    }

    // Only resync when the client may actually be out of step. Every other
    // error is the server rejecting an action, where local state is still
    // valid — and `getGameState()` is itself rate-limited, so resyncing on each
    // rejection could sustain a request loop.
    if (RESYNC_ERROR_CODES.has(error.code)) {
      this.networkManager.getGameState("unknown");
    }
    this.gameScene.showMessage(resolveErrorMessage(error), 7000);
  }

  private handlePlayerLeft(data: PlayerLeftData): void {
    const playerName = data.playerName || "Igrač";
    const disconnected = data.disconnected || false;

    if (disconnected) {
      this.gameScene.showMessage(
        `${playerName} je prekinuo vezu — čekam ponovno povezivanje...`,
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
      this.gameScene.showMessage(`${playerName} je napustio igru`);
    }

    this.gameScene.playerIconManager.updateAll();
  }

  private handlePlayerReconnected(data: PlayerReconnectedData): void {
    const playerName = data.playerName || "Igrač";
    this.gameScene.showMessage(`${playerName} se ponovno povezao!`);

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
      if (this.actions.isPending) {
        this.actions.timeout();
        this.gameScene.showMessage(
          resolveErrorMessage({ code: ErrorCode.ACK_TIMEOUT }),
          3000,
        );
        this.networkManager.getGameState("timeout");
        this.beginResyncSafety();
        console.warn("⚠️ Action timeout – lock released");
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

  /**
   * Send one gameplay action and track it until the server acknowledges it.
   *
   * The lock is taken before the emit and released by the ack, so the client
   * never guesses success from a later state broadcast. `send` returns false
   * when the socket refused to emit (not connected), in which case the action
   * never left and the lock is released immediately.
   */
  private sendAction(
    send: (
      requestId: string,
      onAck: (ack: ActionAck) => void,
    ) => ActionEmitResult,
  ): boolean {
    const requestId = createRequestId();
    this.actions.begin(requestId);

    const result = send(requestId, (ack) =>
      this.handleActionAck(requestId, ack),
    );

    if (result === "rejected") {
      this.releaseAction();
      return false;
    }

    if (result === "queued") {
      // Offline: the network layer holds the intent and replays it on
      // reconnect, so there is nothing to time out yet. If the intent expires,
      // the network layer reports ACK_TIMEOUT, which releases this lock.
      this.clearActionTimeout();
      return true;
    }

    this.startActionTimeout();
    return true;
  }

  /** Acknowledge one action: release the lock and surface a rejection. */
  private handleActionAck(requestId: string, ack: ActionAck): void {
    if (this.actions.settle(requestId) === "released") {
      this.clearActionTimeout();
    }

    if (ack.ok) {
      if (typeof ack.version === "number") {
        this.confirmVersion(ack.version);
      }
      return;
    }

    const code = ack.code ?? "";
    this.gameScene.showMessage(
      resolveErrorMessage({ code, message: ack.message }),
      5000,
    );

    // A rejection that means "we may be out of step" is worth a fresh
    // snapshot; a rule rejection (wrong turn, invalid meld) is not.
    if (RESYNC_ERROR_CODES.has(code)) {
      this.beginResync();
      this.networkManager.getGameState("unknown");
    }
  }

  /** Release any action lock (local abort, not a server outcome). */
  private releaseAction(): void {
    this.actions.reject();
    this.clearActionTimeout();
  }

  /**
   * Record the version an ack confirmed, and make sure we actually receive it.
   *
   * The ack says "your action produced version N". The snapshot carrying N
   * normally arrives in the same tick, but if it is lost the client would sit on
   * pre-action state with no way to notice. Waiting for it (and resyncing if it
   * does not arrive) turns that into a recovered case instead of a silent
   * divergence.
   */
  private confirmVersion(version: number): void {
    if (version > this.confirmedVersion) this.confirmedVersion = version;
    if ((this.currentServerState?.version ?? 0) >= version) {
      this.clearAwaitVersion();
      return;
    }

    this.awaitedVersion = version;
    if (this.awaitVersionTimer) clearTimeout(this.awaitVersionTimer);
    this.awaitVersionTimer = setTimeout(() => {
      this.awaitVersionTimer = null;
      const awaited = this.awaitedVersion;
      this.awaitedVersion = null;
      if (
        awaited !== null &&
        (this.currentServerState?.version ?? 0) < awaited
      ) {
        console.warn(
          `⚠️ Acked version ${awaited} never arrived — requesting a resync`,
        );
        this.beginResync();
        this.networkManager.getGameState("timeout");
      }
    }, 2000);
  }

  private clearAwaitVersion(): void {
    this.awaitedVersion = null;
    if (this.awaitVersionTimer) {
      clearTimeout(this.awaitVersionTimer);
      this.awaitVersionTimer = null;
    }
  }

  /** Lock input until a full snapshot arrives. */
  private beginResync(): void {
    this.actions.beginResync();
    this.beginResyncSafety();
  }

  private endResync(): void {
    this.actions.endResync();
    this.clearResyncSafety();
  }

  /**
   * If the snapshot we asked for is lost or arrives stale, release the resync
   * lock after 5s so a dropped packet cannot leave the player stuck.
   */
  private beginResyncSafety(): void {
    this.clearResyncSafety();
    this.resyncTimeoutId = setTimeout(() => {
      this.resyncTimeoutId = null;
      if (this.actions.isResyncing) {
        console.warn("⚠️ Resync safety timeout fired — releasing lock");
        this.actions.endResync();
      }
    }, 5000);
  }

  private clearResyncSafety(): void {
    if (this.resyncTimeoutId) {
      clearTimeout(this.resyncTimeoutId);
      this.resyncTimeoutId = null;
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
        onUpdate: () => snapTweenPosition(cardGO),
      });
    }
  }
}
