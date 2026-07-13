// client/scenes/settings-scene.ts
import * as Phaser from "phaser";
import { SCENE_KEYS } from "./common";
import { LayoutManager, LayoutMetrics } from "../lib/layout-manager";
import { FONT_FAMILIES } from "../lib/fonts";
import {
  fetchCurrentUser,
  updateDisplayName,
  fetchMyStats,
  fetchMyMatches,
  fetchLeaderboard,
  fetchChatWheel,
  saveChatWheel,
  signOut,
} from "../lib/auth";

// ============================================================================
// CONFIGURATION - mirrored from lobby-scene.ts (helpers depend on these)
// ============================================================================

const CONFIG = {
  buttons: {
    large: { width: 400, height: 70, borderWidth: 3 },
    small: { width: 300, height: 50, borderWidth: 2 },
  },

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

  colors: {
    text: {
      primary: "#ffffff",
      secondary: "#cccccc",
      accent: "#FFD700",
      success: "#4CAF50",
      error: "#f44336",
    },
    buttons: {
      create: "#4CAF50",
      join: "#2196F3",
      browse: "#9C27B0",
      back: "#757575",
      start: "#4CAF50",
    },
    background: 0x000000,
    backgroundAlpha: 0.8,
  },

  animation: {
    hoverScale: 100,
    messageFade: 2000,
    sceneTransition: 1000,
  },
};

// ============================================================================
// UI STATE ENUM
// ============================================================================

enum SettingsState {
  MAIN = "main",
  MATCH_HISTORY = "match_history",
  RANKINGS = "rankings",
  CHAT_WHEEL = "chat_wheel",
}

// ============================================================================
// SETTINGS SCENE CLASS
// ============================================================================

export class SettingsScene extends Phaser.Scene {
  private layoutManager!: LayoutManager;
  private metrics!: LayoutMetrics;
  private resizeHandler?: (gameSize: Phaser.Structs.Size) => void;

  private currentState: SettingsState = SettingsState.MAIN;

  private uiGroups: Map<string, Phaser.GameObjects.Group> = new Map();

  private backButton: Phaser.GameObjects.Container | null = null;
  private titleText: Phaser.GameObjects.Text | null = null;
  private isInputFocused: boolean = false;

  private matchHistoryOffset = 0;
  private rankingsOffset = 0;
  private rankingsMetric: "wins" | "elo" = "wins";

  constructor() {
    super({ key: SCENE_KEYS.SETTINGS });
  }

  create(): void {
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, this.shutdown, this);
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
    this.transitionTo(SettingsState.MAIN);
    this.setupResizeHandler();
  }

  // ==========================================================================
  // SCALING LOGIC
  // ==========================================================================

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

  // ==========================================================================
  // UI GROUP MANAGEMENT
  // ==========================================================================

  private createUIGroups(): void {
    Object.values(SettingsState).forEach((state) => {
      this.uiGroups.set(state, this.add.group());
    });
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
      group.clear(true, true);
    }
  }

  private clearDynamicUI(): void {
    this.isInputFocused = false;
    this.destroyAllDomElements();
    Object.values(SettingsState).forEach((state) => {
      this.clearGroup(state);
    });
  }

  // ==========================================================================
  // STATE MANAGEMENT
  // ==========================================================================

  private transitionTo(newState: SettingsState): void {
    this.clearDynamicUI();
    this.currentState = newState;

    switch (newState) {
      case SettingsState.MAIN:
        this.buildMainMenu();
        break;
      case SettingsState.MATCH_HISTORY:
        this.buildMatchHistory();
        break;
      case SettingsState.RANKINGS:
        this.buildRankings();
        break;
      case SettingsState.CHAT_WHEEL:
        this.buildChatWheel();
        break;
    }
    if (this.titleText) {
      this.titleText.setVisible(newState === SettingsState.MAIN);
    }
  }

  // ==========================================================================
  // PERSISTENT UI
  // ==========================================================================

  private createPersistentUI(): void {
    if (!this.metrics || !this.metrics.safeZone) {
      console.error("Metrics or safeZone is undefined!");
      return;
    }
    const { safeZone } = this.metrics;
    const smallBtn = this.getScaledButtonSize("small");

    this.backButton = this.createButton(
      safeZone.left + smallBtn.width,
      safeZone.top + smallBtn.height * 2,
      "← Nazad",
      CONFIG.colors.buttons.back,
      "small",
    );
    this.backButton.on("pointerup", () => this.handleBack());

    const titleFont = this.getScaledFont(CONFIG.fonts.title, this.metrics);
    const titleY = safeZone.top + safeZone.height * 0.15;
    this.titleText = this.add
      .text(safeZone.centerX, titleY, "Opcije", {
        fontSize: titleFont.fontSize,
        fontFamily: titleFont.fontFamily,
        color: CONFIG.colors.text.primary,
        fontStyle: titleFont.fontStyle,
      })
      .setOrigin(0.5);
  }

  private handleBack(): void {
    if (this.currentState === SettingsState.MAIN) {
      this.scene.start(SCENE_KEYS.MENU);
      this.scene.stop(this);
    } else {
      this.transitionTo(SettingsState.MAIN);
    }
  }

  // ==========================================================================
  // SCALING HELPERS
  // ==========================================================================

  private getScaledFont(
    fontConfig: { size: string; family: string; style?: string },
    metrics: LayoutMetrics,
  ): { fontSize: string; fontFamily: string; fontStyle?: string } {
    const sizeVal = parseInt(fontConfig.size);
    const scaleFactor = metrics.uiScale;
    const scaledSize = Math.round(sizeVal * scaleFactor);
    return {
      fontSize: `${scaledSize}px`,
      fontFamily: fontConfig.family,
      fontStyle: fontConfig.style,
    };
  }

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
  // MAIN STATE
  // ==========================================================================

  private async buildMainMenu(): Promise<void> {
    if (!this.metrics || !this.metrics.safeZone) {
      console.error("Metrics or safeZone is undefined!");
      return;
    }
    const { safeZone } = this.metrics;
    const group = SettingsState.MAIN;

    // --- Left panel: profile ---
    const leftX = safeZone.left + safeZone.width * 0.35;
    const labelY = safeZone.top + safeZone.height * 0.25;

    const profileLabel = this.createLabel(leftX, labelY, "Profil");
    this.addToGroup(group, profileLabel);

    const user = await fetchCurrentUser();
    const nameInput = this.createTextInput(
      leftX,
      labelY + 50 * this.metrics.uiScale,
      "displayNameInput",
      "",
      30,
      "#2196F3",
    );
    (nameInput.node.querySelector("input") as HTMLInputElement).value =
      user?.displayName ?? "";
    this.addToGroup(group, nameInput);

    const saveNameBtn = this.createButton(
      leftX,
      labelY + 110 * this.metrics.uiScale,
      "💾 Sačuvaj",
      "#4CAF50",
      "small",
    );
    saveNameBtn.on("pointerup", () => this.handleSaveDisplayName());
    this.addToGroup(group, saveNameBtn);

    // Account ID
    const accountId = user?.accountId ?? "";
    const idFont = this.getScaledFont(CONFIG.fonts.body, this.metrics);
    const idText = this.add
      .text(
        leftX,
        labelY + 170 * this.metrics.uiScale,
        "ID: " + (accountId.slice(0, 20) + (accountId.length > 20 ? "…" : "")),
        {
          fontSize: idFont.fontSize,
          fontFamily: idFont.fontFamily,
          color: CONFIG.colors.text.secondary,
        },
      )
      .setOrigin(0.5);
    this.addToGroup(group, idText);

    // Stats
    const stats = await fetchMyStats();
    const statsY = labelY + 200 * this.metrics.uiScale;
    const statsFont = this.getScaledFont(CONFIG.fonts.body, this.metrics);
    const statRows = [
      `Poeni: ${stats?.elo ?? 1000}`,
      `Pobjede: ${stats?.wins ?? 0}`,
      `Mečeva: ${stats?.games ?? 0}`,
      `Win rate: ${stats?.winRate ?? 0}%`,
    ];
    statRows.forEach((row, i) => {
      const t = this.add
        .text(leftX, statsY + i * 40 * this.metrics.uiScale, row, {
          fontSize: statsFont.fontSize,
          fontFamily: statsFont.fontFamily,
          color: CONFIG.colors.text.primary,
        })
        .setOrigin(0.5);
      this.addToGroup(group, t);
    });
    const logoutFont = this.getScaledFont(CONFIG.fonts.body, this.metrics);
    const logoutText = this.add
      .text(
        leftX,
        statsY + 3.5 * 40 * this.metrics.uiScale + 20 * this.metrics.uiScale,
        "Odjavi se",
        {
          fontSize: logoutFont.fontSize,
          fontFamily: logoutFont.fontFamily,
          color: "#ffffff",
        },
      )
      .setOrigin(0.5)
      .setInteractive({ useHandCursor: true });
    logoutText.on("pointerup", async () => {
      await signOut();
      this.scene.start(SCENE_KEYS.MENU);
    });
    this.addToGroup(group, logoutText);


    // --- Right panel: navigation buttons ---
    const rightX = safeZone.left + safeZone.width * 0.6;
    const layout = new VerticalLayout(
      rightX,
      safeZone.top + safeZone.height * 0.3,
      this.metrics.gap * 3,
      this.metrics.uiScale,
    );

    const histBtn = this.createButton(
      layout.x,
      layout.nextY(),
      "📜 Istorija mečeva",
      "#9C27B0",
      "large",
    );
    histBtn.on("pointerup", () => this.transitionTo(SettingsState.MATCH_HISTORY));
    this.addToGroup(group, histBtn);

    const rankBtn = this.createButton(
      layout.x,
      layout.nextY(),
      "🏆 Rang lista",
      "#FFD700",
      "large",
    );
    rankBtn.on("pointerup", () => this.transitionTo(SettingsState.RANKINGS));
    this.addToGroup(group, rankBtn);

    const chatBtn = this.createButton(
      layout.x,
      layout.nextY(),
      "💬 Tvoje poruke",
      "#2196F3",
      "large",
    );
    chatBtn.on("pointerup", () => this.transitionTo(SettingsState.CHAT_WHEEL));
    this.addToGroup(group, chatBtn);
  }

  private async handleSaveDisplayName(): Promise<void> {
    const input = document.getElementById("displayNameInput") as HTMLInputElement;
    const newName = input?.value.trim() ?? "";
    const NAME_SANITY_REGEX =
      /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Extended_Pictographic}]/u;
    if (newName.length < 2) {
      this.showMessage("Name too short");
      return;
    }
    if (newName.length > 15) {
      this.showMessage("Name too long (max 15)");
      return;
    }
    if (NAME_SANITY_REGEX.test(newName)) {
      this.showMessage("Name can't include emoji");
      return;
    }
    const updated = await updateDisplayName(newName);
    if (updated) {
      (input as HTMLInputElement).value = updated.displayName;
      this.showMessage("Sačuvano");
    } else {
      this.showMessage("Save failed");
    }
  }

  // ==========================================================================
  // MATCH HISTORY STATE
  // ==========================================================================

  private async buildMatchHistory(): Promise<void> {
    const { safeZone } = this.metrics;
    const group = SettingsState.MATCH_HISTORY;
    const matches = await fetchMyMatches();
    const font = this.getScaledFont(CONFIG.fonts.body, this.metrics);
    const style = {
      fontSize: font.fontSize,
      fontFamily: font.fontFamily,
      color: CONFIG.colors.text.primary,
    };

    if (matches.length === 0) {
      const empty = this.add
        .text(safeZone.centerX, safeZone.centerY, "Nema odigranih mečeva.", style)
        .setOrigin(0.5);
      this.addToGroup(group, empty);
      return;
    }

    const PAGE_SIZE = 10;
    const paged = matches.slice(0, this.matchHistoryOffset + PAGE_SIZE);

    let yPos = safeZone.top + safeZone.height * 0.2;
    const spacing = 40 * this.metrics.uiScale;

    paged.forEach((m) => {
      const date = m.playedAt.slice(0, 10);
      const header = `${date} | Winner: ${m.winnerDisplayName} | r: ${m.rounds}`;
      const headerTxt = this.add
        .text(safeZone.centerX, yPos, header, style)
        .setOrigin(0.5);
      this.addToGroup(group, headerTxt);
      yPos += spacing;

      m.participants.forEach((p) => {
        const deltaText =
          p.eloDelta != null && p.eloDelta !== 0
            ? `  (${p.eloDelta > 0 ? "+" : ""}${p.eloDelta})`
            : "";
        const row = this.add
          .text(
            safeZone.centerX,
            yPos,
            `${p.position}. ${p.displayName} — ${p.finalScore}${deltaText}`,
            style,
          )
          .setOrigin(0.5);
        this.addToGroup(group, row);
        yPos += spacing * 0.7;
      });
      yPos += spacing;
    });

    if (paged.length < matches.length) {
      const showMoreBtn = this.createButton(
        safeZone.centerX,
        yPos + spacing,
        "🇧 Prikaži više",
        "#9C27B0",
        "small",
      );
      showMoreBtn.on("pointerup", () => {
        this.matchHistoryOffset += PAGE_SIZE;
        this.transitionTo(SettingsState.MATCH_HISTORY);
      });
      this.addToGroup(group, showMoreBtn);
    }
  }

  // ==========================================================================
  // RANKINGS STATE
  // ==========================================================================

  private async buildRankings(): Promise<void> {
    const { safeZone } = this.metrics;
    const group = SettingsState.RANKINGS;
    // Restore metric from localStorage (persists across scene restarts).
    const stored = localStorage.getItem("remi.rankingsMetric");
    this.rankingsMetric = stored === "elo" ? "elo" : "wins";
    const entries = await fetchLeaderboard(this.rankingsMetric);
    const font = this.getScaledFont(CONFIG.fonts.body, this.metrics);
    const style = {
      fontSize: font.fontSize,
      fontFamily: font.fontFamily,
      color: CONFIG.colors.text.primary,
    };

    // Metric toggle — two small buttons side-by-side at top.
        const toggleY = safeZone.top + safeZone.height * 0.13;
        const toggleGap = 200 * this.metrics.uiScale;
        const winsBtn = this.createButton(
          safeZone.centerX - toggleGap,
          toggleY,
          "🏆 Pobjede",
          "#FFD700",
          "small",
        );
        const eloBtn = this.createButton(
          safeZone.centerX + toggleGap,
          toggleY,
          "⚡ Poeni",
          "#2196F3",
          "small",
        );

        // Dim the inactive button; highlight the active one.
        if (this.rankingsMetric === "wins") {
          eloBtn.setAlpha(0.5);
        } else {
          winsBtn.setAlpha(0.5);
        }

        winsBtn.on("pointerup", () => {
          if (this.rankingsMetric === "wins") return;
          this.rankingsMetric = "wins";
          localStorage.setItem("remi.rankingsMetric", "wins");
          this.rankingsOffset = 0;  // reset page when switching metric
          this.transitionTo(SettingsState.RANKINGS);
        });
        eloBtn.on("pointerup", () => {
          if (this.rankingsMetric === "elo") return;
          this.rankingsMetric = "elo";
          localStorage.setItem("remi.rankingsMetric", "elo");
          this.rankingsOffset = 0;
          this.transitionTo(SettingsState.RANKINGS);
        });
        this.addToGroup(group, winsBtn);
        this.addToGroup(group, eloBtn);

    const PAGE_SIZE = 15;
    const paged = entries.slice(0, this.rankingsOffset + PAGE_SIZE);

// Caption showing the active metric name.
    const caption = this.add
      .text(
        safeZone.centerX,
        safeZone.top + safeZone.height * 0.20,
        this.rankingsMetric === "elo" ? "Poeni rang lista" : "Pobjede",
        style,
      )
      .setOrigin(0.5);
    this.addToGroup(group, caption);

    paged.forEach((e, i) => {
      const value =
        this.rankingsMetric === "elo"
          ? (e.elo ?? 1000)
          : e.wins;
      const row = this.add
        .text(
          safeZone.centerX,
          safeZone.top + safeZone.height * 0.27 + i * 40 * this.metrics.uiScale,
          `#${i + 1}  ${e.displayName}  —  ${value}`,
          style,
        )
        .setOrigin(0.5);
      this.addToGroup(group, row);
    });

    if (paged.length < entries.length) {
      const showMoreBtn = this.createButton(
        safeZone.centerX,
        safeZone.top + safeZone.height * 0.27 + paged.length * 40 * this.metrics.uiScale + 20 * this.metrics.uiScale,
        "🇧 Prikaži više",
        "#FFD700",
        "small",
      );
      showMoreBtn.on("pointerup", () => {
        this.rankingsOffset += PAGE_SIZE;
        this.transitionTo(SettingsState.RANKINGS);
      });
      this.addToGroup(group, showMoreBtn);
    }
  }

  // ==========================================================================
  // CHAT WHEEL STATE
  // ==========================================================================

  private async buildChatWheel(): Promise<void> {
    const { safeZone } = this.metrics;
    const group = SettingsState.CHAT_WHEEL;
    const saved = await fetchChatWheel();
    const defaults = ["Kornjaca", "Djes", "Ide li?", "LOL", "Mrs", "Botina", "GG"];
    const initial = saved.length === 7 ? saved : defaults;

    let yPos = safeZone.top + safeZone.height * 0.3;
    const spacing = 70 * this.metrics.uiScale;

    const cols = 3;
    const totalWidth = safeZone.width * 0.75;
    const gap = 20 * this.metrics.uiScale;
    const cellWidth = (totalWidth - (cols - 1) * gap) / cols;
    const cellHeight = 70 * this.metrics.uiScale;
    const gridStartX = safeZone.centerX - totalWidth / 2 + cellWidth / 2;

    for (let i = 0; i < 7; i++) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const x = gridStartX + col * (cellWidth + gap);
      const y = yPos + row * (cellHeight + gap);

      const input = this.createTextInput(x, y, `chatWheel${i}`, "", 24, "#2196F3");
      (input.node.querySelector("input") as HTMLInputElement).value = initial[i];
      // Set a narrower width via the customWidth option or by overriding style
      this.addToGroup(group, input);
    }

    const saveBtn = this.createButton(
      safeZone.centerX,
      safeZone.bottom - safeZone.height * 0.3,
      "💾 Sačuvaj",
      "#4CAF50",
      "small",
    );
    saveBtn.on("pointerup", async () => {
      const messages: string[] = [];
      for (let i = 0; i < 7; i++) {
        const el = document.getElementById(`chatWheel${i}`) as HTMLInputElement;
        messages.push(el?.value ?? "");
      }
      await saveChatWheel(messages);
      this.showMessage("Sačuvano");
    });
    this.addToGroup(group, saveBtn);
  }

  // ==========================================================================
  // UI COMPONENT FACTORIES (copied verbatim from lobby-scene.ts)
  // ==========================================================================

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
             style="${style}">
    `);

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

  // ==========================================================================
  // LIFECYCLE
  // ==========================================================================

  shutdown(): void {
    if (this.resizeHandler) {
      this.scale.off("resize", this.resizeHandler);
      this.resizeHandler = undefined;
    }

    this.tweens.killAll();
    this.time.removeAllEvents();

    this.destroyAllDomElements();

    this.uiGroups.forEach((group) => {
      if (group && group.children) {
        group.clear(true, true);
      }
    });
    this.uiGroups.clear();
    this.children.removeAll(true);

    this.backButton = null;
    this.titleText = null;
  }

  destroy(): void {
    this.shutdown();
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
