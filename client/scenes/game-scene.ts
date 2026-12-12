import * as Phaser from "phaser";
import { Card } from "../lib/card";
import { NetworkManager } from "../lib/network-manager";
import {
  SCENE_KEYS,
  COLORS,
  DEPTHS,
  ASSET_KEYS,
  ASSET_EVENTS,
  GAME_CONSTANTS,
} from "./common";
import { UIHelpers } from "../lib/ui-helpers";
import { hex } from "../lib/palette";
import { AIDifficulty } from "../lib/ai-player";
import { normalizeDifficulty } from "../lib/ai-difficulty";
import { createChatWheel, type ChatWheel } from "../lib/chat-wheel-dom";
import { fetchChatWheel, getCachedAvatarUrl } from "../lib/auth";
import {
  createChatMessages,
  type ChatMessages,
} from "../lib/chat-messages-dom";
import { returnToLobby } from "../lib/lobby-bridge";
import { requestMenu } from "../lib/game-bridge";
import {
  CardData,
  GamePhase,
  FinalResults,
} from "../../shared/types/socket-events";
import { predictionPointsForStreak } from "../../shared/scoring/round-scoring";
import { FONT_FAMILIES } from "../lib/fonts";
// Import managers
import {
  HandManager,
  MeldManager,
  PlayerIconManager,
  DragDropManager,
  AIManager,
  CardGameObject,
  PlayerDisplayInfo,
} from "./managers";
import { computeGameLayout } from "./managers/game-layout";
import { TableVisitors } from "./managers/TableVisitors";
import {
  createLoungeButton,
  createLoungeModal,
  type LoungeModal,
} from "../lib/minigame/lounge-modal";
import { designToCss } from "../lib/overlay-anchors";
import { CARD_FRAMES } from "../lib/card-frames";

// Import handlers
import { SinglePlayerHandler, MultiplayerHandler } from "./handlers";

import { LayoutManager, LayoutMetrics } from "../lib/layout-manager";
import { snapPx } from "./managers/hand-layout";
import { clockOffset, describeTurnCountdown } from "../lib/turn-countdown";
import { VoiceClipManager } from "../lib/voice-manager";
import {
  createThemeBackground,
  type ThemeBackground,
} from "../lib/theme-background";

// =============================================================================
// CONSTANTS
// =============================================================================
const LAYOUT = {
  DISCARD_PILE: { x: 0.6, y: 0.5 },
  DRAW_PILE: { x: 0.4, y: 0.5 },
  FINISHING_CARD: { x: 0.5, y: 0.48 },
} as const;

/**
 * Launch payload for the game scene. Multiplayer carries a live NetworkManager;
 * single-player carries either a resolved `gameConfig` or loose overrides used
 * when the scene is started directly.
 */
export type GameSceneLaunchData =
  | {
      isMultiplayer: true;
      networkManager: NetworkManager;
      roomId: string | null;
    }
  | {
      isMultiplayer?: false;
      gameConfig?: {
        maxPlayers?: number;
        rounds?: number;
        aiCount?: number;
        /** Bot skill tier chosen on the setup screen. */
        aiDifficulty?: AIDifficulty;
        predictionEnabled?: boolean;
      };
      numPlayers?: number;
      numRounds?: number;
      aiDifficulty?: AIDifficulty;
      predictionEnabled?: boolean;
    };

// =============================================================================
// GAME SCENE - LEAN COORDINATOR
// =============================================================================

/**
 * Geometry of the in-game "← Meni" button, in design px.
 *
 * Shared with the DOM mini-games launcher, which is placed beside it. Declared
 * here rather than duplicated so the launcher cannot drift off the button it is
 * supposed to sit next to.
 */
const MENU_BUTTON_WIDTH = 140;
const MENU_BUTTON_HEIGHT = 70;

/**
 * The in-match mini-games launcher is drawn at half the menu button's scale.
 * At full size it dominated the table while an opponent was thinking, which is
 * exactly when it is shown.
 */
const LOUNGE_BUTTON_SCALE = 0.5;

export class GameScene extends Phaser.Scene {
  // -------------------------------------------------------------------------
  // Mode Configuration
  // -------------------------------------------------------------------------
  private isMultiplayer: boolean = false;
  private networkManager: NetworkManager | null = null;
  private myPlayerId: string | null = null;
  private layoutManager!: LayoutManager;
  private currentMetrics!: LayoutMetrics;

  // Single player configuration
  private numPlayers: number = 4; // Default value
  private numRounds: number = 10; // Default value
  private currentRound: number = 1; // Add this
  private totalScores: Map<number | string, number> = new Map(); // Track scores across rounds
  private aiDifficulty: AIDifficulty = AIDifficulty.EXPERT; // Default value
  private predictionEnabled: boolean = true; // Single-player "guess the round" bet

  // -------------------------------------------------------------------------
  // Managers
  // -------------------------------------------------------------------------
  public handManager!: HandManager;
  public meldManager!: MeldManager;
  public playerIconManager!: PlayerIconManager;
  public dragDropManager!: DragDropManager;
  /** Ambient insects on the felt. Pure decoration, never touches game state. */
  private tableVisitors: TableVisitors | null = null;

  // Waiting lounge. Only reachable in multiplayer: a bot turn takes about a
  // second, so solo has no dead time worth filling (and the button would
  // flicker on and off as the turn passes around the table).
  private loungeLauncher: HTMLButtonElement | null = null;
  private loungeModal: LoungeModal | null = null;
  public aiManager!: AIManager;

  // -------------------------------------------------------------------------
  // Mode Handlers
  // -------------------------------------------------------------------------
  private singlePlayerHandler: SinglePlayerHandler | null = null;
  private multiplayerHandler: MultiplayerHandler | null = null;

  // -------------------------------------------------------------------------
  // Game Objects
  // -------------------------------------------------------------------------
  private drawPileSprites: Phaser.GameObjects.Image[] = [];
  public discardPileSprite: Phaser.GameObjects.Image | null = null;
  public discardPileRectangle: Phaser.GameObjects.Rectangle | null = null;
  public finishingCardSprite: Phaser.GameObjects.Image | null = null;
  private drawZone: Phaser.GameObjects.Zone | null = null;

  // -------------------------------------------------------------------------
  // UI Elements
  // -------------------------------------------------------------------------
  private phaseText: Phaser.GameObjects.Text | null = null;
  private turnIndicator: Phaser.GameObjects.Text | null = null;
  private turnTimerText: Phaser.GameObjects.Text | null = null;
  /** Server-published deadline for the current turn, if one applies. */
  private turnDeadline: number | null = null;
  /** `serverTime - Date.now()` at the last snapshot, to correct clock skew. */
  private clockOffsetMs: number = 0;
  private turnTimerEvent: Phaser.Time.TimerEvent | null = null;
  private meldScoreText: Phaser.GameObjects.Text | null = null;
  private meldButton: Phaser.GameObjects.Container | null = null;
  private backBtn: Phaser.GameObjects.Container | null = null;
  private undoDialog: Phaser.GameObjects.Container | null = null;
  private scoreDisplay: Phaser.GameObjects.Container | null = null;
  private roundTitleText: Phaser.GameObjects.Text | null = null;
  private standingsTitleText: Phaser.GameObjects.Text | null = null;
  private scoreDisplayShown: boolean = false;
  private standingsListContainer: Phaser.GameObjects.Container | null = null;
  // Reused standings rows, split into a rank column and a body column so the
  // medals/numbers and the names line up vertically. Rebuilt only when the
  // roster size changes; otherwise updated in place to avoid per-broadcast
  // destroy+recreate churn.
  private standingsRows: Array<{
    rank: Phaser.GameObjects.Text;
    body: Phaser.GameObjects.Text;
  }> = [];
  private finishingCardFlashTween: Phaser.Tweens.Tween | null = null;
  private finishingCardFlashTimer: Phaser.Time.TimerEvent | null = null;
  private connectionOverlay: Phaser.GameObjects.Container | null = null;
  private floatingMessage: Phaser.GameObjects.Container | null = null;
  private chatWheel: ChatWheel | null = null;
  private voiceManager: VoiceClipManager | null = null;
  private chatMessageDisplay: ChatMessages | null = null;
  private roundEndBanner?: Phaser.GameObjects.Text;
  private predictWinContainer: Phaser.GameObjects.Container | null = null;
  private predictionUIClosed: boolean = false;
  private predictionRevealed: boolean = false;
  /** True while the "Napusti igru?" dialog is up, so it cannot stack. */
  private leavePromptOpen = false;

  /** Shared themed backdrop. */
  private themeBg!: ThemeBackground;

  // -------------------------------------------------------------------------
  // State (public for handlers)
  // -------------------------------------------------------------------------
  public isMyTurn: boolean = false;
  public currentPhase: GamePhase = GamePhase.DRAW;
  public turnNumber: number = 0;

  constructor() {
    super({ key: SCENE_KEYS.GAME });
  }

  // ==========================================================================
  // PHASER LIFECYCLE
  // ==========================================================================

  init(data: GameSceneLaunchData): void {
    this.isMultiplayer = data.isMultiplayer || false;

    if (data.isMultiplayer) {
      this.networkManager = data.networkManager;
      this.myPlayerId = this.networkManager?.getPlayerId() || null;
    } else {
      if (data.gameConfig) {
        this.numPlayers = data.gameConfig.maxPlayers || 4;
        this.numRounds = data.gameConfig.rounds || 3;
        this.aiDifficulty = normalizeDifficulty(data.gameConfig.aiDifficulty);
        this.predictionEnabled = data.gameConfig.predictionEnabled ?? true;
      } else {
        // Fallback for direct scene start
        this.numPlayers = data.numPlayers || 4;
        this.numRounds = data.numRounds || 3;
        this.aiDifficulty = normalizeDifficulty(data.aiDifficulty);
        this.predictionEnabled = data.predictionEnabled ?? true;
      }

      this.currentRound = 1;
      this.totalScores = new Map();
      // Initialize total scores for all players
      for (let i = 0; i < this.numPlayers; i++) {
        this.totalScores.set(i, 0);
      }
    }
  }

  create(): void {
    const viewport = this.viewportSize();
    this.layoutManager = new LayoutManager(
      viewport.width,
      viewport.height,
      this.cssPerDesignScale(),
    );
    this.currentMetrics = this.layoutManager.getMetrics();

    // Themed backdrop (kept behind everything at a negative depth).
    this.themeBg = createThemeBackground(this, { stars: 30 });

    this.initializeManagers();
    this.input.dragDistanceThreshold = 10;
    this.createUI();

    // The card art loads in the background (CardPreloadScene) so it never
    // blocks the menu. If it is still in flight, wait for the completion event
    // instead of building cards against the missing texture. The back is a
    // separate texture loaded in the same pass, so both must be present.
    if (
      !this.textures.exists(ASSET_KEYS.CARDS) ||
      !this.textures.exists(ASSET_KEYS.CARD_BACK)
    ) {
      this.showMessage("Učitavam karte...", 500);
      this.game.events.once(ASSET_EVENTS.CARD_ATLAS_READY, () => {
        if (this.scene.isActive()) this.setupGameMode();
      });
    } else {
      this.setupGameMode();
    }

    this.createScoreDisplay();
    this.createLoungeLauncher();

    this.updateLayout(this.scale);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, this.shutdown, this);
    // Listen for resize events
    this.scale.on("resize", this.updateLayout, this);
  }

  private setupGameMode(): void {
    if (this.isMultiplayer) {
      this.setupMultiplayerMode();
    } else {
      this.setupSinglePlayerMode();
    }
  }

  shutdown(): void {
    // Remove resize listener
    this.scale.off("resize", this.updateLayout, this);
    this.tableVisitors?.destroy();
    this.tableVisitors = null;
    this.loungeModal?.destroy();
    this.loungeModal = null;
    this.loungeLauncher?.remove();
    this.loungeLauncher = null;
    // Destroy all custom game objects
    this.destroyDrawPile();
    this.destroyDiscardPile();
    this.destroyFinishingCard();

    // Destroy UI elements
    this.turnTimerEvent?.destroy();
    this.turnTimerEvent = null;
    this.turnTimerText?.destroy();
    this.turnTimerText = null;
    this.turnDeadline = null;
    this.phaseText?.destroy();
    this.turnIndicator?.destroy();
    this.meldScoreText?.destroy();
    this.meldButton?.destroy();
    this.backBtn?.destroy();
    this.undoDialog?.destroy();
    this.scoreDisplay?.destroy();
    this.standingsRows = [];
    this.standingsListContainer = null;
    this.standingsTitleText = null;

    this.chatWheel?.destroy();
    this.voiceManager?.destroy();
    this.voiceManager = null;
    this.chatWheel = null;
    this.chatMessageDisplay?.destroy();
    this.chatMessageDisplay = null;
    this.floatingMessage?.destroy();
    this.floatingMessage = null;
    this.predictWinContainer?.destroy();

    this.singlePlayerHandler?.destroy();
    this.multiplayerHandler?.destroy();

    this.singlePlayerHandler = null;
    this.multiplayerHandler = null;

    this.handManager.destroy();
    this.meldManager.destroy();
    this.playerIconManager.destroy();
    this.playerIconManager.setVoiceManager(null);
    this.dragDropManager.destroy();
    this.aiManager.destroy();

    this.undoDialog?.destroy();
    this.scoreDisplay?.destroy();

    this.totalScores.clear();
    this.currentRound = 1;
    this.isMyTurn = false;
    this.leavePromptOpen = false;
    this.currentPhase = GamePhase.DRAW;
    this.hideConnectionOverlay();
  }

  // ==========================================================================
  // STATE SETTERS (for handlers)
  // ==========================================================================

  setIsMyTurn(value: boolean): void {
    const changed = this.isMyTurn !== value;
    this.isMyTurn = value;
    if (changed && this.isMyTurn) {
      // The lounge must never sit over the table while the player has a turn
      // on a 60-second clock: the banner warns, then it closes itself.
      this.loungeModal?.alertThenClose("Tvoj red!");
      this.notifyTurnStart();
      if (this.finishingCardSprite) {
        this.stopFinishingCardFlash();
        this.flashFinishingCardOnce();
      }
    } else if (!this.isMyTurn) {
      this.stopFinishingCardFlash();
    }
    this.updatePhaseUI();
    this.updateMeldUI();
    this.updateLoungeVisibility();
  }

  setCurrentPhase(phase: GamePhase): void {
    this.currentPhase = phase;
    this.updateMeldUI();
  }
  setTurnNumber(value: number): void {
    this.turnNumber = value;
  }
  getTurnNumber(): number {
    return this.turnNumber;
  }
  setNumPlayers(value: number): void {
    this.numPlayers = value;
  }

  // ==========================================================================
  // MANAGER INITIALIZATION
  // ==========================================================================

  private initializeManagers(): void {
    this.handManager = new HandManager(this, {
      isMultiplayer: () => this.isMultiplayer,
      getCardId: (card) =>
        this.isMultiplayer ? card.serverId || card.id : card.id,
      hasPlayerOpened: () => this.getHandler()?.hasPlayerOpened(0) ?? false,
      onSelectionChanged: () => {
        this.updateMeldUI();
      },
      getLayoutMetrics: () => this.currentMetrics,
    });

    this.meldManager = new MeldManager(this, {
      isMultiplayer: () => this.isMultiplayer,
      getMyPlayerIndex: () =>
        this.isMultiplayer
          ? (this.multiplayerHandler?.getMyPlayerIndex() ?? 0)
          : 0,
      getOpponentIndex: (idx) => {
        const myIdx = this.isMultiplayer
          ? (this.multiplayerHandler?.getMyPlayerIndex() ?? 0)
          : 0;
        return idx < myIdx ? idx : idx - 1;
      },
      showMessage: (text) => this.showMessage(text),
      onDisplayOpponentMelds: (idx) =>
        this.playerIconManager.setDisplayedOpponent(idx),
      getLayoutMetrics: () => this.currentMetrics,
    });

    this.playerIconManager = new PlayerIconManager(this, {
      getPlayersInfo: () => this.getPlayersDisplayInfo(),
      onPlayerClick: (idx) => this.viewPlayerMelds(idx),
      getLayoutMetrics: () => this.currentMetrics,
    });

    this.dragDropManager = new DragDropManager(this, {
      isMyTurn: () => this.isMyTurn,
      getCurrentPhase: () => this.currentPhase,
      isMultiplayer: () => this.isMultiplayer,
      isCardSelected: (cardGO) => this.handManager.isSelected(cardGO),
      getCardSpriteIndex: (cardGO) => this.handManager.getSpriteIndex(cardGO),
      onCardDeselect: (cardGO) => this.handManager.deselectCard(cardGO),
      onHandReorder: (from, to) => this.handleHandReorder(from, to),
      onDiscardDrop: (card, cardGO) => this.handleDiscardDrop(card, cardGO),
      onMeldDrop: (card, cardGO, owner, idx) =>
        this.handleMeldDrop(card, cardGO, owner, idx),
      showMessage: (text) => this.showMessage(text),
      updateHandDisplay: () => this.handManager.updateHandDisplay(),
      updateHandDropZones: () => this.handManager.updateHandDropZones(),
      getLayoutMetrics: () => this.currentMetrics,
    });
    this.dragDropManager.setup();

    // Decoration only, so it is started unconditionally rather than gated on
    // turn or mode. It never reads or writes game state.
    this.tableVisitors = new TableVisitors(this, {
      getLayoutMetrics: () => this.currentMetrics,
    });
    this.tableVisitors.start();

    this.aiManager = new AIManager(
      this,
      {
        getLogic: () => this.singlePlayerHandler?.getLogic() ?? null,
        showMessage: (text) => this.showMessage(text),
        updatePlayerIcons: () => this.playerIconManager.updateAll(),
        onOpponentOpened: (idx) => {
          const melds = this.singlePlayerHandler?.getPlayerMelds(idx) ?? [];
          this.meldManager.showOpponentMelds(idx, melds);
        },
      },
      // `init()` has already run, so the tier chosen on the setup screen is
      // known here.
      { difficulty: this.aiDifficulty },
    );
  }

  // ==========================================================================
  // MODE SETUP
  // ==========================================================================

  private setupSinglePlayerMode(): void {
    this.singlePlayerHandler = new SinglePlayerHandler(this, {
      numPlayers: this.numPlayers,
      numRounds: this.numRounds, // Add this
      predictionEnabled: this.predictionEnabled,
      layout: LAYOUT,
    });
    this.singlePlayerHandler.setup();
  }

  private setupMultiplayerMode(): void {
    if (!this.networkManager || !this.myPlayerId) {
      console.error("Missing network configuration");
      return;
    }

    const networkManager = this.networkManager; // ← capture narrowed value
    // Plain DOM overlays, anchored in the old design space so the wheel clears
    // the hand and messages appear in the middle of the screen.
    this.chatMessageDisplay = createChatMessages();
    const roomId = networkManager.getRoomId();
    const playerId = networkManager.getPlayerId();
    this.voiceManager =
      roomId && playerId
        ? new VoiceClipManager(networkManager, roomId, playerId)
        : null;
    this.playerIconManager.setVoiceManager(this.voiceManager);
    fetchChatWheel().then((messages) => {
      if (!this.scene.isActive()) return;
      this.chatWheel = createChatWheel(
        networkManager,
        messages.length === 6 && messages.every((m) => m.trim().length > 0)
          ? messages
          : undefined,
        {
          onStartTalking: () => this.voiceManager?.startTalking(),
          onStopTalking: () => this.voiceManager?.stopTalking(),
          onWheelOpen: () => this.voiceManager?.prepare(),
          onWheelClose: () => this.voiceManager?.release(),
        },
        "game",
      );
    });

    this.multiplayerHandler = new MultiplayerHandler(this, {
      networkManager: this.networkManager,
      myPlayerId: this.myPlayerId,
      layout: LAYOUT,
    });
    this.multiplayerHandler.setup();
  }

  private getHandler(): SinglePlayerHandler | MultiplayerHandler | null {
    return this.isMultiplayer
      ? this.multiplayerHandler
      : this.singlePlayerHandler;
  }

  /**
   * Real viewport dimensions in CSS pixels. Under ENVELOP `scale.width/height`
   * stay fixed at 1920x1080, so LayoutManager needs the parent/window size to
   * compute the actual visibleArea crop on non-16:9 screens.
   */
  private viewportSize(): { width: number; height: number } {
    const parentW = this.scale.parentSize?.width;
    const parentH = this.scale.parentSize?.height;
    if (
      typeof parentW === "number" &&
      parentW > 0 &&
      typeof parentH === "number" &&
      parentH > 0
    ) {
      return { width: parentW, height: parentH };
    }
    if (
      typeof window !== "undefined" &&
      window.innerWidth > 0 &&
      window.innerHeight > 0
    ) {
      return { width: window.innerWidth, height: window.innerHeight };
    }
    return { width: this.scale.width, height: this.scale.height };
  }

  /**
   * CSS pixels per design pixel, as the ENVELOP scaler draws them.
   *
   * Phaser's `scale.displayScale` stores `baseSize / canvasBounds` (design px
   * per CSS px), so its reciprocal is CSS px per design px. Safe area insets
   * arrive in CSS pixels and are divided by this in `LayoutManager` to land in
   * design space.
   */
  private cssPerDesignScale(): number {
    const scale = this.scale.displayScale?.x;
    return typeof scale === "number" && scale > 0 ? 1 / scale : 1;
  }

  // ==========================================================================
  // DRAG/DROP CALLBACKS
  // ==========================================================================

  updateLayout(gameSize: Phaser.Structs.Size | Phaser.Scale.ScaleManager) {
    if (!this.sys.displayList) return;
    const viewport = this.viewportSize();
    this.currentMetrics = this.layoutManager.resize(
      viewport.width,
      viewport.height,
      this.cssPerDesignScale(),
    );
    const safeZone = this.currentMetrics.safeZone;
    const layout = computeGameLayout(this.currentMetrics);
    const cardWidth = layout.card.width;
    const cardHeight = layout.card.height;

    this.themeBg.resize(this.currentMetrics.visibleArea);

    // A. Update Draw Pile & Draw Zone
    if (this.drawPileSprites) {
      this.drawPileSprites.forEach((sprite, i) => {
        sprite.setPosition(
          snapPx(layout.drawPile.x + i * 2),
          snapPx(layout.drawPile.y),
        );
        sprite.setDisplaySize(cardWidth, cardHeight);
      });
    }
    if (this.drawZone) {
      this.drawZone.setPosition(layout.drawPile.x, layout.drawPile.y);
      this.drawZone.setDisplaySize(cardWidth * 2, cardHeight * 1.5);
    }

    // The chat wheel and message stack are DOM overlays anchored to the
    // viewport, so a canvas resize does not move them.

    // B. Update Discard Pile (if applicable)
    if (this.discardPileSprite) {
      this.discardPileSprite.setPosition(
        snapPx(layout.discardPile.x),
        snapPx(layout.discardPile.y),
      );
      this.discardPileSprite.setDisplaySize(cardWidth, cardHeight);
    }

    if (this.discardPileRectangle && this.discardPileRectangle.active) {
      this.discardPileRectangle.setPosition(
        layout.discardPile.x,
        layout.discardPile.y,
      );
      // Update the size (width, height) separately
      this.discardPileRectangle.setDisplaySize(
        cardWidth * 1.1,
        cardHeight * 1.1,
      );
    }

    // 2b. Update Discard Drop Zone (both position and size track card metrics)
    this.dragDropManager.updateDropZones(
      layout.discardPile.x,
      layout.discardPile.y,
      cardWidth + 120,
      cardHeight + 90,
    );

    // 3. Update Finishing Card
    if (this.finishingCardSprite) {
      this.finishingCardSprite.setPosition(
        snapPx(layout.finishingCard.x),
        snapPx(layout.finishingCard.y),
      );
      this.finishingCardSprite.setDisplaySize(cardWidth, cardHeight);
    }

    if (this.phaseText) {
      this.phaseText
        .setPosition(
          safeZone.centerX,
          safeZone.centerY - safeZone.height * 0.17,
        )
        .setFontSize(this.currentMetrics.fontSize.small);
    }

    if (this.turnIndicator) {
      this.turnIndicator
        .setPosition(
          safeZone.centerX,
          safeZone.centerY - safeZone.height * 0.21,
        )
        .setFontSize(this.currentMetrics.fontSize.small);
    }

    if (this.turnTimerText) {
      this.turnTimerText
        .setPosition(safeZone.centerX, this.getTurnTimerY())
        .setFontSize(this.currentMetrics.fontSize.small);
    }

    // 4. Update Player Hand (HandManager handles internal logic)
    this.handManager.handleResize(this.currentMetrics);
    this.meldManager.updateLayout();

    // 6. Update Player Icons
    this.playerIconManager.updateLayout(this.currentMetrics);
    this.updateScoreDisplay();

    // 8. Update Containers
    if (this.meldButton)
      this.meldButton
        .setPosition(layout.meldButton.centerX, layout.meldButton.centerY)
        .setDisplaySize(layout.meldButton.width, layout.meldButton.height);
    if (this.predictWinContainer) {
      this.predictWinContainer.setPosition(
        safeZone.centerX,
        safeZone.bottom - safeZone.height * 0.3,
      );
    }
  }

  private handleHandReorder(from: number, to: number): void {
    this.handManager.reorderCard(from, to);
    this.singlePlayerHandler?.handleReorderHand(from, to);
    this.multiplayerHandler?.handleReorderHand(from, to);
  }

  private handleDiscardDrop(card: Card, cardGO: CardGameObject): void {
    let success = false;

    if (this.isMultiplayer && this.multiplayerHandler) {
      success = this.multiplayerHandler.handleDiscard(card, cardGO);
    } else if (this.singlePlayerHandler) {
      success = this.singlePlayerHandler.handleDiscard(card, cardGO);
    }

    if (!success) {
      this.dragDropManager.snapBack(cardGO);
    }
  }

  private handleMeldDrop(
    card: Card,
    cardGO: CardGameObject,
    owner: number | string,
    idx: number,
  ): void {
    let success = false;

    if (this.isMultiplayer && this.multiplayerHandler) {
      success = this.multiplayerHandler.handleAddToMeld(
        card,
        cardGO,
        owner as number,
        idx,
      );
    } else if (this.singlePlayerHandler) {
      success = this.singlePlayerHandler.handleAddToMeld(
        card,
        owner as number,
        idx,
      );
    }

    if (!success) {
      this.dragDropManager.snapBack(cardGO);
    }
  }

  // ==========================================================================
  // USER ACTIONS
  // ==========================================================================

  private handleDrawPileClick(): void {
    if (!this.isMyTurn || this.currentPhase !== GamePhase.DRAW) {
      this.showMessage("Ne možeš vući kartu trenutno");
      return;
    }

    if (this.isMultiplayer) {
      this.multiplayerHandler?.handleDrawPileClick();
    } else {
      this.singlePlayerHandler?.handleDrawPileClick();
    }
  }

  private handleDiscardPileClick(): void {
    if (!this.isMyTurn || this.currentPhase !== GamePhase.DRAW) {
      this.showMessage("Ne možeš uzeti ovu kartu");
      return;
    }

    if (this.turnNumber < this.numPlayers) {
      this.showMessage("Sačekaj da svi odigraju prvi krug");
      return;
    }

    if (this.isMultiplayer) {
      this.multiplayerHandler?.handleDiscardPileClick();
    } else {
      this.singlePlayerHandler?.handleDiscardPileClick();
    }
  }

  private handleFinishingCardClick(): void {
    if (!this.isMyTurn || this.currentPhase !== GamePhase.DRAW) return;

    if (this.turnNumber < this.numPlayers) {
      this.showMessage("Sačekaj da svi odigraju prvi krug");
      return;
    }

    UIHelpers.createModal(
      this,
      "Remi karta",
      "Jesi li siguran da želiš uzeti remi kartu? \n Imaj na umu da onda moraš i završiti igru u ovom potezu.",
      [
        {
          text: "Da",
          callback: () => {
            if (this.isMultiplayer) {
              this.multiplayerHandler?.handleFinishingCardClick();
            } else {
              this.singlePlayerHandler?.handleFinishingCardClick();
            }
          },
        },
        { text: "Ne, greška", callback: () => {} },
      ],
    );
  }

  private handleLayMelds(): void {
    const selectedCards = this.handManager.getSelectedCardsInOrder();
    if (selectedCards.length < 3) {
      this.showMessage("Odaberi barem 3 karte");
      return;
    }

    if (this.isMultiplayer) {
      this.multiplayerHandler?.handleLayMelds(selectedCards);
    } else if (this.singlePlayerHandler?.handleLayMelds(selectedCards)) {
      this.handManager.clearSelection();
      this.updateMeldUI();
    }
  }

  /** Seat index of the local player (0 in single player). */
  private getMyPlayerIndex(): number {
    return this.isMultiplayer
      ? (this.multiplayerHandler?.getMyPlayerIndex() ?? 0)
      : 0;
  }

  private handlePredictWinClick(): void {
    if (this.isMultiplayer) {
      if (!this.multiplayerHandler) return;
      this.multiplayerHandler.predictWin();
    } else {
      this.singlePlayerHandler?.predictWin();
    }
    this.hidePredictionUI();
  }

  private handleSkipPrediction(): void {
    if (this.isMultiplayer) {
      this.multiplayerHandler?.skipPrediction();
    } else {
      this.singlePlayerHandler?.skipPrediction();
    }
    this.hidePredictionUI();
  }

  private showPredictionUI(): void {
    if (!this.predictWinContainer) return;

    const predictionEnabled = this.isMultiplayer
      ? true
      : (this.singlePlayerHandler?.isPredictionEnabled() ?? false);
    const hasPredicted = this.isMultiplayer
      ? (this.multiplayerHandler?.hasPredicted() ?? false)
      : (this.singlePlayerHandler?.hasPredicted() ?? false);

    const shouldShow =
      predictionEnabled &&
      !this.predictionUIClosed &&
      !this.predictionRevealed &&
      this.isMyTurn &&
      this.turnNumber < this.numPlayers &&
      !hasPredicted;

    this.predictWinContainer.setVisible(shouldShow);
    if (!shouldShow) return;

    const players = this.getPlayersDisplayInfo();
    const myInfo = players.find((p) => p.isMe);
    const streak = myInfo?.predictionStreak ?? 0;
    const points = predictionPointsForStreak(streak);
    const stakesText = this.predictWinContainer.getAt(
      1,
    ) as Phaser.GameObjects.Text;
    stakesText.setText(`Ako pogodiš +${points}, ako izgubiš -${points}`);
  }

  private hidePredictionUI(): void {
    this.predictionUIClosed = true;
    this.predictWinContainer?.setVisible(false);
  }

  private viewPlayerMelds(playerIndex: number): void {
    // Your own melds are always on screen, so there is nothing to inspect.
    // Clicking your own icon used to switch the view to yourself (and, before
    // opening, show "you have not opened yet").
    if (playerIndex === this.getMyPlayerIndex()) return;

    const hasMelds = this.isMultiplayer
      ? (this.multiplayerHandler?.hasPlayerOpened(playerIndex) ?? false)
      : (this.singlePlayerHandler?.hasPlayerOpened(playerIndex) ?? false);

    if (!hasMelds) {
      this.showMessage(`Igrač ${playerIndex + 1} se nije još otvorio`);
      return;
    }

    const getMelds = () =>
      this.isMultiplayer
        ? (this.multiplayerHandler?.getPlayerMelds(playerIndex) ?? [])
        : (this.singlePlayerHandler?.getPlayerMelds(playerIndex) ?? []);

    this.meldManager.togglePlayerMelds(playerIndex, getMelds);
  }

  // ==========================================================================
  // UI CREATION
  // ==========================================================================

  private createUI(): void {
    const safeZone = this.currentMetrics.safeZone;

    this.phaseText = this.add
      .text(safeZone.centerX, safeZone.centerY - safeZone.height * 0.17, "", {
        fontSize: this.currentMetrics.fontSize.small,
        fontFamily: FONT_FAMILIES.data,
        color: "#ffffff",
      })
      .setOrigin(0.5)
      .setDepth(DEPTHS.UI);

    this.turnIndicator = this.add
      .text(safeZone.centerX, safeZone.centerY - safeZone.height * 0.21, "", {
        fontSize: this.currentMetrics.fontSize.small,
        fontFamily: FONT_FAMILIES.data,
        color: hex(COLORS.SUCCESS),
        fontStyle: "bold",
      })
      .setOrigin(0.5)
      .setDepth(DEPTHS.UI);

    // Turn countdown. The server enforces the deadline and force-discards when
    // it passes, so showing the time left turns an unexplained move into an
    // expected one. It sits centred over the opponent meld band — the part of
    // the table that is otherwise empty in the middle — and only appears in the
    // last few seconds (see VISIBLE_SECONDS).
    this.turnTimerText = this.add
      .text(safeZone.centerX, this.getTurnTimerY(), "", {
        fontSize: this.currentMetrics.fontSize.small,
        fontFamily: FONT_FAMILIES.data,
        color: hex(COLORS.TEXT_SECONDARY),
        fontStyle: "bold",
      })
      .setOrigin(0.5)
      .setDepth(DEPTHS.UI)
      .setVisible(false);

    // A clock-driven tick keeps the countdown accurate between broadcasts.
    this.turnTimerEvent = this.time.addEvent({
      delay: 250,
      loop: true,
      callback: () => this.renderTurnTimer(),
    });

    this.meldScoreText = this.add
      .text(0, 0, "0", {
        fontSize: this.currentMetrics.fontSize.normal,
        fontFamily: FONT_FAMILIES.data,
        color: "#ffffff",
        fontStyle: "bold",
      })
      .setOrigin(0.5)
      .setDepth(DEPTHS.UI);
    this.meldButton = UIHelpers.createButton(
      this,
      safeZone.centerX,
      safeZone.bottom - safeZone.height * 0.27,
      "📋 Izbaci karte",
      COLORS.SUCCESS,
      this.currentMetrics.button.width,
      this.currentMetrics.button.height,
      {
        fillColor: COLORS.SUCCESS,
        fillAlpha: 1,
        borderWidth: 3,
        noScale: true,
        textStyle: { fontStyle: "bold" },
      },
    );
    this.meldButton.setDepth(DEPTHS.UI);
    this.meldButton.on("pointerup", () => this.handleLayMelds());
    this.meldButton.setVisible(false);

    this.backBtn = UIHelpers.createButton(
      this,
      0,
      0,
      "← Meni",
      COLORS.PRIMARY,
      MENU_BUTTON_WIDTH,
      MENU_BUTTON_HEIGHT,
      { fillColor: COLORS.SURFACE_ALT },
    );
    this.backBtn.setDepth(DEPTHS.UI);
    this.backBtn.on("pointerup", () => this.handleBackToMenu());

    const questionText = this.add
      .text(0, -55, "Šta misliš, hoćeš li uzeti ovu rundu?", {
        fontSize: this.currentMetrics.fontSize.small,
        fontFamily: FONT_FAMILIES.data,
        color: hex(COLORS.WARNING),
        fontStyle: "bold",
        align: "center",
      })
      .setOrigin(0.5);

    const stakesText = this.add
      .text(0, -28, "Ako pogodiš +X, ako izgubiš -X", {
        fontSize: this.currentMetrics.fontSize.tiny,
        fontFamily: FONT_FAMILIES.data,
        color: "#c7ccd6",
      })
      .setOrigin(0.5);

    const yesBtn = UIHelpers.createButton(
      this,
      -65,
      +20,
      "👑 Da",
      COLORS.WARNING,
      120,
      50,
      { fillColor: 0x8b6914, textStyle: { fontSize: "20px" }, noScale: true },
    );
    yesBtn.on("pointerup", () => this.handlePredictWinClick());

    const skipBtn = UIHelpers.createButton(
      this,
      65,
      +20,
      "Preskoči",
      COLORS.SECONDARY,
      120,
      50,
      { fillColor: 0x444444, textStyle: { fontSize: "20px" }, noScale: true },
    );
    skipBtn.on("pointerup", () => this.handleSkipPrediction());

    this.predictWinContainer = this.add.container(
      safeZone.centerX,
      safeZone.bottom - safeZone.height * 0.5,
      [questionText, stakesText, yesBtn, skipBtn],
    );
    this.predictWinContainer.setDepth(DEPTHS.UI + 1);
    this.predictWinContainer.setVisible(false);
  }

  private createScoreDisplay(): void {
    // Position is set by layoutTopLeftHud().
    this.scoreDisplay = this.add.container(0, 0);

    // Title
    this.roundTitleText = this.add
      .text(0, 0, `Runda ${this.currentRound}/${this.numRounds}`, {
        fontSize: this.currentMetrics.fontSize.small,
        fontFamily: FONT_FAMILIES.data,
        color: hex(COLORS.WARNING),
        fontStyle: "bold",
      })
      .setOrigin(0.5)
      .setShadow(0, 2, "rgba(0,0,0,0.6)", 4, false, true);

    this.standingsTitleText = this.add
      .text(0, 36, "Rezultat  ▾", {
        fontSize: this.currentMetrics.fontSize.small,
        fontFamily: FONT_FAMILIES.data,
        color: hex(COLORS.SUCCESS),
        fontStyle: "bold",
      })
      .setOrigin(0.5)
      .setShadow(0, 2, "rgba(0,0,0,0.6)", 4, false, true)
      .setInteractive({ useHandCursor: true });

    this.standingsTitleText.on("pointerover", () => {
      this.standingsTitleText?.setAlpha(0.75);
    });
    this.standingsTitleText.on("pointerout", () => {
      this.standingsTitleText?.setAlpha(1);
    });

    this.standingsListContainer = this.add.container(0, 68);
    this.standingsListContainer.setVisible(false);

    this.scoreDisplay.add([
      this.roundTitleText,
      this.standingsTitleText,
      this.standingsListContainer,
    ]);
    this.scoreDisplay.setDepth(DEPTHS.UI);

    this.standingsTitleText.on("pointerup", () => {
      this.scoreDisplayShown = !this.scoreDisplayShown;
      if (this.standingsListContainer === null) return;
      this.standingsListContainer.setVisible(this.scoreDisplayShown);
      if (this.standingsTitleText === null) return;
      this.standingsTitleText.setText(
        this.scoreDisplayShown ? "Rezultat  ▴" : "Rezultat  ▾",
      );
      this.updateScoreDisplay();
    });
  }

  /**
   * Centre the top-left HUD column on a single vertical axis. The round/score
   * block is the anchor: its horizontal centre defines the axis, and the meld
   * score and the menu button stack above it, in that order.
   */
  // ==========================================================================
  // WAITING LOUNGE
  // ==========================================================================

  /**
   * The button that opens the mini-game.
   *
   * Mounted lazily as a plain DOM button rather than a Phaser object, because
   * the overlay it opens is DOM too. Positioned in the bottom-left corner
   * stacked above the quick-chat trigger, which is the app's existing
   * convention for floating corner controls; the fixed offsets keep it clear of
   * both that trigger and the hand.
   */
  private createLoungeLauncher(): void {
    this.loungeLauncher?.remove();

    const button = createLoungeButton(() => {
      // Created on first open so the canvas and its loop do not exist in
      // matches where nobody opens it.
      if (!this.loungeModal) {
        this.loungeModal = createLoungeModal();
      }
      this.loungeModal.open();
    });
    button.classList.add("lounge-launcher--ingame");
    document.body.appendChild(button);

    this.loungeLauncher = button;
    this.updateLoungeVisibility();
  }

  /** The lounge is only offered while an opponent is on the clock. */
  private updateLoungeVisibility(): void {
    if (!this.loungeLauncher) return;
    this.loungeLauncher.hidden = !this.isMultiplayer || this.isMyTurn;
  }

  private layoutTopLeftHud(): void {
    const m = this.currentMetrics;
    const sz = m.safeZone;

    // Follow the round text: centring it keeps its left edge at safeZone.left
    // while meld score and menu button share its middle.
    const titleWidth = this.roundTitleText?.width || m.fontSize.small * 4;
    const axisX = sz.left + titleWidth / 2;
    const anchorY = sz.top + sz.height * 0.2;

    const gap = 20;
    const buttonHeight = 70;
    const titleHeight = this.roundTitleText?.height ?? m.fontSize.small;
    const meldHeight = this.meldScoreText?.height ?? m.fontSize.normal;

    // Stack (top -> bottom): meld score, menu button, round/score block.
    let buttonY = anchorY - titleHeight / 2 - gap - buttonHeight / 2;
    let meldY = buttonY - buttonHeight / 2 - gap - meldHeight / 2;

    // Keep the whole column on-screen on short viewports.
    const overflow = sz.top - (meldY - meldHeight / 2);
    const shift = overflow > 0 ? overflow : 0;
    buttonY += shift;
    meldY += shift;

    this.scoreDisplay?.setPosition(axisX, anchorY + shift);
    this.meldScoreText?.setPosition(axisX, meldY);
    this.backBtn?.setPosition(axisX, buttonY);

    this.positionLoungeLauncher(axisX, buttonY);
  }

  /**
   * Park the mini-games launcher to the right of the menu button.
   *
   * The menu button is a Phaser object placed in design coordinates, so the DOM
   * button has to be projected the same way the canvas is. It is anchored by its
   * left edge at the menu button's right edge plus a gap, and vertically centred
   * on the menu button (`translateY(-50%)` in CSS), so the two line up at every
   * viewport without hardcoded offsets.
   *
   * Its size is derived from the same rendered scale as the menu button, so it
   * stays proportionate beside a button that shrinks on a phone. Note that
   * Phaser's `displayScale` is design pixels per CSS pixel, so the conversion
   * to CSS is a division, not a multiplication.
   */
  private positionLoungeLauncher(buttonX: number, buttonY: number): void {
    if (!this.loungeLauncher) return;

    // CSS pixels per design pixel.
    const scale = this.cssPerDesignScale();
    const gap = 14;
    const point = designToCss(buttonX + MENU_BUTTON_WIDTH / 2 + gap, buttonY);

    this.loungeLauncher.style.left = `${Math.round(point.x)}px`;
    this.loungeLauncher.style.top = `${Math.round(point.y)}px`;
    // A compact chip beside the menu button: only an idle-time shortcut, so it
    // is deliberately much smaller than the buttons that matter.
    const height = MENU_BUTTON_HEIGHT * scale * LOUNGE_BUTTON_SCALE;
    this.loungeLauncher.style.setProperty(
      "--lounge-btn-h",
      `${Math.round(height)}px`,
    );
    this.loungeLauncher.style.setProperty(
      "--lounge-btn-font",
      `${Math.round(height * 0.5)}px`,
    );
    this.loungeLauncher.style.setProperty(
      "--lounge-btn-pad",
      `${Math.round(height * 0.5)}px`,
    );
  }

  public updateScoreDisplay(): void {
    const m = this.currentMetrics;
    if (!this.scoreDisplay || !this.standingsListContainer) return;

    if (this.standingsTitleText != null) {
      this.standingsTitleText.setFontSize(m.fontSize.small);
    }
    if (this.roundTitleText != null) {
      this.roundTitleText.setFontSize(m.fontSize.small);
    }
    if (this.meldScoreText != null) {
      this.meldScoreText.setFontSize(m.fontSize.normal);
    }

    this.layoutTopLeftHud();

    if (!this.scoreDisplayShown) return;

    const standings = this.getCurrentStandings();
    const rowHeight = 32;

    // Rebuild the row pool only when the player count changes. Each row is two
    // texts: a right-aligned rank label, and a body (name · points) carrying the
    // original two-space gap, so the names line up in a fixed column.
    if (this.standingsRows.length !== standings.length) {
      this.standingsRows.forEach((row) => {
        row.rank.destroy();
        row.body.destroy();
      });
      this.standingsRows = [];
      for (let i = 0; i < standings.length; i++) {
        const rank = this.add
          .text(0, 0, "", {
            fontSize: m.fontSize.small,
            fontFamily: FONT_FAMILIES.data,
            color: "#E6E6E6",
          })
          .setOrigin(1, 0)
          .setShadow(0, 2, "rgba(0,0,0,0.6)", 4, false, true);
        const body = this.add
          .text(0, 0, "", {
            fontSize: m.fontSize.small,
            fontFamily: FONT_FAMILIES.data,
            color: "#E6E6E6",
          })
          .setOrigin(0, 0)
          .setShadow(0, 2, "rgba(0,0,0,0.6)", 4, false, true);
        this.standingsListContainer.add([rank, body]);
        this.standingsRows.push({ rank, body });
      }
    }

    standings.forEach((player, index) => {
      const row = this.standingsRows[index];
      if (!row) return;
      const place = index + 1;

      const rankLabel =
        place === 1
          ? "🥇"
          : place === 2
            ? "🥈"
            : place === 3
              ? "🥉"
              : `${place}.`;

      const color = player.isMe
        ? hex(COLORS.SUCCESS)
        : player.isCurrentPlayer
          ? hex(COLORS.WARNING)
          : "#E6E6E6";

      // The two leading spaces keep the same rank→name gap as before.
      row.rank.setText(rankLabel);
      row.body.setText(`  ${player.name} · ${player.totalScore} poena`);
      row.rank.setColor(color);
      row.body.setColor(color);
      row.rank.setFontStyle(player.isMe ? "bold" : "normal");
      row.body.setFontStyle(player.isMe ? "bold" : "normal");
    });

    // Widen the rank column to the widest label, then pin the rank (right edge)
    // and the name (left edge, via the body text) to it so both columns line up.
    const rankColWidth = this.standingsRows.reduce(
      (max, row) => Math.max(max, row.rank.width),
      0,
    );

    const leftOffset = 50;

    this.standingsRows.forEach((row, index) => {
      const yPos = index * rowHeight;
      row.rank.setPosition(rankColWidth - leftOffset, yPos);
      row.body.setPosition(rankColWidth - leftOffset, yPos);
    });
  }

  private getCurrentStandings(): Array<{
    id: number | string;
    name: string;
    totalScore: number;
    isMe: boolean;
    isCurrentPlayer: boolean;
  }> {
    const players = this.getPlayersDisplayInfo();

    const standings = players.map((player) => ({
      id: player.id,
      name: player.name,
      totalScore: this.totalScores.get(player.id) || 0,
      isMe: player.isMe,
      isCurrentPlayer: player.isCurrentPlayer,
    }));

    return standings.sort((a, b) => a.totalScore - b.totalScore);
  }

  public getTotalScores(): Map<number | string, number> {
    return this.totalScores;
  }
  public resetPredictionUI(): void {
    this.predictionUIClosed = false;
    this.predictionRevealed = false;
  }

  // ==========================================================================
  // PILE CREATION (called by handlers)
  // ==========================================================================

  createDrawPile(): void {
    const layout = computeGameLayout(this.currentMetrics);
    const cardWidth = layout.card.width;
    const cardHeight = layout.card.height;
    this.drawPileSprites = [];
    for (let i = 0; i < 3; i++) {
      const sprite = this.add
        .image(
          snapPx(layout.drawPile.x + i * 3),
          snapPx(layout.drawPile.y),
          ASSET_KEYS.CARD_BACK,
        )
        .setDisplaySize(cardWidth, cardHeight)
        .setDepth(DEPTHS.CARDS + i)
        .setOrigin(0.5, 0.5);
      this.drawPileSprites.push(sprite);
    }

    this.drawZone = this.add
      .zone(
        layout.drawPile.x,
        layout.drawPile.y,
        cardWidth * 2,
        cardHeight * 1.5,
      )
      .setInteractive({ useHandCursor: true })
      .setOrigin(0.5, 0.5);
    this.drawZone.on("pointerup", () => this.handleDrawPileClick());
  }

  createDiscardPile(): void {
    const layout = computeGameLayout(this.currentMetrics);
    const cardWidth = layout.card.width;
    const cardHeight = layout.card.height;

    this.discardPileRectangle = this.add
      .rectangle(
        layout.discardPile.x,
        layout.discardPile.y,
        cardWidth,
        cardHeight,
        0x333333,
        0.3,
      )
      .setStrokeStyle(2, 0x666666)
      .setDepth(DEPTHS.CARDS - 1);

    this.discardPileSprite = this.add
      .image(
        snapPx(layout.discardPile.x),
        snapPx(layout.discardPile.y),
        ASSET_KEYS.CARDS,
        0,
      )
      .setDisplaySize(cardWidth, cardHeight)
      .setDepth(DEPTHS.CARDS)
      .setVisible(false)
      .setOrigin(0.5, 0.5);

    this.discardPileSprite.setInteractive({ useHandCursor: true });
    this.discardPileSprite.on("pointerup", () => this.handleDiscardPileClick());
  }

  createFinishingCardDisplay(): void {
    const logic = this.singlePlayerHandler?.getLogic();
    if (!logic) return;

    const card = logic.getFinishingCard();
    if (!card) return;

    this.createFinishingCardSprite(this.handManager.getCardFrame(card));
  }

  createFinishingCardFromServer(card: CardData, retryCount = 0): void {
    const frameIndex = this.handManager.getCardFrame(card);
    const texture = this.textures.get(ASSET_KEYS.CARDS);
    const frameValid = texture && frameIndex < texture.frameTotal;

    if (!frameValid && retryCount < 5) {
      this.time.delayedCall(100, () =>
        this.createFinishingCardFromServer(card, retryCount + 1),
      );
      return;
    }
    this.createFinishingCardSprite(frameValid ? frameIndex : 0);

    if (!frameValid) {
      console.warn(
        "Finishing card created with fallback frame – will update later",
      );
    }
  }

  /** Build (or rebuild) the finishing card sprite at its layout position. */
  private createFinishingCardSprite(frameIndex: number): void {
    const layout = computeGameLayout(this.currentMetrics);
    const cardWidth = layout.card.width;
    const cardHeight = layout.card.height;

    if (this.finishingCardSprite) this.finishingCardSprite.destroy();
    this.finishingCardSprite = this.add
      .image(
        snapPx(layout.finishingCard.x),
        snapPx(layout.finishingCard.y),
        ASSET_KEYS.CARDS,
        frameIndex,
      )
      .setDisplaySize(cardWidth, cardHeight)
      .setDepth(DEPTHS.CARDS);

    this.finishingCardSprite.setInteractive({ useHandCursor: true });
    this.finishingCardSprite.on("pointerup", () =>
      this.handleFinishingCardClick(),
    );

    if (this.isMyTurn) {
      this.flashFinishingCardOnce();
    }
  }
  destroyDrawPile(): void {
    this.drawPileSprites.forEach((sprite) => sprite.destroy());
    this.drawPileSprites = [];
    if (this.drawZone) {
      this.drawZone.destroy();
      this.drawZone = null;
    }
  }

  destroyDiscardPile(): void {
    if (this.discardPileSprite) {
      this.discardPileSprite.destroy();
      this.discardPileSprite = null;
    }
    if (this.discardPileRectangle) {
      this.discardPileRectangle.destroy();
      this.discardPileRectangle = null;
    }
  }

  destroyFinishingCard(): void {
    this.stopFinishingCardFlash();
    if (this.finishingCardSprite) {
      this.finishingCardSprite.destroy();
      this.finishingCardSprite = null;
    }
  }

  // ==========================================================================
  // UI UPDATES (called by handlers)
  // ==========================================================================

  /**
   * Apply the server's turn deadline.
   *
   * `serverTime` corrects for clock skew: a device whose clock is a minute off
   * would otherwise render a countdown that is a minute wrong. The offset is
   * recomputed on every snapshot, so drift is corrected as it happens.
   */
  setTurnDeadline(deadline: number | null, serverTime?: number): void {
    if (typeof serverTime === "number") {
      this.clockOffsetMs = clockOffset(serverTime, Date.now());
    }
    this.turnDeadline = deadline ?? null;
    this.renderTurnTimer();
  }

  /**
   * Vertical centre of the opponent meld band, centred on screen.
   *
   * Reuses the shared layout's opponent meld band so the countdown cannot drift
   * away from the melds it is meant to sit above.
   */
  private getTurnTimerY(): number {
    return computeGameLayout(this.currentMetrics).opponentMelds.baseY;
  }

  private renderTurnTimer(): void {
    if (!this.turnTimerText) return;

    const view = describeTurnCountdown(
      this.turnDeadline,
      Date.now(),
      this.clockOffsetMs,
      { gameOver: this.currentPhase === GamePhase.GAME_OVER },
    );

    this.turnTimerText.setVisible(view.visible);
    if (!view.visible) return;

    this.turnTimerText.setText(view.label);
    // Red only in the final seconds: it is the player's only warning before the
    // server plays a move for them.
    this.turnTimerText.setColor(
      view.urgent ? hex(COLORS.ERROR) : hex(COLORS.TEXT_SECONDARY),
    );
  }

  updatePhaseUI(): void {
    const phaseNames: Record<GamePhase, string> = {
      [GamePhase.DRAW]: "VUCI KARTU",
      [GamePhase.MELD]: "IGRAJ",
      [GamePhase.DISCARD]: "IZBACI KARTU",
      [GamePhase.GAME_OVER]: "IGRA ZAVRSENA",
    };

    this.phaseText?.setText(this.isMyTurn ? phaseNames[this.currentPhase] : "");
    this.turnIndicator?.setText(this.isMyTurn ? "TI SI NA REDU" : "SACEKAJ...");
    this.turnIndicator?.setColor(
      this.isMyTurn ? hex(COLORS.SUCCESS) : hex(COLORS.WARNING),
    );
    this.showPredictionUI();
  }

  updateMeldUI(): void {
    const selectedCards = this.handManager.getSelectedCardsInOrder();

    let validation = { score: 0, isValid: false, meetsOpenRequirement: false };

    if (this.singlePlayerHandler) {
      validation = this.singlePlayerHandler.validateSelection(selectedCards);
    } else if (this.multiplayerHandler) {
      validation = this.multiplayerHandler.validateSelection(selectedCards);
    }

    // Update score text
    if (this.meldScoreText) {
      this.meldScoreText.setText(`${validation.score}`);
      this.meldScoreText.setColor(
        validation.score === 0
          ? "#ffffff"
          : validation.meetsOpenRequirement
            ? hex(COLORS.SUCCESS)
            : hex(COLORS.ERROR),
      );
    }
    const firstCycleComplete = this.turnNumber >= this.numPlayers;
    // Update button visibility
    if (this.meldButton) {
      const show =
        firstCycleComplete &&
        this.isMyTurn &&
        this.currentPhase === GamePhase.MELD &&
        selectedCards.length >= 3 &&
        validation.isValid &&
        validation.meetsOpenRequirement;
      this.meldButton.setVisible(show);
    }
  }

  public setPredictionRevealed(value: boolean): void {
    this.predictionRevealed = value;
    if (value) this.hidePredictionUI();
  }

  public updateScores(): void {
    this.updateScoreDisplay();
    this.playerIconManager.updateAll();
  }

  private flashFinishingCardOnce(delayMs: number = 1000): void {
    if (!this.finishingCardSprite || !this.isMyTurn) return;

    this.stopFinishingCardFlash();

    // ✅ Restore correct display size — NOT setScale(1)
    this.finishingCardSprite.setDisplaySize(
      this.currentMetrics.cardWidth,
      this.currentMetrics.cardHeight,
    );

    // Capture the real scale AFTER displaySize is set
    const baseScaleX = this.finishingCardSprite.scaleX;
    const baseScaleY = this.finishingCardSprite.scaleY;

    this.finishingCardFlashTimer = this.time.delayedCall(delayMs, () => {
      if (!this.finishingCardSprite || !this.isMyTurn) return;

      const { x, y } = this.finishingCardSprite;

      this.finishingCardFlashTween = this.tweens.add({
        targets: this.finishingCardSprite, // ✅ tween card separately from glow
        scaleX: baseScaleX * 1.2, // ✅ relative to real display scale
        scaleY: baseScaleY * 1.2,
        duration: 200,
        yoyo: true,
        ease: "Quad.Out",
        onComplete: () => {
          this.finishingCardFlashTween = null;
          // ✅ Restore display size — NOT setScale(1)
          if (this.finishingCardSprite) {
            this.finishingCardSprite.setDisplaySize(
              this.currentMetrics.cardWidth,
              this.currentMetrics.cardHeight,
            );
          }
        },
      });
    });
  }

  private notifyTurnStart(): void {
    // Sound
    if (this.sound && this.cache.audio.exists(ASSET_KEYS.TURN_NOTIFICATION)) {
      const manager = this.sound as unknown as {
        context?: AudioContext;
        unlock: () => void;
      };
      const ctx = manager.context;
      const suspended = !ctx || ctx.state === "suspended";

      if (suspended) {
        manager.unlock();
        this.sound.once(Phaser.Sound.Events.UNLOCKED, () => {
          if (this.cache.audio.exists(ASSET_KEYS.TURN_NOTIFICATION)) {
            this.sound.play(ASSET_KEYS.TURN_NOTIFICATION, {
              volume: GAME_CONSTANTS.TURN_SOUND_VOLUME,
            });
          }
        });
      } else {
        this.sound.play(ASSET_KEYS.TURN_NOTIFICATION, {
          volume: GAME_CONSTANTS.TURN_SOUND_VOLUME,
        });
      }
    }
    // Vibration (mobile only — feature-detect)
    if (
      typeof navigator !== "undefined" &&
      typeof navigator.vibrate === "function"
    ) {
      try {
        navigator.vibrate(GAME_CONSTANTS.TURN_VIBRATE_PATTERN);
      } catch {
        /* vibration not allowed — ignore */
      }
    }
  }

  private stopFinishingCardFlash(): void {
    if (this.finishingCardFlashTimer) {
      this.finishingCardFlashTimer.destroy();
      this.finishingCardFlashTimer = null;
    }

    if (this.finishingCardFlashTween) {
      this.finishingCardFlashTween.stop();
      this.finishingCardFlashTween = null;
    }

    // ✅ Restore display size — NOT setScale(1)
    if (this.finishingCardSprite) {
      this.finishingCardSprite.setDisplaySize(
        this.currentMetrics.cardWidth,
        this.currentMetrics.cardHeight,
      );
    }
  }

  /**
   * Non-blocking connection banner pinned to the top of the screen.
   *
   * The previous implementation dropped a full-screen black curtain that
   * swallowed every click, so a brief network blip froze the board. The banner
   * leaves the table interactive and, when `onRetry` is provided, offers a
   * Retry button instead of ejecting the player to the menu.
   */
  public showConnectionOverlay(message: string, onRetry?: () => void): void {
    this.hideConnectionOverlay();

    const { width } = this.scale;
    const bannerWidth = Math.max(280, Math.min(width - 24, 720));
    const bannerHeight = onRetry ? 100 : 52;
    const centerX = width / 2;
    const top = 12;
    const centerY = top + bannerHeight / 2;

    const bg = this.add
      .rectangle(centerX, centerY, bannerWidth, bannerHeight, 0x14161c, 0.94)
      .setStrokeStyle(2, COLORS.WARNING, 1);

    const text = this.add
      .text(centerX, onRetry ? centerY - 18 : centerY, message, {
        fontSize: "20px",
        fontFamily: FONT_FAMILIES.data,
        color: "#ffffff",
        align: "center",
        wordWrap: { width: bannerWidth - 32 },
      })
      .setOrigin(0.5);

    const children: Phaser.GameObjects.GameObject[] = [bg, text];

    if (onRetry) {
      const retryBtn = UIHelpers.createButton(
        this,
        centerX,
        centerY + 24,
        "Pokušaj ponovo",
        COLORS.PRIMARY,
        160,
        38,
        { fillColor: COLORS.PRIMARY, noScale: true },
      );
      retryBtn.on("pointerup", () => onRetry());
      children.push(retryBtn);
    }

    this.connectionOverlay = this.add.container(0, 0, children).setDepth(2000);
  }

  public hideConnectionOverlay(): void {
    if (this.connectionOverlay) {
      this.connectionOverlay.destroy();
      this.connectionOverlay = null;
    }
  }

  showMessage(text: string, duration: number = 5000): void {
    // One message at a time: a new message replaces the previous one instead
    // of stacking two floating labels on top of each other.
    if (this.floatingMessage) {
      this.tweens.killTweensOf(this.floatingMessage);
      this.floatingMessage.destroy();
      this.floatingMessage = null;
    }

    const message = UIHelpers.showFloatingMessage(
      this,
      text,
      this.scale.width / 2,
      this.scale.height / 2 + 100,
      {
        accent: COLORS.SUCCESS,
        fontSize: "34px",
        maxWidth: 900,
        duration,
      },
    );

    this.floatingMessage = message;
    message.once(Phaser.GameObjects.Events.DESTROY, () => {
      if (this.floatingMessage === message) this.floatingMessage = null;
    });
  }

  showUndoOption(
    cardGO: CardGameObject,
    onUndo: () => void,
    onCancel: () => void,
  ): void {
    cardGO.setPosition(cardGO.getData("origX"), cardGO.getData("origY"));
    this.undoDialog?.destroy();

    UIHelpers.createModal(
      this,
      "⚠️ Obavezna upotreba karte",
      "Kartu uzetu sa stola moraš i da iskoristiš!\n\nPoništi potez i vuci kartu iz špila?",
      [
        { text: "DA! (Poništi)", callback: onUndo, color: COLORS.SUCCESS },
        { text: "NE!", callback: onCancel, color: COLORS.ERROR },
      ],
    );
  }

  showFinishingCardUndoOption(
    cardGO: CardGameObject,
    onUndo: () => void,
    onCancel: () => void,
  ): void {
    // Return card to original position
    cardGO.setPosition(cardGO.getData("origX"), cardGO.getData("origY"));
    // Destroy existing dialog if any
    this.undoDialog?.destroy();

    UIHelpers.createModal(
      this,
      "⚠️ Završetak partije",
      "S obzirom da si uzeo specijalnu kartu, moraš i završiti igru sada!\n\nPoništi potez i vuci kartu iz špila?",
      [
        { text: "DA! (Poništi)", callback: onUndo, color: COLORS.SUCCESS },
        { text: "NE!", callback: onCancel, color: COLORS.ERROR },
      ],
    );
  }

  // ==========================================================================
  // HELPERS
  // ==========================================================================

  private getPlayersDisplayInfo(): PlayerDisplayInfo[] {
    if (this.isMultiplayer && this.multiplayerHandler) {
      const state = this.multiplayerHandler.getServerState();
      if (!state) return [];
      return state.players.map((p, idx) => ({
        id: p.id,
        name: p.name,
        handSize: p.handSize,
        hasOpened: p.hasOpened,
        isCurrentPlayer: p.id === state.currentPlayerId,
        isMe: p.id === this.myPlayerId,
        isBot: p.id?.startsWith("bot_") || false,
        score: this.totalScores.get(p.id) || 0, // Get cumulative score
        predictionStreak: p.predictionStreak || 0,
        avatarUrl: p.avatarUrl,
      }));
    } else if (this.singlePlayerHandler) {
      const logic = this.singlePlayerHandler.getLogic();
      if (!logic) return [];
      const state = logic.getState();

      // Always use the configured number of players, not just what's in state
      const totalPlayers = this.numPlayers;

      const players: PlayerDisplayInfo[] = [];
      for (let i = 0; i < totalPlayers; i++) {
        // Get cumulative score from totalScores, default to 0
        const cumulativeScore = this.totalScores.get(i) || 0;

        players.push({
          id: i,
          name: i === 0 ? "Ti" : `Bot ${i}`, // Bot numbering starts from 1 for AI
          handSize:
            state.handSizes && state.handSizes[i] ? state.handSizes[i] : 0,
          hasOpened:
            state.playersHaveOpened && state.playersHaveOpened[i]
              ? state.playersHaveOpened[i]
              : false,
          isCurrentPlayer: i === state.currentPlayer,
          isMe: i === 0,
          isBot: i != 0,
          score: cumulativeScore, // Use cumulative score, not hand penalty
          predictionStreak: this.singlePlayerHandler.getPredictionStreak(i),
          // Single-player has no server game state, so use the signed-in
          // player's cached avatar for "Ti".
          avatarUrl: i === 0 ? getCachedAvatarUrl() : undefined,
        });
      }
      return players;
    }

    // Fallback: return basic player list using numPlayers even without handler
    const fallbackPlayers: PlayerDisplayInfo[] = [];
    for (let i = 0; i < this.numPlayers; i++) {
      fallbackPlayers.push({
        id: i,
        name: i === 0 ? "Ti" : `Bot ${i}`,
        handSize: 0,
        hasOpened: false,
        isCurrentPlayer: i === 0,
        isMe: i === 0,
        score: this.totalScores.get(i) || 0, // Use cumulative score if available
      });
    }
    return fallbackPlayers;
  }

  private handleBackToMenu(): void {
    // Both the in-game back button and browser/OS Back can land here. Tearing
    // down the match is destructive (a multiplayer seat is released), so the
    // dialog must not stack when either one is pressed twice.
    if (this.leavePromptOpen) return;
    this.leavePromptOpen = true;
    UIHelpers.createModal(this, "Napusti igru?", "Jesi siguran?", [
      {
        text: "Ostani",
        callback: () => {
          this.leavePromptOpen = false;
        },
        color: COLORS.SECONDARY,
      },
      {
        text: "Napusti",
        callback: () => {
          this.leavePromptOpen = false;
          this.exitToMenu();
        },
        color: COLORS.ERROR,
      },
    ]);
  }

  /**
   * Show the leave confirmation from outside the scene.
   *
   * The history layer calls this when Back is pressed during a match. Going
   * straight to the menu would skip `exitToMenu`'s room cleanup, and doing
   * nothing would trap the player; the existing confirmation is the right exit.
   */
  public promptLeaveMatch(): void {
    this.handleBackToMenu();
  }

  /**
   * Leave the match for the menu.
   *
   * Navigation happens first and synchronously: the menu must appear even if
   * the socket is already gone or the room cleanup fails. Leaving the room is
   * best-effort in the background (the game scene's shutdown detaches the
   * handlers, so failures there must not strand the player on a dead board).
   */
  private exitToMenu(): void {
    const handler = this.multiplayerHandler;
    const networkManager = this.networkManager;

    requestMenu();

    if (handler) {
      void handler
        .leaveRoom()
        .catch((err) => console.error("Failed to leave room", err))
        .finally(() => {
          try {
            networkManager?.disconnect();
          } catch (err) {
            console.error("Failed to disconnect while leaving the match", err);
          }
        });
    }
  }

  // Add these methods to the GameScene class

  addRoundScore(playerId: number | string, score: number): void {
    const current = this.totalScores.get(playerId) || 0;
    this.totalScores.set(playerId, current + score);
    this.updateScoreDisplay();
    this.playerIconManager.updateAll();
  }

  setCurrentRound(round: number): void {
    this.currentRound = round;

    // Update the round display
    if (this.roundTitleText) {
      this.roundTitleText.setText(
        `Runda ${this.currentRound}/${this.numRounds}`,
      );
    }
    this.layoutTopLeftHud();
  }

  setNumRounds(rounds: number): void {
    this.numRounds = rounds;
    if (this.roundTitleText) {
      this.roundTitleText.setText(
        `Runda ${this.currentRound}/${this.numRounds}`,
      );
    }
    this.layoutTopLeftHud();
  }

  public showFinalResults(results: FinalResults): void {
    const { totalScores } = results;

    // Normalize scores to a uniform array: { id, name, score }[]
    let scores: { id: number | string; name: string; score: number }[];

    if (Array.isArray(totalScores)) {
      // Multiplayer: array of { playerId, playerName, finalScore, deadwood }
      scores = totalScores.map((s) => ({
        id: s.playerId,
        name: s.playerName,
        score: s.finalScore,
      }));
    } else if (totalScores instanceof Map) {
      // Single-player: Map<playerIndex, cumulativeScore>
      scores = Array.from(totalScores.entries()).map(([id, score]) => ({
        id,
        name: id === 0 ? "Ti" : `Bot ${id}`,
        score,
      }));
    } else {
      scores = [];
    }

    // Sort ascending — lower score wins in Remi (winner gets -40 per round)
    const sortedScores = scores.sort((a, b) => a.score - b.score);

    let message = "";

    sortedScores.forEach((player, index) => {
      const rank = index + 1;
      const medal =
        rank === 1 ? "🥇" : rank === 2 ? "🥈" : rank === 3 ? "🥉" : `${rank}.`;
      message += `${medal} ${player.name}: ${player.score} poena\n`;
    });

    UIHelpers.createModal(this, "Igra završena!", message, [
      {
        text: "Izađi",
        callback: () => this.exitToMenu(),
        color: COLORS.PRIMARY,
      },
      {
        text: "Igraj opet",
        callback: async () => {
          this.totalScores.clear();
          this.currentRound = 1;

          if (this.isMultiplayer) {
            const networkManager = this.networkManager;
            networkManager!.clearGameState();
            // The lobby is DOM now; the bridge reopens it with this socket.
            this.scene.stop(SCENE_KEYS.GAME);
            returnToLobby(networkManager!, networkManager!.getRoomId());
          } else {
            this.singlePlayerHandler?.destroy();
            // Clean up old visual state before starting new game
            this.handManager.clearHand();
            this.meldManager.clearAllMelds();
            this.meldManager.hideOpponentMelds();
            this.destroyDrawPile();
            this.destroyDiscardPile();
            this.destroyFinishingCard();
            for (let i = 0; i < this.numPlayers; i++) {
              this.totalScores.set(i, 0);
            }
            this.setupSinglePlayerMode();
          }
        },
        color: COLORS.SUCCESS,
      },
    ]);
  }
  public triggerVictoryCelebration(): void {
    // Purely visual. Caller is responsible for the winner-only gate.
    const scene = this;
    const cam = scene.cameras.main;
    const W = cam.width;
    const H = cam.height;

    // -- 2) Zero-asset confetti texture (generated once, reused) --
    if (!scene.textures.exists("confetti")) {
      const gfx = scene.make.graphics({ x: 0, y: 0 }, false);
      gfx.fillStyle(0xffffff, 1);
      gfx.fillRect(0, 0, 8, 16);
      gfx.generateTexture("confetti", 8, 16);
      gfx.destroy();
    }

    // Vibrant cycle: gold, hot-pink, cyan, purple, orange.
    const colors = [0xffd700, 0xff1493, 0x00ffff, 0x9b59b6, 0xff8c00];

    const emitter = scene.add.particles(0, -20, "confetti", {
      x: { min: 0, max: W }, // spans full canvas width
      y: -20, // rain from just above the top edge
      lifespan: 3000,
      frequency: 40,
      speedY: { min: 120, max: 360 },
      speedX: { min: -60, max: 60 },
      gravityY: 80,
      rotate: { start: -720, end: 720, ease: "Linear" },
      scale: { start: 1, end: 0.5 }, // shrink slightly over time
      alpha: { start: 1, end: 0.85 },
      tint: colors.length, // cycle through the array
      emitting: true,
    });
    emitter.setDepth(Number.MAX_SAFE_INTEGER);

    scene.time.delayedCall(7000, () => {
      emitter.stop(); // no new particles
      scene.tweens.killTweensOf(victory); // freeze the looping pulse
      scene.tweens.add({
        targets: victory,
        alpha: { from: 1, to: 0 },
        scale: { from: victory.scale, to: 0.6 }, // subtle shrink on the way out
        duration: 400,
        ease: "Sine.InOut",
        onComplete: () => {
          victory.destroy();
          emitter.destroy(); // optional: free the GPU resources
        },
      });
    });

    // -- 3) Juicy "VICTORY!" text (centered, premium style) --
    const victory = scene.add
      .text(W / 2, H / 2, "Pobjeda!", {
        fontFamily: FONT_FAMILIES.heading, // reuse repo's font token
        fontSize: "100px",
        color: "#ffd700",
        fontStyle: "bold",
        stroke: "#000000",
        strokeThickness: 16,
        shadow: {
          offsetX: 0,
          offsetY: 8,
          color: "#000000",
          blur: 12,
          fill: true,
        },
      })
      .setOrigin(0.5, 0.5)
      .setScale(0)
      .setDepth(Number.MAX_SAFE_INTEGER);

    // -- 4a) Pop-in tween: Back.easeOut with overshoot, slight rotation --
    scene.tweens.add({
      targets: victory,
      scale: { from: 0, to: 1 },
      angle: { from: -15, to: 0 },
      duration: 700,
      ease: "Back.out",
      easeParams: [1.8], // overshoot amount → heavy bounce
      onComplete: () => {
        // -- 4b) Looping gentle pulse (yoyo) --
        scene.tweens.add({
          targets: victory,
          scale: { from: 1, to: 1.1 },
          duration: 800,
          yoyo: true,
          repeat: -1,
          ease: "Sine.InOut",
        });
      },
    });
  }

  showRoundEndBanner(winnerName: string): void {
    // Defensive: clear any banner that's still animating
    if (this.roundEndBanner) {
      this.roundEndBanner.destroy();
      this.roundEndBanner = undefined;
    }

    const cam = this.cameras.main;
    const W = cam.width;
    const H = cam.height;

    const banner = this.add
      .text(W / 2, H / 2, `Bravo, ${winnerName}! Ova runda je tvoja!`, {
        fontFamily: FONT_FAMILIES.heading,
        fontSize: "70px",
        color: "#ffd700",
        fontStyle: "bold",
        align: "center",
        wordWrap: {
          width: Math.round(this.currentMetrics.safeZone.width * 0.9),
        },
        stroke: "#000000",
        strokeThickness: 16,
        shadow: {
          offsetX: 0,
          offsetY: 8,
          color: "#000000",
          blur: 12,
          fill: true,
        },
      })
      .setOrigin(0.5, 0.5)
      .setScale(0)
      .setDepth(Number.MAX_SAFE_INTEGER);

    this.roundEndBanner = banner;

    // Pop-in scale tween (matches triggerVictoryCelebration style)
    this.tweens.add({
      targets: banner,
      scale: { from: 0, to: 1 },
      duration: 300,
      ease: "Back.out",
      easeParams: [1.5],
    });

    // Hold ~2.5s, then fade out so the banner is gone before
    // the next round's "Round N started!" toast appears.
    this.time.delayedCall(2500, () => {
      this.tweens.add({
        targets: banner,
        alpha: { from: 1, to: 0 },
        scale: { from: banner.scale, to: 0.6 },
        duration: 500,
        ease: "Power2",
        onComplete: () => {
          banner.destroy();
          if (this.roundEndBanner === banner) {
            this.roundEndBanner = undefined;
          }
        },
      });
    });
  }

  hideRoundEndBanner(): void {
    if (this.roundEndBanner) {
      this.roundEndBanner.destroy();
      this.roundEndBanner = undefined;
    }
  }

  showChatMessage(
    playerName: string,
    message: string,
    isMe: boolean = false,
  ): void {
    this.chatMessageDisplay?.addMessage(playerName, message, isMe);
  }
}
