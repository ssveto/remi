// client/scenes/lobby-scene.ts
import * as Phaser from "phaser";
import { SCENE_KEYS } from "./common";
import { NetworkManager } from "../lib/network-manager";
import { SocketEvent, ChatMessage } from "../../shared/types/socket-events";
import { LayoutManager, LayoutMetrics } from "../lib/layout-manager";
import { GAME_CONFIG } from "@shared/index";
import { ChatWheel } from "../lib/chat-wheel";
import { ChatMessageDisplay } from "../lib/chat-message-display";
import { FONT_FAMILIES } from "../lib/fonts";
import { fetchCurrentUser } from "../lib/auth";

// ============================================================================
// CONFIGURATION - Edit these to customize appearance and layout
// ============================================================================

const CONFIG = {
  // Layout spacing (in pixels)
  buttons: {
    large: { width: 400, height: 70, borderWidth: 3 },
    small: { width: 300, height: 50, borderWidth: 2 },
  },

  // Typography
  fonts: {
    title: { size: "48px", family: FONT_FAMILIES.heading, style: "bold" },
    heading: { size: "32px", family: FONT_FAMILIES.heading, style: "normal" },
    label: { size: "24px", family: FONT_FAMILIES.data, style: "normal" },
    body: { size: "20px", family: FONT_FAMILIES.data, style: "normal" },
    button: { size: "28px", family: FONT_FAMILIES.heading, style: "normal" },
    smallButton: { size: "20px", family: FONT_FAMILIES.data, style: "normal" },
    roomCode: { size: "48px", family: FONT_FAMILIES.heading, style: "bold" },
    playerName: {
      size: "28px",
      family: FONT_FAMILIES.heading,
      style: "normal",
    },
  },

  // Colors
  colors: {
    text: {
      primary: "#ffffff",
      secondary: "#cccccc",
      accent: "#FFD700", // Gold for room codes
      success: "#4CAF50",
      error: "#f44336",
    },
    buttons: {
      create: "#4CAF50", // Green
      join: "#2196F3", // Blue
      browse: "#9C27B0", // Purple
      back: "#757575", // Gray
      start: "#4CAF50", // Green
    },
    background: 0x000000,
    backgroundAlpha: 0.8,
  },

  // Animation timings (ms)
  animation: {
    hoverScale: 100,
    messageFade: 2000,
    sceneTransition: 1000,
  },
};

const WAITING_ROOM_CHAT_OPTIONS = [
  "Hej",
  "Cekaj",
  "Spremni?",
  "Krecemo",
  "Ubrzo",
  "Da",
  "Ne",
];

// ============================================================================
// UI STATE ENUM - Different screens in the lobby
// ============================================================================

enum LobbyState {
  MAIN_MENU = "main_menu",
  CREATE_ROOM = "create_room",
  JOIN_ROOM = "join_room",
  WAITING_ROOM = "waiting_room",
  PUBLIC_ROOMS = "public_rooms",
}

// ============================================================================
// LOBBY SCENE CLASS
// ============================================================================

export class LobbyScene extends Phaser.Scene {
  private networkManager!: NetworkManager;
  private layoutManager!: LayoutManager;
  private metrics!: LayoutMetrics;
  private resizeHandler?: (gameSize: Phaser.Structs.Size) => void;

  private currentRoomId: string | null = null;
  private currentState: LobbyState = LobbyState.MAIN_MENU;
  private sessionRestoreTimeoutId: ReturnType<
    typeof this.time.delayedCall
  > | null = null;

  // Design Resolution constants - Ensure these match your Game Scene

  // UI Groups - organized containers for easy cleanup
  private uiGroups: Map<string, Phaser.GameObjects.Group> = new Map();

  // Persistent elements (not cleared on state change)
  private backButton: Phaser.GameObjects.Container | null = null;
  private titleText: Phaser.GameObjects.Text | null = null;
  private addBotButton: Phaser.GameObjects.Container | null = null;
  private playerListRemoveButtons: Phaser.GameObjects.Container[] = [];
  // State-specific references
  private playerListTexts: Phaser.GameObjects.Text[] = [];
  private lastPlayers: any[] | null = null;
  private selectedRounds: number = GAME_CONFIG.MIN_PLAYERS;
  private roundsLabel!: Phaser.GameObjects.Text;
  private roundsText!: Phaser.GameObjects.Text;
  private roundsLeftArrow!: Phaser.GameObjects.Container;
  private roundsRightArrow!: Phaser.GameObjects.Container;
  private startButton: Phaser.GameObjects.Container | null = null;
  private roomCodeText: Phaser.GameObjects.Text | null = null;
  private isInputFocused: boolean = false;
  private publicRoomsInitialized: boolean = false;
  private isTransitioningToGame: boolean = false;
  private chatWheel: ChatWheel | null = null;
  private chatMessageDisplay: ChatMessageDisplay | null = null;

  constructor() {
    super({ key: SCENE_KEYS.LOBBY });
  }

  init(data: { networkManager: NetworkManager }): void {
    this.networkManager = data.networkManager;
  }

  create(): void {
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, this.shutdown, this);
    // Triggers if the scene is completely removed from the game instance
    this.events.once(Phaser.Scenes.Events.DESTROY, this.destroy, this);
    this.layoutManager = new LayoutManager(this.scale.width, this.scale.height);
    const metrics = this.layoutManager.getMetrics();
    if (!metrics) {
      console.error("LayoutManager failed to generate metrics!");
      return;
    }
    this.metrics = metrics;
    this.createUIGroups();
    this.createPersistentUI();
    this.setupNetworkListeners();
    console.log(
      "Network listeners set up, ROOM_CREATED should be handled now.",
    );
    this.checkForExistingSession();
    this.setupResizeHandler();
  }

  // ==========================================================================
  // SCALING LOGIC
  // ==========================================================================

  /**
   * Calculates the scale factor based on current window size vs design resolution.
   * Uses the logic provided for the game scene.
   */
  private setupResizeHandler(): void {
    this.resizeHandler = (gameSize: Phaser.Structs.Size) => {
      if (!this.scene.isActive()) return;
      if (this.isInputFocused) return; // keyboard is open — never rebuild
      this.metrics = this.layoutManager.resize(gameSize.width, gameSize.height);
      this.rebuildCurrentState();
    };

    this.scale.on("resize", this.resizeHandler);
  }

  private rebuildCurrentState(): void {
    const currentState = this.currentState;

    if (this.backButton) this.backButton.destroy();
    if (this.titleText) this.titleText.destroy();

    this.clearDynamicUI();
    this.createPersistentUI();
    this.transitionTo(currentState);
  }

  /**
   * Helper to scale a font size string (e.g. '48px' -> '24px')
   */

  // ==========================================================================
  // UI GROUP MANAGEMENT - Makes adding/removing elements easy
  // ==========================================================================

  private createUIGroups(): void {
    // Create groups for each state's UI elements
    Object.values(LobbyState).forEach((state) => {
      this.uiGroups.set(state, this.add.group());
    });
    // Special group for messages/toasts
    this.uiGroups.set("messages", this.add.group());
  }

  private addToGroup(
    groupName: string,
    element: Phaser.GameObjects.GameObject,
  ): void {
    const group = this.uiGroups.get(groupName);
    if (group && group.active) {
      group.add(element);
    }
  }

  private clearGroup(groupName: string): void {
    const group = this.uiGroups.get(groupName);
    if (group) {
      group.clear(true, true); // removeFromScene = true, destroyChild = true
    }
  }

  private clearDynamicUI(): void {
    this.isInputFocused = false;
    this.destroyAllDomElements();
    Object.values(LobbyState).forEach((state) => {
      this.clearGroup(state);
    });
    this.playerListTexts = [];
    this.startButton = null;
    this.roomCodeText = null;
    this.chatWheel?.destroy();
    this.chatWheel = null;
    this.chatMessageDisplay?.destroy();
    this.chatMessageDisplay = null;
  }

  // ==========================================================================
  // STATE MANAGEMENT
  // ==========================================================================

  private transitionTo(newState: LobbyState): void {
    if (
      this.currentState === LobbyState.PUBLIC_ROOMS &&
      newState !== LobbyState.PUBLIC_ROOMS
    ) {
      this.publicRoomsInitialized = false; // reset so next visit fetches fresh
    }
    this.clearDynamicUI();
    this.currentState = newState;

    if (this.titleText) {
      if (newState === LobbyState.PUBLIC_ROOMS) {
        this.titleText.setVisible(false);
      } else {
        this.titleText.setVisible(true);
      }
    }

    switch (newState) {
      case LobbyState.MAIN_MENU:
        this.buildMainMenu();
        break;
      case LobbyState.CREATE_ROOM:
        this.buildCreateRoom();
        break;
      case LobbyState.JOIN_ROOM:
        this.buildJoinRoom();
        break;
      case LobbyState.WAITING_ROOM:
        this.buildWaitingRoom();
        break;
      case LobbyState.PUBLIC_ROOMS:
        this.buildPublicRooms();
        break;
    }
  }

  // ==========================================================================
  // PERSISTENT UI (Always visible)
  // ==========================================================================

  private createPersistentUI(): void {
    if (!this.metrics || !this.metrics.safeZone) {
      console.error("Metrics or safeZone is undefined!");
      return;
    }
    const { safeZone } = this.metrics;
    const smallBtn = this.getScaledButtonSize("small");

    // Back button (top-left)
    this.backButton = this.createButton(
      safeZone.left + smallBtn.width,
      safeZone.top + smallBtn.height * 2,
      "← Nazad",
      CONFIG.colors.buttons.back,
      "small",
    );
    this.backButton.on("pointerup", () => this.handleBack());

    // Title
    const titleFont = this.getScaledFont(CONFIG.fonts.title, this.metrics);
    const titleY = safeZone.top + safeZone.height * 0.15;
    this.titleText = this.add
      .text(safeZone.centerX, titleY, "Lobi", {
        fontSize: titleFont.fontSize,
        fontFamily: titleFont.fontFamily,
        color: CONFIG.colors.text.primary,
        fontStyle: titleFont.fontStyle,
      })
      .setOrigin(0.5);
  }

  private async handleBack(): Promise<void> {
    if (this.currentState === LobbyState.WAITING_ROOM && this.currentRoomId) {
      await this.networkManager.leaveRoom();
      this.currentRoomId = null;
    }

    if (this.currentState === LobbyState.MAIN_MENU) {
      this.networkManager.disconnect();
      this.scene.start(SCENE_KEYS.MENU);
      this.scene.stop(this);
    } else {
      this.transitionTo(LobbyState.MAIN_MENU);
    }
  }
  private async startGameScene(data: any): Promise<void> {
    if (this.isTransitioningToGame) return; // already transitioning, ignore
    if (this.scene.isActive(SCENE_KEYS.GAME)) {
      // Game scene already running — just refresh state via the existing handler
      this.networkManager.getGameState?.();
      return;
    }

    this.isTransitioningToGame = true;

    const existing = this.scene.get(SCENE_KEYS.GAME);
    if (existing) {
      this.scene.stop(SCENE_KEYS.GAME);
      this.scene.remove(SCENE_KEYS.GAME);
    }
    const { GameScene } = await import("./game-scene");

    this.scene.add(SCENE_KEYS.GAME, GameScene);

    this.scene.stop(SCENE_KEYS.LOBBY);
    this.scene.start(SCENE_KEYS.GAME, data);
  }

  // ==========================================================================
  // SCALING HELPERS
  // ==========================================================================

  /**
   * Helper to scale a font size string based on layout metrics
   */
  private getScaledFont(
    fontConfig: {
      size: string;
      family: string;
      style?: string;
    },
    metrics: LayoutMetrics,
  ): {
    fontSize: string;
    fontFamily: string;
    fontStyle?: string;
  } {
    const sizeVal = parseInt(fontConfig.size);
    // Scale based on UI scale and card dimensions
    const scaleFactor = metrics.uiScale;
    const scaledSize = Math.round(sizeVal * scaleFactor);

    return {
      fontSize: `${scaledSize}px`,
      fontFamily: fontConfig.family,
      fontStyle: fontConfig.style,
    };
  }

  /**
   * Get button dimensions scaled for current layout
   */
  private getScaledButtonSize(size: "large" | "small"): {
    width: number;
    height: number;
    borderWidth: number;
  } {
    const baseWidth = 400;
    const baseHeight = 70;
    const baseBorder = 3;
    const smallWidth = 300;
    const smallHeight = 50;
    const smallBorder = 2;

    const scale = this.metrics.uiScale;

    if (size === "small") {
      return {
        width: Math.round(smallWidth * scale),
        height: Math.round(smallHeight * scale),
        borderWidth: Math.round(smallBorder * scale),
      };
    }

    return {
      width: Math.round(baseWidth * scale),
      height: Math.round(baseHeight * scale),
      borderWidth: Math.round(baseBorder * scale),
    };
  }
  // ==========================================================================
  // MAIN MENU STATE
  // ==========================================================================

  private buildMainMenu(): void {
    if (!this.metrics || !this.metrics.safeZone) {
      console.error("Metrics or safeZone is undefined!");
      return;
    }
    const { safeZone } = this.metrics;
    const group = LobbyState.MAIN_MENU;

    const layout = new VerticalLayout(
      safeZone.centerX,
      safeZone.top + safeZone.height * 0.3,
      this.metrics.gap * 2,
      this.metrics.uiScale,
    );

    // Create Room Button
    const createBtn = this.createButton(
      layout.x,
      layout.nextY(),
      "🎮 Kreiraj sobu",
      CONFIG.colors.buttons.create,
      "large",
    );
    createBtn.on("pointerup", () => this.transitionTo(LobbyState.CREATE_ROOM));
    this.addToGroup(group, createBtn);

    // Join Room Button
    const joinBtn = this.createButton(
      layout.x,
      layout.nextY(),
      "🚪 Pridruži se sobi",
      CONFIG.colors.buttons.join,
      "large",
    );
    joinBtn.on("pointerup", () => this.transitionTo(LobbyState.JOIN_ROOM));
    this.addToGroup(group, joinBtn);

    // Browse Public Rooms Button
    const browseBtn = this.createButton(
      layout.x,
      layout.nextY(),
      "📋 Pretraži sobe",
      CONFIG.colors.buttons.browse,
      "large",
    );
    browseBtn.on("pointerup", () => this.transitionTo(LobbyState.PUBLIC_ROOMS));
    this.addToGroup(group, browseBtn);
  }

  // ==========================================================================
  // CREATE ROOM STATE
  // ==========================================================================

  private buildCreateRoom(): void {
    const { safeZone } = this.metrics;
    const group = LobbyState.CREATE_ROOM;

    const layout = new VerticalLayout(
      safeZone.centerX,
      safeZone.top + safeZone.height * 0.25,
      this.metrics.gap * 2,
      this.metrics.uiScale,
    );

    const label = this.createLabel(layout.x, layout.nextY(), "Unesi ime:");
    this.addToGroup(group, label);

    const inputY = layout.currentY + 50 * this.metrics.uiScale; // Scale spacing too
    const inputContainer = this.createTextInput(
      layout.x,
      inputY,
      "playerNameInput",
      "Ime",
      GAME_CONFIG.PLAYER_NAME_MAX_LENGTH,
      CONFIG.colors.buttons.create,
    );
    fetchCurrentUser().then(user => {
      if (user?.displayName) {
        const el = document.getElementById("playerNameInput") as HTMLInputElement;
        if (el) { el.value = user.displayName; el.readOnly = true; }
      }
    });
    this.addToGroup(group, inputContainer);

    layout.advance(20 * this.metrics.uiScale);

    const privacyLabel = this.createLabel(
      layout.x,
      layout.nextY(),
      "Vidljivost sobe:",
    );
    this.addToGroup(group, privacyLabel);

    const checkboxY = layout.currentY + 40 * this.metrics.uiScale;
    const privacyToggle = this.add.dom(layout.x, checkboxY).createFromHTML(`
  <div style="display: flex; align-items: center; color: white; font-family: Arial; font-size: ${
    15 * this.metrics.uiScale
  }px;">
    <input type="checkbox" id="isPublicCheckbox" style="width: ${
      15 * this.metrics.uiScale
    }px; height: ${15 * this.metrics.uiScale}px; margin-right: 10px;">
    <label for="isPublicCheckbox">Učini sobu privatnom</label>
  </div>
`);
    this.addToGroup(group, privacyToggle);
    layout.advance(20 * this.metrics.uiScale);

    const confirmBtn = this.createButton(
      layout.x,
      layout.nextY(),
      "Kreiraj sobu",
      CONFIG.colors.buttons.create,
      "large",
    );
    confirmBtn.on("pointerup", () => this.handleCreateRoom());
    this.addToGroup(group, confirmBtn);
  }

  private handleCreateRoom(): void {
    const input = document.getElementById(
      "playerNameInput",
    ) as HTMLInputElement;
    const publicCheckbox = document.getElementById(
      "isPublicCheckbox",
    ) as HTMLInputElement;
    const playerName = input?.value.trim() || "Player";
    const isPublic = publicCheckbox?.checked || false;

    const NAME_SANITY_REGEX =
      /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Extended_Pictographic}]/u;
    if (playerName.length < GAME_CONFIG.PLAYER_NAME_MIN_LENGTH) {
      this.showMessage("Name must be at least 2 characters!");
      return;
    }

    if (NAME_SANITY_REGEX.test(playerName)) {
      this.showMessage("Names can't include emoji or special symbols");
      return;
    }

    this.networkManager.createRoom(
      playerName,
      GAME_CONFIG.MAX_PLAYERS,
      isPublic,
    );
    this.showLoadingMessage("Creating room...");
  }

  // ==========================================================================
  // JOIN ROOM STATE
  // ==========================================================================

  private buildJoinRoom(): void {
    const { safeZone } = this.metrics;
    const group = LobbyState.JOIN_ROOM;

    const layout = new VerticalLayout(
      safeZone.centerX,
      safeZone.top + safeZone.height * 0.25,
      this.metrics.gap * 1.5,
      this.metrics.uiScale,
    );

    const roomLabel = this.createLabel(
      layout.x - safeZone.width * 0.1,
      layout.nextY(),
      "Unesi kod sobe:",
    );
    this.addToGroup(group, roomLabel);

    const roomInputY = layout.currentY + 50 * this.metrics.uiScale;
    const roomInput = this.createTextInput(
      layout.x - safeZone.width * 0.1,
      roomInputY,
      "roomCodeInput",
      "ABC123",
      6,
      CONFIG.colors.buttons.join,
      { uppercase: true, letterSpacing: true, large: true },
    );
    this.addToGroup(group, roomInput);
    //layout.advance(100 * this.metrics.uiScale);

    //const nameLabel = this.createLabel(layout.x + safeZone.width * 0.1, layout.nextY(), "Your Name:");
    const nameLabel = this.createLabel(
      layout.x + safeZone.width * 0.1,
      layout.currentY,
      "Ime:",
    );


    this.addToGroup(group, nameLabel);

    //const nameInputY = layout.currentY + 40 * this.metrics.uiScale;
    const nameInput = this.createTextInput(
      layout.x + safeZone.width * 0.1,
      roomInputY,
      "playerNameJoinInput",
      "Ime",
      GAME_CONFIG.PLAYER_NAME_MAX_LENGTH,
      CONFIG.colors.buttons.join,
    );
    fetchCurrentUser().then(user => {
      if (user?.displayName) {
        const el = document.getElementById("playerNameJoinInput") as HTMLInputElement;
        if (el) { el.value = user.displayName; el.readOnly = true; }
      }
    });
    this.addToGroup(group, nameInput);
    layout.advance(100 * this.metrics.uiScale);

    const joinBtn = this.createButton(
      layout.x,
      layout.nextY(),
      "Pridruži se sobi",
      CONFIG.colors.buttons.join,
      "large",
    );
    joinBtn.on("pointerup", () => this.handleJoinRoom());
    this.addToGroup(group, joinBtn);
  }

  private handleJoinRoom(): void {
    const roomInput = document.getElementById(
      "roomCodeInput",
    ) as HTMLInputElement;
    const nameInput = document.getElementById(
      "playerNameJoinInput",
    ) as HTMLInputElement;

    const roomCode = roomInput?.value.trim().toUpperCase() || "";
    const playerName = nameInput?.value.trim() || "Player";

    if (roomCode.length !== 6) {
      this.showMessage("Room code must be 6 characters!");
      return;
    }

    const NAME_SANITY_REGEX =
      /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Extended_Pictographic}]/u;
    if (playerName.length < GAME_CONFIG.PLAYER_NAME_MIN_LENGTH) {
      this.showMessage("Name must be at least 2 characters!");
      return;
    }
    if (NAME_SANITY_REGEX.test(playerName)) {
      this.showMessage("Names can't include emoji or special symbols");
      return;
    }

    this.networkManager.joinRoom(roomCode, playerName);
    this.showLoadingMessage("Joining room...");
  }

  // ==========================================================================
  // WAITING ROOM STATE
  // ==========================================================================

  private buildWaitingRoom(): void {
    if (!this.metrics || !this.metrics.safeZone) {
      console.error("Metrics not ready in buildWaitingRoom");
      return;
    }
    const { safeZone } = this.metrics;
    const group = LobbyState.WAITING_ROOM;

    const fontConfigRoom = this.getScaledFont(
      CONFIG.fonts.roomCode,
      this.metrics,
    );
    this.roomCodeText = this.add
      .text(
        safeZone.centerX,
        safeZone.top + safeZone.height * 0.25,
        `Soba: ${this.currentRoomId}`,
        {
          fontSize: fontConfigRoom.fontSize,
          fontFamily: fontConfigRoom.fontFamily,
          color: CONFIG.colors.text.accent,
          fontStyle: fontConfigRoom.fontStyle,
        },
      )
      .setOrigin(0.5);
    this.addToGroup(group, this.roomCodeText);

    const fontConfigBody = this.getScaledFont(CONFIG.fonts.body, this.metrics);
    const subtitle = this.add
      .text(
        safeZone.centerX,
        safeZone.top + safeZone.height * 0.3,
        "Podijeli ovaj kod sa prijateljima!",
        {
          fontSize: fontConfigBody.fontSize,
          fontFamily: fontConfigBody.fontFamily,
          color: CONFIG.colors.text.secondary,
        },
      )
      .setOrigin(0.5);
    this.addToGroup(group, subtitle);

    const copyBtn = this.createButton(
      safeZone.centerX,
      safeZone.top + safeZone.height * 0.35,
      "📋 Kopiraj kod",
      CONFIG.colors.buttons.browse,
      "small",
    );
    copyBtn.on("pointerup", () => {
      if (this.currentRoomId) {
        navigator.clipboard.writeText(this.currentRoomId);
        this.showMessage("Kod je kopiran!", 1500);
      }
    });
    this.addToGroup(group, copyBtn);

    const fontConfigHeading = this.getScaledFont(
      CONFIG.fonts.heading,
      this.metrics,
    );
    const playersHeader = this.add
      .text(
        safeZone.centerX,
        safeZone.top + safeZone.height * 0.41,
        "Igrači:",
        {
          fontSize: fontConfigHeading.fontSize,
          fontFamily: fontConfigHeading.fontFamily,
          color: CONFIG.colors.text.primary,
        },
      )
      .setOrigin(0.5);
    this.addToGroup(group, playersHeader);

    this.startButton = this.createButton(
      safeZone.right - safeZone.width * 0.2,
      safeZone.bottom - safeZone.height * 0.1,
      "▶️ Pokreni igru",
      CONFIG.colors.buttons.start,
      "large",
    );
    this.startButton.on("pointerup", () =>
      this.networkManager.startGame(this.selectedRounds),
    );
    this.startButton.setVisible(false);
    this.addToGroup(group, this.startButton);

    this.addBotButton = this.createButton(
      safeZone.right - safeZone.width * 0.3,
      safeZone.centerY, // above the start button
      "🤖 Dodaj bota",
      CONFIG.colors.buttons.browse, // purple, or a new color
      "small",
      150,
    );
    this.addBotButton.on("pointerup", () => this.handleAddBot());
    this.addBotButton.setVisible(false); // initially hidden
    // === Rounds selector (host only — visibility gated in updatePlayerList) ===
    this.selectedRounds = this.lastPlayers?.length ?? GAME_CONFIG.MIN_PLAYERS;

    const roundsY = safeZone.centerY;
    const roundsX = safeZone.centerX - safeZone.width * 0.3;
    const arrowOffset = Math.round(60 * this.metrics.uiScale);

    const roundsLabelFont = this.getScaledFont(
      CONFIG.fonts.label,
      this.metrics,
    );
    this.roundsLabel = this.add
      .text(roundsX, roundsY - 30, "BROJ RUNDI:", {
        fontSize: roundsLabelFont.fontSize,
        fontFamily: roundsLabelFont.fontFamily,
        color: CONFIG.colors.text.secondary,
      })
      .setOrigin(0.5);
    this.addToGroup(group, this.roundsLabel);

    const roundsValueFont = this.getScaledFont(
      CONFIG.fonts.heading,
      this.metrics,
    );
    this.roundsText = this.add
      .text(roundsX, roundsY + 15, `${this.selectedRounds}`, {
        fontSize: roundsValueFont.fontSize,
        fontFamily: roundsValueFont.fontFamily,
        color: CONFIG.colors.text.accent,
        fontStyle: "bold",
      })
      .setOrigin(0.5);
    this.addToGroup(group, this.roundsText);

    this.roundsLeftArrow = this.createArrowButton("←", () =>
      this.decreaseRounds(),
    );
    this.roundsLeftArrow.setPosition(roundsX - arrowOffset, roundsY + 20);
    this.addToGroup(group, this.roundsLeftArrow);

    this.roundsRightArrow = this.createArrowButton("→", () =>
      this.increaseRounds(),
    );
    this.roundsRightArrow.setPosition(roundsX + arrowOffset, roundsY + 20);
    this.addToGroup(group, this.roundsRightArrow);

    // Host gating happens in updatePlayerList — start hidden
    this.roundsLabel.setVisible(false);
    this.roundsText.setVisible(false);
    this.roundsLeftArrow.setVisible(false);
    this.roundsRightArrow.setVisible(false);
    if (this.lastPlayers && this.lastPlayers.length > 0) {
      this.updatePlayerList(this.lastPlayers);
    }

    this.addToGroup(group, this.addBotButton);
    this.chatWheel = new ChatWheel(
      this,
      safeZone.right - safeZone.width * 0.2,
      safeZone.bottom - safeZone.height * 0.3,
      this.networkManager,
      WAITING_ROOM_CHAT_OPTIONS,
    );
    this.chatMessageDisplay = new ChatMessageDisplay(
      this,
      safeZone.left + safeZone.width * 0.1,
      safeZone.bottom - safeZone.height * 0.3,
    );
  }

  private showChatMessage(
    playerName: string,
    message: string,
    isMe: boolean,
  ): void {
    this.chatMessageDisplay?.addMessage(playerName, message, isMe);
  }

  private updatePlayerList(players: any[]): void {
    if (this.currentState !== LobbyState.WAITING_ROOM) return;

    const { safeZone } = this.metrics;
    const group = LobbyState.WAITING_ROOM;

    this.playerListTexts.forEach((text) => text.destroy());
    this.playerListTexts = [];

    if (this.playerListRemoveButtons) {
      this.playerListRemoveButtons.forEach((btn) => btn.destroy());
      this.playerListRemoveButtons = [];
    }

    const currentPlayerId = this.networkManager.getPlayerId();
    const isCurrentUserHost = players.some(
      (p) => p.id === currentPlayerId && p.isHost,
    );

    let yPos = safeZone.top + safeZone.height * 0.47;
    const spacing = 50 * this.metrics.uiScale;

    const fontConfigPlayer = this.getScaledFont(
      CONFIG.fonts.playerName,
      this.metrics,
    );

    players.forEach((player) => {
      const icon = player.isHost ? "👑" : player.isBot ? "🤖" : "👤";
      const status = player.isConnected ? "🟢" : "🔴";

      const playerText = this.add
        .text(safeZone.centerX, yPos, `${icon} ${player.name} ${status}`, {
          fontSize: fontConfigPlayer.fontSize,
          fontFamily: fontConfigPlayer.fontFamily,
          color: CONFIG.colors.text.primary,
        })
        .setOrigin(0.5);

      this.addToGroup(group, playerText);
      this.playerListTexts.push(playerText);

      // Add remove button for bots if host
      if (isCurrentUserHost && player.isBot) {
        const removeBtn = this.createButton(
          safeZone.centerX + 150 * this.metrics.uiScale,
          yPos,
          "❌",
          "#f44336",
          "small",
          50,
        );
        removeBtn.setScale(0.6);
        removeBtn.on("pointerup", () => this.handleRemoveBot(player.id));
        this.addToGroup(group, removeBtn);
        if (!this.playerListRemoveButtons) this.playerListRemoveButtons = [];
        this.playerListRemoveButtons.push(removeBtn);
      }
      yPos += spacing;
    });

    const myPlayerId = this.networkManager.getPlayerId();

    // Show/hide bot add button and start button based on host and player count
    if (this.startButton) {
      const canStart = isCurrentUserHost && players.length >= 2;
      this.startButton.setVisible(canStart);
    }
    if (this.addBotButton) {
      const canAddBot = isCurrentUserHost && players.length <= 10;
      this.addBotButton.setVisible(canAddBot);
    }
    // Rounds selector — host only, floor tracks player count
    if (this.roundsLabel) {
      // Sticky bump: never let selectedRounds fall below the current player count
      if (this.selectedRounds < players.length) {
        this.selectedRounds = players.length;
      }
      this.refreshRoundsUI(players.length, isCurrentUserHost);
    }
  }

  // ==========================================================================
  // PUBLIC ROOMS STATE (Placeholder)
  // ==========================================================================

  private buildPublicRooms(): void {
    const { safeZone } = this.metrics;
    const group = LobbyState.PUBLIC_ROOMS;

    const layout = new VerticalLayout(
      safeZone.centerX,
      safeZone.top + safeZone.height * 0.15,
      this.metrics.gap + 30,
      this.metrics.uiScale,
    );

    const fontConfigTitle = this.getScaledFont(
      CONFIG.fonts.title,
      this.metrics,
    );
    const title = this.add
      .text(layout.x, layout.nextY(), "Dostupne sobe", {
        fontSize: fontConfigTitle.fontSize,
        fontFamily: fontConfigTitle.fontFamily,
        color: CONFIG.colors.text.primary,
        fontStyle: fontConfigTitle.fontStyle,
      })
      .setOrigin(0.5);
    this.addToGroup(group, title);

    const label = this.createLabel(layout.x, layout.nextY(), "Unesi ime:");
    this.addToGroup(group, label);

    const inputY = layout.currentY + 50 * this.metrics.uiScale;
    const inputContainer = this.createTextInput(
      layout.x,
      inputY,
      "publicPlayerNameInput",
      "Ime",
      20,
      CONFIG.colors.buttons.browse,
    );
    fetchCurrentUser().then(user => {
      if (user?.displayName) {
        const el = document.getElementById("publicPlayerNameInput") as HTMLInputElement;
        if (el) { el.value = user.displayName; el.readOnly = true; }
      }
    });
    this.addToGroup(group, inputContainer);
    layout.advance(80 * this.metrics.uiScale);

    const listContainer = this.add.container(0, layout.currentY + 50);
    this.addToGroup(group, listContainer);

    if (!this.publicRoomsInitialized) {
      this.publicRoomsInitialized = true;
      this.networkManager.requestPublicRooms();
      this.showMessage("Fetching rooms...", 1000);
    }
  }

  // ==========================================================================
  // NETWORK EVENT HANDLERS
  // ==========================================================================

  private setupNetworkListeners(): void {
    this.networkManager.on(SocketEvent.ROOM_CREATED, (data: any) => {
      if (this.sessionRestoreTimeoutId) {
        this.sessionRestoreTimeoutId.remove();
        this.sessionRestoreTimeoutId = null;
      }
      console.log("🔥 Lobby scene received ROOM_CREATED", data);
      if (!data || !data.roomId) {
        console.error("Invalid room created data", data);
        return;
      }
      this.currentRoomId = data.roomId;
      console.log("Calling transitionTo WAITING_ROOM...");
      try {
        this.transitionTo(LobbyState.WAITING_ROOM);
        console.log("Transition completed");
      } catch (err) {
        console.error("Transition failed", err);
        this.showMessage("Failed to enter waiting room: " + err);
      }
    });

    this.networkManager.on("reconnected", () => {
      if (this.currentState === LobbyState.WAITING_ROOM) {
        this.showMessage("Reconnected!", 1500);
        if (this.networkManager.getRoomId()) {
          this.networkManager.rejoinRoom();
        }
      }
    });

    this.networkManager.on(SocketEvent.ROOM_JOINED, (data: any) => {
      if (this.sessionRestoreTimeoutId) {
        this.sessionRestoreTimeoutId.remove();
        this.sessionRestoreTimeoutId = null;
      }
      if (!this.scene.isActive()) return;
      console.log("ROOM_JOINED received at state:", this.currentState, data);
      console.log("Room joined/rejoined:", data.roomId);
      this.currentRoomId = data.roomId;
      this.transitionTo(LobbyState.WAITING_ROOM);
      this.networkManager.getGameState();
      if (this.currentState !== LobbyState.WAITING_ROOM) {
        this.showLoadingMessage("Checking game status...");
      }
    });

    this.networkManager.on(SocketEvent.ROOM_UPDATED, (roomState: any) => {
      console.log("Room updated:", roomState);

      // If we're in the waiting room AND the game has already started -> go to game
      if (roomState.hasStarted) {
        console.log("Game already in progress – transitioning to game scene");
        this.time.delayedCall(100, () => {
          this.startGameScene({
            isMultiplayer: true,
            networkManager: this.networkManager,
            roomId: this.currentRoomId,
          });
        });
        return;
      }

      // Normal waiting room update (player list)
      this.lastPlayers = roomState.players;
      this.updatePlayerList(roomState.players);
    });

    this.networkManager.on(SocketEvent.PLAYER_JOINED, (data: any) => {
      console.log("Player joined:", data.playerName);
      this.showMessage(`${data.playerName} joined!`, 2000);
    });

    this.networkManager.on(SocketEvent.PLAYER_LEFT, (data: any) => {
      console.log("Player left:", data.playerId);
      if (data.disconnected) {
        this.showMessage(`${data.playerName || "A player"} disconnected`, 3000);
      } else {
        this.showMessage(
          `${data.playerName || "A player"} left the room`,
          4000,
        );
      }
    });

    this.networkManager.on(SocketEvent.CHAT_MESSAGE, (message: ChatMessage) => {
      const isMe = message.playerId === this.networkManager.getPlayerId();
      this.showChatMessage(message.playerName, message.message, isMe);
    });

    this.networkManager.on(SocketEvent.GAME_STARTED, () => {
      console.log("Game starting!");
      this.showMessage("Game starting...", CONFIG.animation.sceneTransition);

      this.time.delayedCall(CONFIG.animation.sceneTransition, () => {
        this.startGameScene({
          isMultiplayer: true,
          networkManager: this.networkManager,
          roomId: this.currentRoomId,
        });
      });
    });

    this.networkManager.on(SocketEvent.ERROR, (error: any) => {
      console.error("❌ Server error received in lobby:", error);

      // If we were trying to restore a stale session and the server rejected it:
      if (
        error.code === "ROOM_NOT_FOUND" ||
        error.code === "INVALID_ROOM" ||
        error.code === "UNAUTHORIZED"
      ) {
        // Wipe the stale data so we don't loop forever
        localStorage.removeItem("currentRoomId");
        this.currentRoomId = null;

        if (this.currentState === LobbyState.WAITING_ROOM) {
          this.transitionTo(LobbyState.MAIN_MENU);
          this.showMessage("Previous session expired.");
        } else {
          this.showMessage("Stale session cleared.");
        }
      }
    });

    this.networkManager.on(SocketEvent.ROOM_LIST, (rooms: any[]) => {
      this.updatePublicRoomsList(rooms);
    });

    this.networkManager.on(SocketEvent.GAME_STATE_UPDATE, (state: any) => {
      console.log("GAME_STATE_UPDATE received:", {
        currentRound: state.currentRound,
        currentPlayerId: state.currentPlayerId,
        phase: state.phase,
      });
      const isLive =
        (state.currentRound != null && state.currentRound > 0) ||
        !!state.currentPlayerId ||
        state.phase === "DRAW" ||
        state.phase === "MELD" ||
        state.phase === "DISCARD";

      if (isLive && this.currentRoomId) {
        this.startGameScene({
          isMultiplayer: true,
          networkManager: this.networkManager,
          roomId: this.currentRoomId,
        });
        return;
      }

      // Game hasn't started yet — land in waiting room
      if (this.currentState !== LobbyState.WAITING_ROOM) {
        this.transitionTo(LobbyState.WAITING_ROOM);
      }

      if (state.players) this.lastPlayers = state.players;
      this.updatePlayerList(state.players);
    });
  }

  private checkForExistingSession(): void {
    const roomId = this.networkManager.getRoomId();
    const connectionStatus = this.networkManager.getConnectionStatus();

    if (!roomId) {
      this.transitionTo(LobbyState.MAIN_MENU);
      return;
    }

    console.log(`♻️ Found stored session for room: ${roomId}`);
    this.currentRoomId = roomId;
    this.showLoadingMessage("Restoring your session...");

    if (connectionStatus === "connected") {
      // Fire REJOIN_ROOM *after* listeners are set up, then let ROOM_JOINED drive the flow
      this.networkManager.rejoinRoom();
    } else {
      // Fallback if connection is still pending during cold boot
      this.networkManager.once("connected", () => {
        if (this.currentRoomId) {
          this.networkManager.rejoinRoom();
        }
      });
    }

    // Use 2 seconds if already connected, or 6 seconds if waiting on a cold handshake
    const isConnected =
      this.networkManager.getConnectionStatus() === "connected";
    const fallbackDelay = isConnected ? 2000 : 6000;

    // Fallback: if no transition within fallbackDelay, give up
    this.sessionRestoreTimeoutId = this.time.delayedCall(fallbackDelay, () => {
      if (this.currentState !== LobbyState.WAITING_ROOM) {
        console.warn("Session restore timed out");
        localStorage.removeItem("currentRoomId");
        this.currentRoomId = null;
        this.showMessage("Could not restore previous session.", 3000);
        this.transitionTo(LobbyState.MAIN_MENU);
      }
    });
  }

  // ==========================================================================
  // UI COMPONENT FACTORIES
  // ==========================================================================

  private handleAddBot(): void {
    const roomId = this.networkManager.getRoomId(); // Use a default bot name (server will generate something like "Bot_1")
    console.log("Sending ADD_BOT", {
      roomId,
      playerId: this.networkManager.getPlayerId(),
    });

    if (!roomId) {
      this.showMessage("Not in a room — please reconnect.");
      return;
    }
    this.networkManager.emitToServer(
      SocketEvent.ADD_BOT,
      {
        roomId,
        playerId: this.networkManager.getPlayerId(),
        botName: undefined,
      },
      (response: any) => {
        if (response?.success) {
          this.showMessage("Bot added!");
        } else {
          this.showMessage(response?.error || "Failed to add bot");
        }
      },
    );
  }

  private handleRemoveBot(botId: string): void {
    const roomId = this.networkManager.getRoomId(); // Use a default bot name (server will generate something like "Bot_1")

    this.networkManager.emitToServer(
      SocketEvent.REMOVE_BOT,
      {
        roomId,
        botId,
      },
      (response: any) => {
        if (response?.success) {
          this.showMessage("Bot removed");
        } else {
          this.showMessage(response?.error || "Failed to remove bot");
        }
      },
    );
  }

  private increaseRounds(): void {
    const floor = this.lastPlayers?.length ?? GAME_CONFIG.MIN_PLAYERS;
    if (this.selectedRounds < GAME_CONFIG.MAX_ROUNDS) {
      this.selectedRounds++;
      this.refreshRoundsUI(floor);
    }
  }

  private decreaseRounds(): void {
    const floor = this.lastPlayers?.length ?? GAME_CONFIG.MIN_PLAYERS;
    if (this.selectedRounds > floor) {
      this.selectedRounds--;
      this.refreshRoundsUI(floor);
    }
  }

  private refreshRoundsUI(floor: number, visible: boolean = true): void {
    this.roundsText.setText(`${this.selectedRounds}`);
    this.roundsLabel.setVisible(visible);
    this.roundsText.setVisible(visible);
    this.roundsLeftArrow.setVisible(visible && this.selectedRounds > floor);
    this.roundsRightArrow.setVisible(
      visible && this.selectedRounds < GAME_CONFIG.MAX_ROUNDS,
    );
  }
  private createButton(
    x: number,
    y: number,
    text: string,
    color: string,
    size: "large" | "small" = "large",
    customWidth?: number,
    customHeight?: number,
  ): Phaser.GameObjects.Container {
    const container = this.add.container(x, y);

    let { width, height, borderWidth } = this.getScaledButtonSize(size);

    //Override with custom base dimensions if they were passed in
    if (customWidth !== undefined) {
      width = Math.round(customWidth * this.metrics.uiScale);
    }
    if (customHeight !== undefined) {
      height = Math.round(customHeight * this.metrics.uiScale);
    }

    const bg = this.add.rectangle(
      0,
      0,
      width,
      height,
      CONFIG.colors.background,
      CONFIG.colors.backgroundAlpha,
    );
    bg.setStrokeStyle(borderWidth, parseInt(color.replace("#", "0x")));

    const baseFont =
      size === "large" ? CONFIG.fonts.button : CONFIG.fonts.smallButton;
    const fontConfig = this.getScaledFont(baseFont, this.metrics);

    const label = this.add
      .text(0, 0, text, {
        fontSize: fontConfig.fontSize,
        fontFamily: fontConfig.fontFamily,
        color: CONFIG.colors.text.primary,
      })
      .setOrigin(0.5);

    container.add([bg, label]);
    container.setSize(width, height);
    container.setInteractive();

    // Hover effects
    const hoverColor = parseInt(color.replace("#", "0x"));
    container.on("pointerover", () => {
      bg.setFillStyle(hoverColor, 0.3);
      this.tweens.add({
        targets: container,
        scaleX: 1.05,
        scaleY: 1.05,
        duration: CONFIG.animation.hoverScale,
      });
    });

    container.on("pointerout", () => {
      bg.setFillStyle(CONFIG.colors.background, CONFIG.colors.backgroundAlpha);
      this.tweens.add({
        targets: container,
        scaleX: 1,
        scaleY: 1,
        duration: CONFIG.animation.hoverScale,
      });
    });

    return container;
  }

  private createArrowButton(
    text: string,
    callback: () => void,
  ): Phaser.GameObjects.Container {
    const radius = Math.round(25 * this.metrics.uiScale);

    const container = this.add.container(0, 0);

    const bg = this.add.circle(0, 0, radius, 0x333333);
    const arrow = this.add
      .text(0, 0, text, {
        fontSize: `${Math.round(24 * this.metrics.uiScale)}px`,
        fontFamily: FONT_FAMILIES.heading,
        color: "#ffffff",
      })
      .setOrigin(0.5);

    container.add([bg, arrow]);

    const hitArea = new Phaser.Geom.Circle(0, 0, radius * 1.6);
    container.setInteractive(hitArea, Phaser.Geom.Circle.Contains);
    container.input!.cursor = "pointer";

    container.on("pointerover", () => {
      bg.setFillStyle(0x4caf50);
      this.tweens.add({
        targets: container,
        scale: 1.1,
        duration: CONFIG.animation.hoverScale,
      });
    });
    container.on("pointerout", () => {
      bg.setFillStyle(0x333333);
      this.tweens.add({
        targets: container,
        scale: 1,
        duration: CONFIG.animation.hoverScale,
      });
    });
    container.on("pointerup", callback);

    return container;
  }

  private createLabel(
    x: number,
    y: number,
    text: string,
  ): Phaser.GameObjects.Text {
    const fontConfig = this.getScaledFont(CONFIG.fonts.label, this.metrics);
    return this.add
      .text(x, y, text, {
        fontSize: fontConfig.fontSize,
        fontFamily: fontConfig.fontFamily,
        color: CONFIG.colors.text.primary,
      })
      .setOrigin(0.5);
  }

  private updatePublicRoomsList(rooms: any[]): void {
    if (this.currentState !== LobbyState.PUBLIC_ROOMS) return;

    const { safeZone } = this.metrics;
    const group = LobbyState.PUBLIC_ROOMS;

    this.uiGroups
      .get(group)
      ?.getChildren()
      .forEach((child) => {
        if (
          child instanceof Phaser.GameObjects.Container &&
          (child as any).isRoomButton
        ) {
          child.destroy();
        }
      });

    if (rooms.length === 0) {
      const fontConfig = this.getScaledFont(CONFIG.fonts.body, this.metrics);
      const noRooms = this.add
        .text(safeZone.centerX, safeZone.centerY, "Nema dostupnih soba.", {
          fontSize: fontConfig.fontSize,
          fontFamily: fontConfig.fontFamily,
          color: CONFIG.colors.text.primary,
        })
        .setOrigin(0.5);
      this.addToGroup(group, noRooms);
      (noRooms as any).isRoomButton = true;
      return;
    }

    rooms.forEach((room, index) => {
      const yPos =
        safeZone.top + safeZone.height * 0.4 + index * this.metrics.gap;
      const roomBtn = this.createButton(
        safeZone.centerX,
        yPos,
        `Join ${room.hostName}'s Room (${room.playerCount}/${room.maxPlayers})`,
        CONFIG.colors.buttons.join,
        "small",
      );

      roomBtn.on("pointerup", () => {
        const nameInput = document.getElementById(
          "publicPlayerNameInput",
        ) as HTMLInputElement;
        const playerName = nameInput?.value.trim() || "Player";

        if (playerName.length < 2) {
          this.showMessage("Please enter a name first!");
          return;
        }

        this.networkManager.joinRoom(room.id, playerName);
      });

      (roomBtn as any).isRoomButton = true;
      this.addToGroup(group, roomBtn);
    });
  }

  private createTextInput(
    x: number,
    y: number,
    id: string,
    placeholder: string,
    maxLength: number,
    borderColor: string,
    options: {
      uppercase?: boolean;
      letterSpacing?: boolean;
      large?: boolean;
      readonly?: boolean;
    } = {},
  ): Phaser.GameObjects.DOMElement {
    let width = options.large ? 250 : 300;
    let height = options.large ? 60 : 50;
    let fontSize = options.large ? 32 : 24;

    width = Math.round(width * this.metrics.uiScale);
    height = Math.round(height * this.metrics.uiScale);
    fontSize = Math.round(fontSize * this.metrics.uiScale);
    const borderWidth = Math.round(2 * this.metrics.uiScale);

    const style = `
      width: ${width}px;
      height: ${height}px;
      font-size: ${fontSize}px;
      text-align: center;
      ${options.uppercase ? "text-transform: uppercase;" : ""}
      border: ${borderWidth}px solid ${borderColor};
      border-radius: 8px;
      background: #1a1a1a;
      color: white;
      padding: 8px;
      ${options.letterSpacing ? "letter-spacing: 8px;" : ""}
      touch-action: auto;
      -webkit-user-select: text;
      user-select: text;
    `;

    const domEl = this.add.dom(x, y).createFromHTML(`
      <input type="text"
             id="${id}"
             placeholder="${placeholder}"
             maxlength="${maxLength}"
             inputmode="text"
             autocomplete="off"
             autocorrect="off"
             autocapitalize="off"
             spellcheck="false"
             ${options.readonly ? 'readonly' : ''}
             style="${style}">
    `);
    // Track focus before keyboard/resize fires
    const inputEl = domEl.node.querySelector("input") as HTMLInputElement;
    if (inputEl) {
      inputEl.addEventListener("focus", () => {
        this.isInputFocused = true;
      });
      inputEl.addEventListener("blur", () => {
        this.isInputFocused = false;
      });
    }

    return domEl;
  }

  private destroyAllDomElements(): void {
    this.children.list.forEach((child) => {
      if (child instanceof Phaser.GameObjects.DOMElement) {
        child.destroy();
      }
    });
  }

  // ==========================================================================
  // MESSAGES & FEEDBACK
  // ==========================================================================

  private showMessage(
    text: string,
    duration: number = CONFIG.animation.messageFade,
  ): void {
    if (!this.scene.isActive()) return;
    const messagesGroup = this.uiGroups.get("messages");
    if (!messagesGroup || !messagesGroup.active) return;

    const fontConfig = this.getScaledFont(CONFIG.fonts.label, this.metrics);
    const message = this.add
      .text(
        this.metrics.safeZone.centerX,
        this.metrics.safeZone.bottom - 30,
        text,
        {
          fontSize: fontConfig.fontSize,
          fontFamily: fontConfig.fontFamily,
          color: CONFIG.colors.text.primary,
          backgroundColor: "#000000",
          padding: { x: 20, y: 10 },
        },
      )
      .setOrigin(0.5)
      .setDepth(1000);

    this.addToGroup("messages", message);

    this.tweens.add({
      targets: message,
      alpha: 0,
      y: message.y - 30,
      duration,
      ease: "Power2",
      onComplete: () => message.destroy(),
    });
  }

  private showLoadingMessage(text: string): void {
    this.clearGroup(this.currentState);
    const fontConfig = this.getScaledFont(CONFIG.fonts.heading, this.metrics);

    const loadingText = this.add
      .text(
        this.metrics.safeZone.centerX,
        this.metrics.safeZone.centerY,
        text,
        {
          fontSize: fontConfig.fontSize,
          fontFamily: fontConfig.fontFamily,
          color: CONFIG.colors.text.primary,
        },
      )
      .setOrigin(0.5);

    this.addToGroup(this.currentState, loadingText);
  }

  private removeNetworkListeners(): void {
    if (!this.networkManager) return;

    const eventsToRemove = [
      SocketEvent.ROOM_CREATED,
      SocketEvent.ROOM_JOINED,
      SocketEvent.ROOM_UPDATED,
      SocketEvent.PLAYER_JOINED,
      SocketEvent.PLAYER_LEFT,
      SocketEvent.GAME_STARTED,
      SocketEvent.ERROR,
      SocketEvent.ROOM_LIST,
      SocketEvent.GAME_STATE_UPDATE,
      SocketEvent.CHAT_MESSAGE,
      "connected",
      "disconnected",
      "reconnecting",
      "reconnected",
      "reconnect_failed",
      "connect_error",
    ];

    eventsToRemove.forEach((event) => {
      this.networkManager.removeAllListeners(event);
    });
  }

  /**
   * Executes automatically when the scene stops or transitions.
   * Focuses on removing volatile listeners, timers, and DOM items.
   */
  shutdown(): void {
    if (this.sessionRestoreTimeoutId) {
      this.sessionRestoreTimeoutId.remove();
      this.sessionRestoreTimeoutId = null;
    }
    // 1. Unbind the specific resize listener without harming global scaling
    if (this.resizeHandler) {
      this.scale.off("resize", this.resizeHandler);
      this.resizeHandler = undefined;
    }

    // 2. Clear out any active scene-specific tweens or delayed calls
    this.tweens.killAll();
    this.time.removeAllEvents();

    // 3. Purge raw HTML DOM Elements safely
    this.destroyAllDomElements();

    // 4. Detach network listeners safely
    this.removeNetworkListeners(); // Or this.networkManager?.removeAllListeners() if isolated
    this.chatWheel?.destroy();
    this.chatWheel = null;
    this.chatMessageDisplay?.destroy();
    this.chatMessageDisplay = null;
    // 5. Deep-destroy all UI groups and their underlying children
    this.uiGroups.forEach((group) => {
      if (group && group.children) {
        group.clear(true, true);
      }
    });
    this.uiGroups.clear();

    // 6. Force-wipe remaining display list components
    this.children.removeAll(true);

    // 7. Clear local object state references
    this.playerListTexts = [];
    this.startButton = null;
    this.roomCodeText = null;
    this.backButton = null;
    this.titleText = null;
    this.isTransitioningToGame = false;
  }

  /**
   * Executes if the scene is completely uninstalled/destroyed by the game.
   */
  destroy(): void {
    // Ensure shutdown runs first if it hasn't already
    this.shutdown();
    // Clean up any remaining scene-level event registries
    this.events.removeAllListeners();
  }
}

// ============================================================================
// HELPER CLASS: Vertical Layout Calculator
// ============================================================================

class VerticalLayout {
  public x: number;
  public currentY: number;
  private spacing: number;
  private isFirst: boolean = true;

  constructor(
    x: number,
    startY: number,
    baseSpacing: number,
    scaleFactor: number,
  ) {
    this.x = x;
    this.currentY = startY;
    this.spacing = baseSpacing * scaleFactor;
  }

  nextY(): number {
    if (this.isFirst) {
      this.isFirst = false;
      return this.currentY;
    }
    this.currentY += this.spacing;
    return this.currentY;
  }

  advance(amount: number): void {
    this.currentY += amount;
  }

  reset(newY: number): void {
    this.currentY = newY;
    this.isFirst = true;
  }
}
