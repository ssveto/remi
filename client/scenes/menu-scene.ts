// client/scenes/menu-scene.ts
import * as Phaser from "phaser";
import { SCENE_KEYS } from "./common";
import { NetworkManager } from "../lib/network-manager";
import { LayoutManager, LayoutMetrics } from "../lib/layout-manager";
import { FONT_FAMILIES } from "../lib/fonts";
import { signInWithGoogle, signInWithInstagram, fetchCurrentUser } from "../lib/auth";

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
  private instagramButton!: Phaser.GameObjects.Container;
  private googleButton!: Phaser.GameObjects.Container;
  private userDisplayNameText!: Phaser.GameObjects.Text;

  constructor() {
    super({ key: SCENE_KEYS.MENU });
  }

  create(): void {
    this.layoutManager = new LayoutManager(this.scale.width, this.scale.height);
    this.createUI(); // creates empty placeholders
    this.refreshUI(this.layoutManager.getMetrics());

    this.scene.launch("UIScene");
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
  }

  private createUI(): void {
    this.layoutManager = new LayoutManager(this.scale.width, this.scale.height);
    const m = this.layoutManager.getMetrics();
    // Title
    this.titleText = this.add
      .text(
        m.safeZone.centerX,
        m.safeZone.top,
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
        "Igra sa kartama",
        {
          fontSize: `22px`,
          fontFamily: FONT_FAMILIES.heading,
          color: "#cccccc",
        },
      )
      .setOrigin(0.5);
    this.userDisplayNameText = this.add
      .text(0, 0, "", {
        fontSize: `14px`,
        fontFamily: FONT_FAMILIES.data,
        color: "#ffffff",
      })
      .setOrigin(0, 0.5)
      .setVisible(false);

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
      "⚙️ Nalog",
      "#757575",
    ); // Removed manual scale arg to use dynamic scaling

    this.settingsBtn.on("pointerup", () => {
      this.showSettings();
    });

    this.settingsBtn.disableInteractive();
    this.settingsBtn.setAlpha(0.5);


    this.instagramButton = this.createButton(
      m.safeZone.centerX + 100,
      m.safeZone.centerY,
      "Insta",
      "#125688",  // Instagram brand blue
    );
    this.instagramButton.on("pointerup", () => {
      signInWithInstagram();
    });

    this.googleButton = this.createButton(
      m.safeZone.centerX - 100,
      m.safeZone.centerY,
      "G+",
      "#dd4b39",
    );
    this.googleButton.on("pointerup", () => {
      signInWithGoogle();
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

    const cornerX = metrics.safeZone.left;
    const cornerY = metrics.safeZone.top;

    // --- Title (position relative to safeZone) ---
    this.titleText
      .setPosition(safeZone.centerX, safeZone.top + safeZone.height * 0.2)
      .setFontSize(fontSize.large);

    // --- Subtitle ---
    this.subtitleText
      .setPosition(safeZone.centerX, safeZone.top + safeZone.height * 0.27)
      .setFontSize(fontSize.normal);

    this.userDisplayNameText
      .setPosition(cornerX, cornerY + safeZone.height * 0.2)
      .setFontSize(fontSize.tiny)
      .setVisible(this.userDisplayNameText.text !== "");

    // --- Buttons (vertical stack using gap) ---
    const buttonStartY = safeZone.centerY - gap * 3;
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
    this.updateButton(
      this.instagramButton,
      safeZone.centerX + 100,
      buttonStartY + gap * 6.8,
      button.width / 2,
      button.height,
    );
    this.updateButton(
      this.googleButton,
      safeZone.centerX - 100,
      buttonStartY + gap * 6.8,
      button.width / 2,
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
    if (btn.input) {
      btn.input.hitArea.setTo(0, 0, w, h);
    }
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
    this.ensureSceneRemoved(SCENE_KEYS.SETTINGS);
    import("./settings-scene").then(({ SettingsScene }) => {
      this.scene.add(SCENE_KEYS.SETTINGS, SettingsScene);
      this.scene.start(SCENE_KEYS.SETTINGS);
    });
  }

  private async fetchUser(): Promise<void> {
    const user = await fetchCurrentUser();
    if (user) {
      this.userDisplayNameText
        .setText(`\n${user.displayName}`)
        .setVisible(true);
      this.settingsBtn.setInteractive();   // ← ensure interactive for re-entry
      this.settingsBtn.setAlpha(1);
      this.googleButton.setVisible(false);
      this.instagramButton.setVisible(false);
    } else {
      this.userDisplayNameText.setVisible(false);
      this.settingsBtn.disableInteractive();   // ← same pattern as singlePlayerBtn line 100
      this.settingsBtn.setAlpha(0.5);
      // Also check which providers the server supports
      try {
        const res = await fetch("/api/auth/providers");
        const { providers } = await res.json();
        this.instagramButton.setVisible(providers.includes("instagram"));
        this.googleButton.setVisible(providers.includes("google"));
      } catch {
        this.instagramButton.setVisible(true);
        this.googleButton.setVisible(true);
      }
    }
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
