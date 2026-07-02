// client/scenes/menu-scene.ts
import * as Phaser from "phaser";
import { SCENE_KEYS } from "./common";
import { NetworkManager } from "../lib/network-manager";
import { LayoutManager, LayoutMetrics } from "../lib/layout-manager";
import { FONT_FAMILIES } from "../lib/fonts";

/**
 * Main menu scene - Choose between single player and multiplayer
 */
export class MenuScene extends Phaser.Scene {
  private networkManager: NetworkManager | null = null;
  private layoutManager!: LayoutManager;
  private titleText!: Phaser.GameObjects.Text;
  private subtitleText!: Phaser.GameObjects.Text;
  private singlePlayerBtn!: Phaser.GameObjects.Container;
  private multiplayerBtn!: Phaser.GameObjects.Container;
  private settingsBtn!: Phaser.GameObjects.Container;
  private versionText!: Phaser.GameObjects.Text;

  constructor() {
    super({ key: SCENE_KEYS.MENU });
  }

  create(): void {
    this.layoutManager = new LayoutManager(this.scale.width, this.scale.height);
    this.createUI(); // creates empty placeholders
    this.refreshUI(this.layoutManager.getMetrics());

    this.scene.launch("UIScene");

    this.events.once(Phaser.Scenes.Events.SHUTDOWN, this.shutdown, this);

    this.scale.on("resize", this.handleResize, this);
  }
  shutdown(): void {
    this.scale.off("resize", this.handleResize, this);
    if (this.networkManager) {
      this.networkManager.disconnect();
      this.networkManager = null;
    }
  }

  private createUI(): void {
    this.layoutManager = new LayoutManager(this.scale.width, this.scale.height);
    const m = this.layoutManager.getMetrics();
    // Title
    this.titleText = this.add
      .text(
        m.safeZone.centerX,
        m.safeZone.top + m.safeZone.height * 0.1,
        "REMI",
        {
          fontSize: `52px`,
          fontFamily: FONT_FAMILIES.heading,
          color: "#ffffff",
          fontStyle: "bold",
        },
      )
      .setOrigin(0.5);

    this.subtitleText = this.add
      .text(
        m.safeZone.centerX,
        m.safeZone.top + m.safeZone.height * 0.2,
        "Card Game",
        {
          fontSize: `22px`,
          fontFamily: FONT_FAMILIES.heading,
          color: "#cccccc",
        },
      )
      .setOrigin(0.5);

    // Single Player Button
    this.singlePlayerBtn = this.createButton(
      m.safeZone.centerX,
      m.safeZone.centerY * 0.4,
      "🎮 Solo",
      "#4CAF50",
    );

    // this.singlePlayerBtn.on("pointerup", () => {
    // this.startSinglePlayerSetup();
    // });
    this.singlePlayerBtn.disableInteractive();
    this.singlePlayerBtn.setAlpha(0.5);

    // Multiplayer Button
    this.multiplayerBtn = this.createButton(
      m.safeZone.centerX,
      m.safeZone.centerY * 0.55,
      "🌐 Online",
      "#2196F3",
    );

    this.multiplayerBtn.on("pointerup", () => {
      this.startMultiplayer();
    });

    // Settings Button (optional)
    this.settingsBtn = this.createButton(
      m.safeZone.centerX,
      m.safeZone.centerY * 0.7,
      "⚙️ Opcije",
      "#757575",
    ); // Removed manual scale arg to use dynamic scaling

    this.settingsBtn.on("pointerup", () => {
      this.showSettings();
    });
    // Version
    this.versionText = this.add
      .text(m.safeZone.right, m.safeZone.bottom - 40, "by Sveto", {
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

    // --- Title (position relative to safeZone) ---
    this.titleText
      .setPosition(safeZone.centerX, safeZone.top + safeZone.height * 0.3)
      .setFontSize(fontSize.large);

    // --- Subtitle ---
    this.subtitleText
      .setPosition(safeZone.centerX, safeZone.top + safeZone.height * 0.35)
      .setFontSize(fontSize.normal);

    // --- Buttons (vertical stack using gap) ---
    const buttonStartY = safeZone.centerY - gap;
    this.updateButton(
      this.singlePlayerBtn,
      safeZone.centerX,
      buttonStartY + gap * 1,
      button.width,
      button.height,
    );
    this.updateButton(
      this.multiplayerBtn,
      safeZone.centerX,
      buttonStartY + gap * 3,
      button.width,
      button.height,
    );
    this.updateButton(
      this.settingsBtn,
      safeZone.centerX,
      buttonStartY + gap * 5,
      button.width,
      button.height,
    );

    // --- Version text at bottom-right of safeZone ---
    this.versionText
      .setPosition(safeZone.right, safeZone.bottom - safeZone.height * 0.07)
      .setFontSize(fontSize.tiny);
  }

  private updateButton(
    btn: Phaser.GameObjects.Container,
    x: number,
    y: number,
    w: number,
    h: number,
  ): void {
    const bg = btn.getAt(0) as Phaser.GameObjects.Rectangle | undefined;
    const text = btn.getAt(1) as Phaser.GameObjects.Text | undefined;
    if (!bg || !text) {
      console.warn("Button children missing – skipping resize update");
      return;
    }
    bg.setSize(w, h);
    text.setFontSize(this.layoutManager.getMetrics().fontSize.normal);
    btn.setPosition(x, y);
    btn.setSize(w, h);
  }

  private createButton(
    x: number,
    y: number,
    text: string,
    color: string,
  ): Phaser.GameObjects.Container {
    const metrics = this.layoutManager.getMetrics();
    const w = metrics.button.width;
    const h = metrics.button.height;
    const container = this.add.container(x, y);
    // Background
    const bg = this.add.rectangle(
      0,
      0,
      metrics.button.width,
      metrics.button.height,
      0x000000,
      0.8,
    );
    bg.setStrokeStyle(3, parseInt(color.replace("#", "0x")));

    // Text
    const label = this.add
      .text(0, 0, text, {
        fontSize: `32px`,
        fontFamily: FONT_FAMILIES.heading,
        color: "#ffffff",
      })
      .setOrigin(0.5);

    container.add([bg, label]);
    container.setSize(metrics.button.width, metrics.button.height);
    container.setInteractive();

    // Hover effect
    container.on("pointerover", () => {
      bg.setFillStyle(parseInt(color.replace("#", "0x")), 0.3);
      this.tweens.add({
        targets: container,
        scaleX: 1.05,
        scaleY: 1.05,
        duration: 100,
        ease: "Power2",
      });
    });

    container.on("pointerout", () => {
      bg.setFillStyle(0x000000, 0.8);
      this.tweens.add({
        targets: container,
        scaleX: 1,
        scaleY: 1,
        duration: 100,
        ease: "Power2",
      });
    });

    return container;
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
    console.log("Settings clicked");

    const message = this.add
      .text(
        this.scale.width / 2,
        this.scale.height / 2,
        "Settings coming soon!",
        {
          fontSize: `32px`,
          fontFamily: FONT_FAMILIES.data,
          color: "#ffffff",
          backgroundColor: "#000000",
          padding: { x: 20, y: 10 },
        },
      )
      .setOrigin(0.5)
      .setDepth(1000);

    this.time.delayedCall(2000, () => {
      message.destroy();
    });
  }

  wake(): void {
    this.scale.on("resize", this.handleResize, this);
  }

  private ensureSceneRemoved(key: string): void {
    const existing = this.scene.get(key);
    if (existing) {
      this.scene.stop(key);
      this.scene.remove(key);
    }
  }
}
