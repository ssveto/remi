// client/scenes/settings-scene.ts
import * as Phaser from "phaser";
import { COLORS, SCENE_KEYS } from "./common";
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
  uploadAvatar,
  deleteAvatar,
} from "../lib/auth";
import { UIHelpers } from "../lib/ui-helpers";
import { processAvatarImage, ProcessedAvatar } from "../lib/avatar-processor";
import { generateHumanAvatarTexture } from "../lib/avatar-generator";
import he from "he";
import { isValidAvatarUrl } from "../lib/utils";
import { uiColors } from "../lib/palette";
import {
  createThemeBackground,
  type ThemeBackground,
} from "../lib/theme-background";

// ============================================================================
// CONFIGURATION - mirrored from lobby-scene.ts (helpers depend on these)
// ============================================================================

const CONFIG = {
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

  // Colors — read live from the active theme so settings follows it.
  get colors() {
    return uiColors();
  },

  animation: {
    hoverScale: 100,
    messageFade: 5000,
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
  private rankingsMetric: "wins" | "elo" = "wins";
  private chooseAvatarBtn: Phaser.GameObjects.Container | null = null;
  private deleteAvatarBtn: Phaser.GameObjects.Text | null = null;
  private currentProcessed: ProcessedAvatar | null = null;
  private floatingMessage: Phaser.GameObjects.Container | null = null;

  /** Shared themed backdrop. */
  private themeBg!: ThemeBackground;

  private avatarFileInput: HTMLInputElement | null = null;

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
    this.themeBg = createThemeBackground(this);
    this.themeBg.resize(metrics.visibleArea);
    this.createUIGroups();
    this.setupAvatarFileInput();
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
      this.themeBg.resize(this.metrics.visibleArea);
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

  private setupAvatarFileInput(): void {
    if (this.avatarFileInput) return; // already set up

    this.avatarFileInput = document.createElement("input");
    this.avatarFileInput.type = "file";
    this.avatarFileInput.accept = "image/*";
    this.avatarFileInput.style.display = "none";
    document.body.appendChild(this.avatarFileInput);

    this.avatarFileInput.addEventListener("change", () =>
      this.handleAvatarFileChange(),
    );

    this.events.once("shutdown", () => this.avatarFileInput?.remove());
    this.events.once("destroy", () => this.avatarFileInput?.remove());
  }

  private async handleAvatarFileChange(): Promise<void> {
    const file = this.avatarFileInput?.files?.[0];
    if (!file) return;

    const loading1 = this.showLoading("Obrada slike...");
    try {
      const processed = await processAvatarImage(file, 256, "#00e5ff", 8);
      if (!this.scene.isActive()) return;

      this.currentProcessed = processed;

      const key = "avatar_preview";
      if (this.textures.exists(key)) this.textures.remove(key);
      this.textures.addCanvas(key, processed.canvas);

      const safeZone = this.metrics.safeZone;
      const avatarRadius = 110 * this.metrics.uiScale;
      const avatarCenterY = safeZone.centerY - 50 * this.metrics.uiScale;

      const avatarDefault = this.children.getByName(
        "avatarDefault",
      ) as Phaser.GameObjects.Image;
      if (avatarDefault) avatarDefault.setVisible(false);

      const oldImg = this.children.getByName("avatarPreviewImg");
      if (oldImg) oldImg.destroy();

      const img = this.add
        .image(safeZone.centerX, avatarCenterY, key)
        .setDisplaySize(avatarRadius * 2, avatarRadius * 2)
        .setName("avatarPreviewImg");
      this.addToGroup(SettingsState.MAIN, img);

      this.addDeleteAvatarBtn(safeZone.centerX, avatarCenterY, avatarRadius);

      const loading = this.showLoading("Upload...");
      try {
        const result = await uploadAvatar(this.currentProcessed.blob);
        if (!this.scene.isActive()) return;

        if (result) {
          localStorage.setItem("remi.avatarUrl", result.avatarUrl);
          this.showMessage("Avatar sačuvan");
        } else {
          this.showMessage("Greška pri čuvanju");
        }
      } catch {
        this.showMessage("Greška pri uploadu");
      } finally {
        loading?.destroy();
      }
    } catch (e) {
      this.showMessage("Greška pri obradi slike");
    } finally {
      loading1?.destroy();
    }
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
    const smallBtnWidth = Math.round(300 * this.metrics.uiScale);
    const smallBtnHeight = Math.round(50 * this.metrics.uiScale);

    this.backButton = UIHelpers.createButton(
      this,
      safeZone.left + smallBtnWidth,
      safeZone.top + smallBtnHeight * 2,
      "← Nazad",
      CONFIG.colors.buttons.back,
      smallBtnWidth,
      smallBtnHeight,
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
    const leftX = safeZone.left + safeZone.width * 0.3;
    const labelY = safeZone.top + safeZone.height * 0.25;

    const profileLabel = this.createLabel(leftX, labelY, "Profil");
    this.addToGroup(group, profileLabel);

    const user = await fetchCurrentUser();
    const avatarUrl =
      user?.avatarUrl || localStorage.getItem("remi.avatarUrl") || undefined;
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

    const saveNameBtn = UIHelpers.createButton(
      this,
      leftX,
      labelY + 110 * this.metrics.uiScale,
      "💾 Sačuvaj",
      CONFIG.colors.buttons.start,
      Math.round(300 * this.metrics.uiScale),
      Math.round(50 * this.metrics.uiScale),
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

    // --- Avatar section ---
    const avatarRadius = 110 * this.metrics.uiScale;
    const avatarCenterY = safeZone.centerY - 50 * this.metrics.uiScale;

    // 1. Fill circle behind everything
    const avatarBg = this.add
      .circle(safeZone.centerX, avatarCenterY, avatarRadius, 0xd7dee3)
      .setName("avatarBg");
    this.addToGroup(group, avatarBg);

    generateHumanAvatarTexture(this);
    const avatarDefault = this.add
      .image(safeZone.centerX, avatarCenterY, "human_avatar")
      .setDisplaySize(avatarRadius * 2, avatarRadius * 2)
      .setName("avatarDefault");
    this.addToGroup(group, avatarDefault);

    // 3. Blue border on top (no fill)
    const avatarBorder = this.add
      .circle(safeZone.centerX, avatarCenterY, avatarRadius)
      .setStrokeStyle(4, 0x2196f3)
      .setName("avatarBorder");
    this.addToGroup(group, avatarBorder);

    // Load server avatar if available
    if (avatarUrl) {
      const key = "avatar_preview";
      // Don't re-download if we already have a non-server-loaded texture
      if (this.textures.exists(key) && !this.currentProcessed) {
        const defaultImg = this.children.getByName(
          "avatarDefault",
        ) as Phaser.GameObjects.Image;
        if (defaultImg) defaultImg.setVisible(false);
        const oldImg = this.children.getByName("avatarPreviewImg");
        if (oldImg) oldImg.destroy();
        const img = this.add
          .image(safeZone.centerX, avatarCenterY, key)
          .setDisplaySize(avatarRadius * 2, avatarRadius * 2)
          .setName("avatarPreviewImg");
        this.addToGroup(group, img);
        this.addDeleteAvatarBtn(safeZone.centerX, avatarCenterY, avatarRadius);
      } else {
        if (this.textures.exists(key)) this.textures.remove(key);
        const safeUrl = isValidAvatarUrl(avatarUrl);
        if (safeUrl) {
          this.load.image(key, safeUrl);
          this.load.once("complete", () => {
            if (!this.scene.isActive()) return;
            if (this.textures.exists(key)) {
              const defaultImg = this.children.getByName(
                "avatarDefault",
              ) as Phaser.GameObjects.Image;
              if (defaultImg) defaultImg.setVisible(false);

              const oldImg = this.children.getByName("avatarPreviewImg");
              if (oldImg) oldImg.destroy();

              const img = this.add
                .image(safeZone.centerX, avatarCenterY, key)
                .setDisplaySize(avatarRadius * 2, avatarRadius * 2)
                .setName("avatarPreviewImg");
              this.addToGroup(group, img);

              this.addDeleteAvatarBtn(
                safeZone.centerX,
                avatarCenterY,
                avatarRadius,
              );
            }
          });
        }
        if (!this.load.isLoading()) this.load.start();
      }
    }

    const chooseAvatarBtn = UIHelpers.createButton(
      this,
      safeZone.centerX,
      safeZone.centerY + 100,
      "📷 Odaberi sliku",
      "#2196F3",
      Math.round(200 * this.metrics.uiScale),
      Math.round(50 * this.metrics.uiScale),
    );
    this.addToGroup(group, chooseAvatarBtn);

    this.chooseAvatarBtn = chooseAvatarBtn;
    if (avatarUrl) {
      chooseAvatarBtn.setVisible(false);
    }

    chooseAvatarBtn.on("pointerup", () => this.avatarFileInput?.click());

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
    const logoutBtn = UIHelpers.createButton(
      this,
      leftX,
      statsY + 3.5 * 40 * this.metrics.uiScale + 20 * this.metrics.uiScale,
      "Odjavi se",
      COLORS.PRIMARY,
      Math.round(this.metrics.button.width * 0.6),
      Math.round(this.metrics.button.height * 0.6),
    );
    logoutBtn.on("pointerup", async () => {
      await signOut();
      this.scene.start(SCENE_KEYS.MENU);
    });
    this.addToGroup(group, logoutBtn);

    // --- Right panel: navigation buttons ---
    const rightX = safeZone.left + safeZone.width * 0.7;
    const layout = new VerticalLayout(
      rightX,
      safeZone.top + safeZone.height * 0.3,
      this.metrics.gap * 3,
      this.metrics.uiScale,
    );

    const histBtn = UIHelpers.createButton(
      this,
      layout.x,
      layout.nextY(),
      "📜 Istorija \n   mečeva",
      "#9C27B0",
      Math.round(200 * this.metrics.uiScale),
      Math.round(70 * this.metrics.uiScale),
    );
    histBtn.on("pointerup", () =>
      this.transitionTo(SettingsState.MATCH_HISTORY),
    );
    this.addToGroup(group, histBtn);

    const rankBtn = UIHelpers.createButton(
      this,
      layout.x,
      layout.nextY(),
      "🏆 Rang lista",
      "#FFD700",
      Math.round(200 * this.metrics.uiScale),
      Math.round(70 * this.metrics.uiScale),
    );
    rankBtn.on("pointerup", () => this.transitionTo(SettingsState.RANKINGS));
    this.addToGroup(group, rankBtn);

    const chatBtn = UIHelpers.createButton(
      this,
      layout.x,
      layout.nextY(),
      "💬 Tvoje \n    poruke",
      "#2196F3",
      Math.round(200 * this.metrics.uiScale),
      Math.round(70 * this.metrics.uiScale),
    );
    chatBtn.on("pointerup", () => this.transitionTo(SettingsState.CHAT_WHEEL));
    this.addToGroup(group, chatBtn);
  }

  private async handleSaveDisplayName(): Promise<void> {
    const input = document.getElementById(
      "displayNameInput",
    ) as HTMLInputElement;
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

    if (matches.length === 0) {
      const empty = this.add
        .text(safeZone.centerX, safeZone.centerY, "Nema odigranih mečeva.", {
          fontSize: font.fontSize,
          fontFamily: font.fontFamily,
          color: CONFIG.colors.text.primary,
        })
        .setOrigin(0.5);
      this.addToGroup(group, empty);
      return;
    }

    // Set layout measurements bound within your safeZone limits
    const width = Math.round(safeZone.width * 0.75);
    const height = Math.round(safeZone.height * 0.65);
    const yCenter = safeZone.top + safeZone.height * 0.55;

    // Build modern HTML matching your game styles with pure native scrolling
    const containerHtml = `
        <div style="
          width: ${width}px;
          height: ${height}px;
          overflow-y: auto;
          touch-action: pan-y;
          background: #16161c;
          border: 2px solid #9C27B0;
          border-radius: 12px;
          font-family: ${font.fontFamily};
          color: white;
          padding: 15px;
          box-sizing: border-box;
        ">
          <style>
            .match-card { background: #1f1f28; border-radius: 8px; padding: 12px; margin-bottom: 12px; border-left: 4px solid #9C27B0; }
            .match-header { font-weight: bold; font-size: 16px; border-bottom: 1px solid rgba(255,255,255,0.08); padding-bottom: 6px; margin-bottom: 8px; color: #b9bec9; }
            .participant-row { display: flex; justify-content: space-between; padding: 4px 0; font-size: 15px; color: #ffffff }
            .delta-plus { color: #4CAF50; font-weight: bold; }
            .match-score {
              color: #e0e0e0;
            }
            .delta-minus { color: #f44336; }
          </style>
          ${matches
            .map((m) => {
              const date = m.playedAt.slice(0, 10);
              const esc = (s: string) =>
                he.encode(s ?? "", { useNamedReferences: true });
              return `
              <div class="match-card">
                <div class="match-header">${date} | Pobjednik: ${esc(m.winnerDisplayName)} | Rundi: ${m.rounds}</div>
                ${m.participants
                  .map((p) => {
                    const deltaClass =
                      p.eloDelta != null && p.eloDelta > 0
                        ? "delta-plus"
                        : "delta-minus";
                    const deltaText =
                      p.eloDelta != null && p.eloDelta !== 0
                        ? `<span class="${deltaClass}">(${p.eloDelta > 0 ? "+" : ""}${p.eloDelta})</span>`
                        : "";
                    return `
                    <div class="participant-row">
                      <span>${p.position}. ${esc(p.displayName)}</span>
                      <span class="match-score">Score: ${p.finalScore} ${deltaText}</span>
                    </div>
                  `;
                  })
                  .join("")}
              </div>
            `;
            })
            .join("")}
        </div>
      `;

    // Render it directly as a DOM object over the canvas graph
    const domEl = this.add
      .dom(safeZone.centerX, yCenter)
      .createFromHTML(containerHtml);
    this.addToGroup(group, domEl);
  }

  // ==========================================================================
  // RANKINGS STATE
  // ==========================================================================

  private async buildRankings(): Promise<void> {
    const { safeZone } = this.metrics;
    const group = SettingsState.RANKINGS;

    const stored = localStorage.getItem("remi.rankingsMetric");
    this.rankingsMetric = stored === "elo" ? "elo" : "wins";
    const entries = await fetchLeaderboard(this.rankingsMetric);
    const font = this.getScaledFont(CONFIG.fonts.body, this.metrics);

    // Keep the canvas interaction buttons intact since they work well for tabs
    const toggleY = safeZone.top + safeZone.height * 0.13;
    const toggleGap = 200 * this.metrics.uiScale;
    const winsBtn = UIHelpers.createButton(
      this,
      safeZone.centerX - toggleGap,
      toggleY,
      "🏆 Pobjede",
      "#FFD700",
      Math.round(300 * this.metrics.uiScale),
      Math.round(50 * this.metrics.uiScale),
    );
    const eloBtn = UIHelpers.createButton(
      this,
      safeZone.centerX + toggleGap,
      toggleY,
      "⚡ Poeni",
      "#2196F3",
      Math.round(300 * this.metrics.uiScale),
      Math.round(50 * this.metrics.uiScale),
    );

    if (this.rankingsMetric === "wins") {
      eloBtn.setAlpha(0.5);
    } else {
      winsBtn.setAlpha(0.5);
    }

    winsBtn.on("pointerup", () => {
      if (this.rankingsMetric === "wins") return;
      this.rankingsMetric = "wins";
      localStorage.setItem("remi.rankingsMetric", "wins");
      this.transitionTo(SettingsState.RANKINGS);
    });
    eloBtn.on("pointerup", () => {
      if (this.rankingsMetric === "elo") return;
      this.rankingsMetric = "elo";
      localStorage.setItem("remi.rankingsMetric", "elo");
      this.transitionTo(SettingsState.RANKINGS);
    });
    this.addToGroup(group, winsBtn);
    this.addToGroup(group, eloBtn);

    // Set layout dimensions for the leaderboard box
    const width = Math.round(safeZone.width * 0.75);
    const height = Math.round(safeZone.height * 0.65);
    const yCenter = safeZone.top + safeZone.height * 0.55;

    // Generate responsive HTML Table layout with fixed headers
    const containerHtml = `
        <div style="
          width: ${width}px;
          height: ${height}px;
          overflow-y: auto;
          touch-action: pan-y;
          background: #16161c;
          border: 2px solid #FFD700;
          border-radius: 12px;
          font-family: ${font.fontFamily};
          color: white;
          padding: 10px;
          box-sizing: border-box;
        ">
          <style>
            .rank-table { width: 100%; border-collapse: collapse; text-align: left; font-size: 16px; }
            .rank-table th { padding: 12px 10px; border-bottom: 2px solid rgba(255,255,255,0.14); color: #FFD700; position: sticky; top: 0; background: #16161c; z-index: 2; }
            .rank-table td { padding: 10px; border-bottom: 1px solid rgba(255,255,255,0.08); color: #ffffff }
            .rank-table tr:nth-child(even) { background: #1f1f28; }
            .top-three { color: #FFD700; font-weight: bold; }
          </style>
          <table class="rank-table">
            <thead>
              <tr>
                <th>Pozicija</th>
                <th>Igrač</th>
                <th>${this.rankingsMetric === "elo" ? "Poeni (ELO)" : "Pobjede"}</th>
              </tr>
            </thead>
            <tbody>
              ${entries
                .map((e, i) => {
                  const value =
                    this.rankingsMetric === "elo" ? (e.elo ?? 1000) : e.wins;
                  const esc = (s: string) =>
                    he.encode(s ?? "", { useNamedReferences: true });
                  const rowClass = i < 3 ? 'class="top-three"' : "";
                  return `
                  <tr ${rowClass}>
                    <td>#${i + 1}</td>
                    <td>${esc(e.displayName)}</td>
                    <td>${value}</td>
                  </tr>
                `;
                })
                .join("")}
            </tbody>
          </table>
        </div>
      `;

    const domEl = this.add
      .dom(safeZone.centerX, yCenter)
      .createFromHTML(containerHtml);
    this.addToGroup(group, domEl);
  }

  // ==========================================================================
  // CHAT WHEEL STATE
  // ==========================================================================

  private async buildChatWheel(): Promise<void> {
    const { safeZone } = this.metrics;
    const group = SettingsState.CHAT_WHEEL;
    const saved = await fetchChatWheel();
    const defaults = ["Djes", "Ide li?", "LOL", "Mrs", "Botina", "GG"];
    const initial = saved.length === 6 ? saved : defaults;

    const yPos = safeZone.top + safeZone.height * 0.3;
    const spacing = 70 * this.metrics.uiScale;

    const cols = 3;
    const totalWidth = safeZone.width * 0.75;
    const gap = 20 * this.metrics.uiScale;
    const cellWidth = (totalWidth - (cols - 1) * gap) / cols;
    const cellHeight = 70 * this.metrics.uiScale;
    const gridStartX = safeZone.centerX - totalWidth / 2 + cellWidth / 2;

    for (let i = 0; i < 6; i++) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const x = gridStartX + col * (cellWidth + gap);
      const y = yPos + row * (cellHeight + gap);

      const input = this.createTextInput(
        x,
        y,
        `chatWheel${i}`,
        "",
        24,
        "#2196F3",
      );
      (input.node.querySelector("input") as HTMLInputElement).value =
        initial[i];
      // Set a narrower width via the customWidth option or by overriding style
      this.addToGroup(group, input);
    }

    const saveBtn = UIHelpers.createButton(
      this,
      safeZone.centerX,
      safeZone.bottom - safeZone.height * 0.3,
      "💾 Sačuvaj",
      CONFIG.colors.buttons.start,
      Math.round(300 * this.metrics.uiScale),
      Math.round(50 * this.metrics.uiScale),
    );
    saveBtn.on("pointerup", async () => {
      const messages: string[] = [];
      for (let i = 0; i < 6; i++) {
        const el = document.getElementById(`chatWheel${i}`) as HTMLInputElement;
        messages.push(el?.value ?? "");
      }
      const saved = await saveChatWheel(messages);
      if (saved.length === 6) {
        this.showMessage("Sačuvano");
      } else {
        this.showMessage("Greška pri čuvanju");
      }
    });
    this.addToGroup(group, saveBtn);
  }

  // ==========================================================================
  // UI COMPONENT FACTORIES (copied verbatim from lobby-scene.ts)
  // ==========================================================================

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
  private addDeleteAvatarBtn(
    centerX: number,
    centerY: number,
    radius: number,
  ): void {
    const existing = this.children.getByName("deleteAvatarBtn");
    if (existing) existing.destroy();

    const xBtn = this.add
      .text(
        centerX + radius - 10 * this.metrics.uiScale,
        centerY - radius + 10 * this.metrics.uiScale,
        "✕",
        {
          fontSize: `${30 * this.metrics.uiScale}px`,
          color: "#E74C3C",
          stroke: "#E74C3C",
          strokeThickness: 2,
        },
      )
      .setOrigin(0.5)
      .setName("deleteAvatarBtn")
      .setInteractive({ useHandCursor: true })
      .on("pointerup", async () => {
        const ok = await deleteAvatar();
        if (ok) {
          localStorage.removeItem("remi.avatarUrl");
          this.children.getByName("avatarPreviewImg")?.destroy();
          this.children.getByName("deleteAvatarBtn")?.destroy();
          const defaultImg = this.children.getByName(
            "avatarDefault",
          ) as Phaser.GameObjects.Image;
          if (defaultImg) defaultImg.setVisible(true);
          // re-show the "Choose" button (it was hidden by addDeleteAvatarBtn)
          if (this.chooseAvatarBtn) this.chooseAvatarBtn.setVisible(true);
          this.showMessage("Avatar obrisan");
        } else {
          this.showMessage("Greška pri brisanju");
        }
      });

    this.addToGroup(SettingsState.MAIN, xBtn);
    if (this.chooseAvatarBtn) this.chooseAvatarBtn.setVisible(false);
  }

  // ==========================================================================
  // MESSAGES & FEEDBACK
  // ==========================================================================

  private showMessage(
    text: string,
    duration: number = CONFIG.animation.messageFade,
  ): void {
    if (!this.scene.isActive()) return;
    if (!this.metrics?.safeZone) return;
    const messagesGroup = this.uiGroups.get("messages");
    if (!messagesGroup || !messagesGroup.active) return;

    // One message at a time: replace the previous label instead of stacking.
    if (this.floatingMessage) {
      this.tweens.killTweensOf(this.floatingMessage);
      this.floatingMessage.destroy();
      this.floatingMessage = null;
    }

    const fontConfig = this.getScaledFont(CONFIG.fonts.heading, this.metrics);
    const message = UIHelpers.showFloatingMessage(
      this,
      text,
      this.metrics.safeZone.centerX,
      this.metrics.safeZone.bottom - 45,
      {
        accent: COLORS.SUCCESS,
        fontSize: fontConfig.fontSize,
        maxWidth: Math.min(900, Math.round(this.metrics.safeZone.width * 0.85)),
        duration,
      },
    );

    this.addToGroup("messages", message);
    this.floatingMessage = message;
    message.once(Phaser.GameObjects.Events.DESTROY, () => {
      if (this.floatingMessage === message) this.floatingMessage = null;
    });
  }

  private showLoading(text: string): Phaser.GameObjects.Text {
    if (!this.metrics) return null!;
    const t = this.add
      .text(
        this.metrics.safeZone.centerX,
        this.metrics.safeZone.centerY,
        text,
        {
          fontSize: "24px",
          fontFamily: FONT_FAMILIES.heading,
          color: "#ffffff",
        },
      )
      .setOrigin(0.5)
      .setDepth(1001);
    return t;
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

    this.avatarFileInput?.remove();
    this.avatarFileInput = null;

    this.backButton = null;
    this.titleText = null;
    this.floatingMessage = null;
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
