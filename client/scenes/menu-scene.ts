// client/scenes/menu-scene.ts
import * as Phaser from "phaser";
import { SCENE_KEYS } from "./common";
import { NetworkManager } from "../lib/network-manager";
import { LayoutManager, LayoutMetrics } from "../lib/layout-manager";
import { FONT_FAMILIES } from "../lib/fonts";
import { signInWithGoogle, fetchCurrentUser } from "../lib/auth";
import { UIHelpers } from "../lib/ui-helpers";
import { generateHumanAvatarTexture } from "../lib/avatar-generator";
import { isValidAvatarUrl } from "../lib/utils";

/**
 * Main menu scene - Choose between single player and multiplayer
 */
export class MenuScene extends Phaser.Scene {
  private networkManager: NetworkManager | null = null;
  private layoutManager!: LayoutManager;
  private titleText!: Phaser.GameObjects.Text;
  private titleGlowText!: Phaser.GameObjects.Text;
  private subtitleText!: Phaser.GameObjects.Text;
  private subtitleUnderline!: Phaser.GameObjects.Rectangle;
  private singlePlayerBtn!: Phaser.GameObjects.Container;
  private multiplayerBtn!: Phaser.GameObjects.Container;
  private settingsBtn!: Phaser.GameObjects.Container;
  private versionText!: Phaser.GameObjects.Text;
  private googleButton!: Phaser.GameObjects.Container;
  private avatarBgCircle!: Phaser.GameObjects.Arc;
  private avatarDefaultImg!: Phaser.GameObjects.Image;
  private avatarBorderCircle!: Phaser.GameObjects.Arc;
  private avatarPreviewImg: Phaser.GameObjects.Image | null = null;
  private avatarDisplayNameText!: Phaser.GameObjects.Text;
  private avatarNameBg!: Phaser.GameObjects.Graphics;

  private avatarRadiusScaled: number = 0;
  private rulesBtn!: Phaser.GameObjects.Container;

  constructor() {
    super({ key: SCENE_KEYS.MENU });
  }

  create(): void {
    this.layoutManager = new LayoutManager(this.scale.width, this.scale.height);
    this.createUI(); // creates empty placeholders
    this.refreshUI(this.layoutManager.getMetrics());

    const animateEntry = (
      target: Phaser.GameObjects.Text | Phaser.GameObjects.Rectangle,
      delay: number,
      finalAlpha: number,
    ) => {
      target.setAlpha(0);
      const startY = target.y;
      target.y += 20;
      this.tweens.add({
        targets: target,
        alpha: finalAlpha,
        y: startY,
        duration: 500,
        delay,
        ease: "Back.easeOut",
      });
    };
    animateEntry(this.titleGlowText, 0, 0.3);
    animateEntry(this.titleText, 0, 1);
    animateEntry(this.subtitleText, 120, 1);
    animateEntry(this.subtitleUnderline, 240, 1);

    this.scene.launch("UIScene");
    const closeBtn = document.getElementById("rules-close-btn");
    if (closeBtn) {
      closeBtn.addEventListener("click", this.hideRulesOverlay.bind(this));
    }
    this.fetchUser();

    this.events.once(Phaser.Scenes.Events.SHUTDOWN, this.shutdown, this);

    this.scale.on("resize", this.handleResize, this);
  }
  shutdown(): void {
    this.scale.off("resize", this.handleResize, this);
    if (this.networkManager) {
      this.networkManager.disconnect();
      this.networkManager = null;
    }
    // Ensure overlay is hidden and input restored
    this.hideRulesOverlay();
    // Remove close button listener
    const closeBtn = document.getElementById("rules-close-btn");
    if (closeBtn) {
      closeBtn.removeEventListener("click", this.hideRulesOverlay.bind(this));
    }
  }

  private createUI(): void {
    this.layoutManager = new LayoutManager(this.scale.width, this.scale.height);
    const m = this.layoutManager.getMetrics();
    // Title
    this.titleGlowText = this.add
      .text(m.safeZone.centerX, m.safeZone.top, "REMI", {
        fontSize: `52px`,
        fontFamily: FONT_FAMILIES.heading,
        color: "#4caf50",
        fontStyle: "bold",
        letterSpacing: 8,
      })
      .setOrigin(0.5)
      .setAlpha(0.3)
      .setScale(1.15);

    this.titleText = this.add
      .text(m.safeZone.centerX, m.safeZone.top, "REMI", {
        fontSize: `52px`,
        fontFamily: FONT_FAMILIES.heading,
        color: "#ffffff",
        fontStyle: "bold",
        letterSpacing: 8,
      })
      .setOrigin(0.5)
      .setShadow(0, 4, "rgba(0,0,0,0.5)", 4, false, true);

    this.subtitleText = this.add
      .text(m.safeZone.centerX, m.safeZone.top + m.safeZone.height * 0.2, "Igra sa kartama", {
        fontSize: `22px`,
        fontFamily: FONT_FAMILIES.heading,
        color: "#FFC107",
        letterSpacing: 2,
      })
      .setOrigin(0.5)
      .setShadow(0, 2, "rgba(0,0,0,0.5)", 3, false, true);

    this.subtitleUnderline = this.add
      .rectangle(0, 0, 120, 3, 0x0f0f0f, 0.7)
      .setOrigin(0.5);
    // Call once to ensure the texture exists
    generateHumanAvatarTexture(this);

    // Background fill circle
    this.avatarBgCircle = this.add.circle(0, 0, 50, 0x444444)
      .setVisible(false);

    // Default human avatar image
    this.avatarDefaultImg = this.add.image(0, 0, "human_avatar")
      .setDisplaySize(120, 120)
      .setVisible(false);

    // Border on top
    this.avatarBorderCircle = this.add.circle(0, 0, 60)
      .setStrokeStyle(3, 0x2196F3)
      .setVisible(false);

    // Name below avatar
    this.avatarDisplayNameText = this.add.text(0, 0, "", {
      fontSize: "14px",
      fontFamily: FONT_FAMILIES.data,
      color: "#ffffff",

    }).setOrigin(0.5).setVisible(false).setDepth(500);

    this.avatarNameBg = this.add.graphics().setDepth(499);

    // Single Player Button
    this.singlePlayerBtn = UIHelpers.createButton(
      this,
      m.safeZone.centerX + m.safeZone.width * 0.1,
      m.safeZone.centerY * 0.4,
      "🎮 Solo",
      "#4CAF50",
      m.button.width,
      m.button.height,
    );

    this.singlePlayerBtn.on("pointerup", () => {
    this.startSinglePlayerSetup();
    });
    this.singlePlayerBtn.disableInteractive(true);
    this.singlePlayerBtn.setAlpha(0.5)


    // Multiplayer Button
    this.multiplayerBtn = UIHelpers.createButton(
      this,
      m.safeZone.centerX + m.safeZone.width * 0.1,
      m.safeZone.centerY * 0.55,
      "🌐 Online",
      "#2196F3",
      m.button.width,
      m.button.height,
    );

    this.multiplayerBtn.on("pointerup", () => {
      this.startMultiplayer();
    });

    // Settings Button (optional)
    this.settingsBtn = UIHelpers.createButton(
      this,
      m.safeZone.centerX + m.safeZone.width * 0.1,
      m.safeZone.centerY * 0.7,
      "⚙️ Nalog",
      "#9C27B0",
      m.button.width * 0.45,
      m.button.height,
    );

    this.settingsBtn.on("pointerup", () => {
      this.showSettings();
    });

    (this.settingsBtn as any).setDisabled(true);

    // Rules Button — left side
    this.rulesBtn = UIHelpers.createButton(
      this,
      m.safeZone.centerX - m.safeZone.width * 0.2,
      m.safeZone.centerY,
      "📖 Remi \n    pravila",
      "#FF9800",
      m.button.width * 0.45,
      m.button.height,
    );

    this.rulesBtn.on("pointerup", () => {
      this.showRulesOverlay();
    });


    this.googleButton = UIHelpers.createButton(
      this,
      m.safeZone.centerX - 100,
      m.safeZone.centerY,
      "Google",
      "#dd4b39",
      m.button.width / 2,
      m.button.height,
    );
    this.googleButton.on("pointerup", () => {
      signInWithGoogle();
    });

    // Version
    this.versionText = this.add
      .text(m.safeZone.right, m.safeZone.bottom - 40, "by ltsv", {
        fontSize: `12px`,
        fontFamily: FONT_FAMILIES.data,
        color: "#666666",
      })
      .setOrigin(1, 1);
  }

  private handleResize(gameSize: Phaser.Structs.Size): void {
    if (!this.scene.isActive()) return;
    if (gameSize.width <= 0 || gameSize.height <= 0) return;
    const metrics = this.layoutManager.resize(gameSize.width, gameSize.height);

    this.refreshUI(metrics);
  }

  private refreshUI(metrics: LayoutMetrics): void {
    const { safeZone, fontSize, button, gap, uiScale } = metrics;

    const titleY = safeZone.top + 220;
    const subtitleY = safeZone.top + 265;

    this.titleGlowText
      .setPosition(safeZone.centerX, titleY)
      .setFontSize(fontSize.large);

    this.titleText
      .setPosition(safeZone.centerX, titleY)
      .setFontSize(fontSize.large);

    this.subtitleText
      .setPosition(safeZone.centerX, subtitleY)
      .setFontSize(fontSize.normal);

    this.subtitleUnderline
      .setPosition(safeZone.centerX, subtitleY + Math.round(fontSize.normal / 2) + 10)
      .setSize(Math.round(this.subtitleText.width * 0.85), 3);

    const avatarRadius = 50 * uiScale;
    this.avatarRadiusScaled = avatarRadius;
    const avatarX = safeZone.centerX + safeZone.width * 0.15;
    const avatarY = safeZone.top + safeZone.height * 0.28;

    this.avatarBgCircle
      .setPosition(avatarX, avatarY)
      .setRadius(avatarRadius)
      .setVisible(this.avatarBgCircle.visible);
    this.avatarDefaultImg
      .setPosition(avatarX, avatarY)
      .setDisplaySize(avatarRadius * 2, avatarRadius * 2)
      .setVisible(this.avatarDefaultImg.visible);

    this.avatarBorderCircle
      .setPosition(avatarX, avatarY)
      .setRadius(avatarRadius)
      .setVisible(this.avatarBorderCircle.visible);

    this.avatarDisplayNameText
      .setPosition(avatarX, avatarY + avatarRadius * 0.7)
      .setFontSize(fontSize.tiny)
      .setVisible(this.avatarDisplayNameText.text !== "");

    // Reposition preview image if loaded
    if (this.avatarPreviewImg) {
      this.avatarPreviewImg
        .setPosition(avatarX, avatarY)
        .setDisplaySize(avatarRadius * 2, avatarRadius * 2);
    }

    // --- Buttons (vertical stack using gap) ---
    const buttonStartY = safeZone.centerY - gap * 2;

    this.singlePlayerBtn.setPosition(safeZone.centerX + safeZone.width * 0.1, buttonStartY + gap * 1)

    this.multiplayerBtn.setPosition(safeZone.centerX + safeZone.width * 0.1, buttonStartY + gap * 3)

    this.settingsBtn.setPosition(safeZone.centerX - safeZone.width * 0.1, buttonStartY + gap * 3)

    this.rulesBtn.setPosition(
      safeZone.centerX - safeZone.width * 0.1,
      buttonStartY + gap * 1,
    );

    this.googleButton.setPosition(safeZone.centerX, buttonStartY + gap * 5)
    this.redrawNameBg();
    // --- Version text at bottom-right of safeZone ---
    this.versionText
      .setPosition(safeZone.right, safeZone.bottom - safeZone.height * 0.07)
      .setFontSize(fontSize.tiny);
  }


  private async startSinglePlayerSetup(): Promise<void> {
    this.ensureSceneRemoved("SinglePlayerSetupScene");

    const { SinglePlayerSetupScene } =
      await import("./single-player-setup-scene");
    this.scene.add(SCENE_KEYS.SINGLE_PLAYER_SETUP, SinglePlayerSetupScene);

    this.scene.start(SCENE_KEYS.SINGLE_PLAYER_SETUP);
  }

  private async startMultiplayer(): Promise<void> {
    this.ensureSceneRemoved("LobbyScene");

    const { LobbyScene } = await import("./lobby-scene");
    this.scene.add(SCENE_KEYS.LOBBY, LobbyScene);
    console.log("Starting multiplayer mode");

    if (this.networkManager) {
      this.networkManager.disconnect();
      this.networkManager = null;
    }

    // Show loading message
    const loadingText = this.add
      .text(
        this.scale.width / 2,
        this.scale.height / 2,
        "Connecting to server...",
        {
          fontSize: `24px`,
          fontFamily: FONT_FAMILIES.data,
          color: "#ffffff",
        },
      )
      .setOrigin(0.5);

    // Initialize network manager
    this.networkManager = new NetworkManager();

    // Connect to server for host testing
    this.networkManager
      .connect("")
      .then(() => {
        console.log("Connected to server!");
        loadingText.destroy();

        const manager = this.networkManager;
        this.networkManager = null;

        this.scene.start(SCENE_KEYS.LOBBY, {
          networkManager: manager, // pass to lobby, alive and connected
        });
      })
      .catch((error) => {
        console.error("Failed to connect:", error);
        loadingText.setText("Connection failed!\nClick to retry");

        loadingText.setInteractive();
        loadingText.on("pointerup", () => {
          loadingText.destroy();
          this.startMultiplayer();
        });
      });
  }

  private showSettings(): void {
    this.ensureSceneRemoved(SCENE_KEYS.SETTINGS);
    import("./settings-scene").then(({ SettingsScene }) => {
      this.scene.add(SCENE_KEYS.SETTINGS, SettingsScene);
      this.scene.start(SCENE_KEYS.SETTINGS);
    });
  }

  private async fetchUser(): Promise<void> {
    const user = await fetchCurrentUser();
    if (user) {
      this.avatarDisplayNameText.setText(user.displayName).setVisible(true)
      this.redrawNameBg();
      // Show avatar container elements
      this.avatarBgCircle.setVisible(true);
      this.avatarDefaultImg.setVisible(true);
      this.avatarBorderCircle.setVisible(true);

      const avatarUrl = user.avatarUrl || localStorage.getItem("remi.avatarUrl") || undefined;
      this.settingsBtn.setInteractive();   // ← ensure interactive for re-entry

      this.settingsBtn.setAlpha(1);
      this.googleButton.setVisible(false);
      if (avatarUrl) {
        const key = "menu_avatar";
        if (this.textures.exists(key)) this.textures.remove(key);
        const safeUrl = isValidAvatarUrl(avatarUrl);
        if (!safeUrl) return;
        this.load.image(key, safeUrl)
        this.load.once("complete", () => {
          if (!this.scene.isActive()) return;
          if (this.textures.exists(key)) {
            this.avatarDefaultImg.setVisible(false);
            // Remove old preview if exists
            if (this.avatarPreviewImg) {
              this.avatarPreviewImg.destroy();
              this.avatarPreviewImg = null;
            }
            this.avatarPreviewImg = this.add.image(
              this.avatarDefaultImg.x,
              this.avatarDefaultImg.y,
              key,
            )
              .setDisplaySize(
                this.avatarDefaultImg.displayWidth,
                this.avatarDefaultImg.displayHeight,
              )
              .setName("menuAvatarPreviewImg")
              .setInteractive({ useHandCursor: true });
            this.avatarDefaultImg.on("pointerup", () => {
              this.showSettings();
            });

            this.avatarPreviewImg.on("pointerup", () => {
                this.showSettings();
              });
          }
        });
        this.children.bringToTop(this.avatarDisplayNameText);

        if (!this.load.isLoading()) this.load.start();
      }

    } else {
      this.avatarDisplayNameText.setVisible(false);
      this.avatarBgCircle.setVisible(false);
      this.avatarDefaultImg.setVisible(false);
      this.avatarBorderCircle.setVisible(false);
      if (this.avatarPreviewImg) {
        this.avatarPreviewImg.destroy();
        this.avatarPreviewImg = null;
      }
      this.settingsBtn.disableInteractive();   // ← same pattern as singlePlayerBtn line 100
      this.settingsBtn.setAlpha(0.5);
    }
  }

  private showRulesOverlay(): void {
    const overlay = document.getElementById("rules-overlay");
    if (!overlay) return;

    overlay.classList.remove("hidden");
    this.input.enabled = false;
  }

  private hideRulesOverlay(): void {
    const overlay = document.getElementById("rules-overlay");
    if (!overlay) return;

    overlay.classList.add("hidden");
    this.input.enabled = true;
  }

  wake(): void {
    this.scale.on("resize", this.handleResize, this);
  }

  private redrawNameBg(): void {
    const t = this.avatarDisplayNameText;
    this.avatarNameBg.clear();
    if (!t.visible || !t.text) return;
    t.updateText();
    this.avatarNameBg.fillStyle(0x000000, 0.7);
    this.avatarNameBg.fillRoundedRect(
        t.x - t.width / 2 - 4,   // left
        t.y - t.height / 2 + 2,  // top
        t.width + 8,             // width (4px padding each side)
        t.height - 2,            // height (2px padding top/bottom)
        6,                       // corner radius
    );
  }

  private ensureSceneRemoved(key: string): void {
    const existing = this.scene.get(key);
    if (existing) {
      this.scene.stop(key);
      this.scene.remove(key);
    }
  }
}
