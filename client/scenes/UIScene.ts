import { LayoutManager } from "../lib/layout-manager";
import Phaser from "phaser";
import { FONT_FAMILIES } from "../lib/fonts";

export class UIScene extends Phaser.Scene {
  private fullScreenText!: Phaser.GameObjects.Text;
  private orientationOverlay!: Phaser.GameObjects.Container;
  private layoutManager!: LayoutManager;
  private boundResize!: () => void;
  private boundOrientationChange!: () => void;
  private isIOS: boolean = false;
  private isStandalone: boolean = false;

  constructor() {
    super({ key: "UIScene" });
  }

  create() {
    this.layoutManager = new LayoutManager(this.scale.width, this.scale.height);
    this.createFullScreenButton();
    this.createOrientationOverlay();

    // 1. Future-proof iOS/iPadOS detection (Zero deprecated properties)
    this.isIOS =
      /iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (navigator.userAgent.includes("Macintosh") &&
        navigator.maxTouchPoints > 1);

    this.isStandalone =
      (window.navigator as any).standalone === true ||
      window.matchMedia("(display-mode: standalone)").matches;

    // Register events
    this.scale.on("resize", this.handleResize, this);
    this.scale.on("fullscreenchange", this.onFullscreenChange, this);
    this.boundResize = () => {
      setTimeout(() => {
        this.handleResize(this.scale.gameSize);
      }, 150);
    };
    window.addEventListener("resize", this.boundResize);

    // Also catch orientationchange for older devices
    this.boundOrientationChange = () => {
      setTimeout(() => {
        this.handleResize(this.scale.gameSize);
      }, 150);
    };
    window.addEventListener("orientationchange", this.boundOrientationChange);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, this.shutdown, this);
    // Initial checks
    this.handleResize(this.scale.gameSize);
  }

  update(): void {
    if (this.orientationOverlay?.visible) {
      this.scene.bringToTop("UIScene");
    }
  }

  private onFullscreenChange(): void {
    this.handleResize(this.scale.gameSize);
  }

  private handleResize(gameSize: Phaser.Structs.Size): void {
    if (!this.fullScreenText) return;
    const metrics = this.layoutManager.resize(gameSize.width, gameSize.height);

    const cornerX = metrics.safeZone.right;
    const cornerY = metrics.safeZone.top;

    if (this.scale.isFullscreen) {
      this.fullScreenText.setVisible(false);
    } else {
      this.fullScreenText
        .setPosition(cornerX - 50, cornerY + metrics.safeZone.height * 0.15)
        .setFontSize(30)
        .setDepth(100);
    }

    // Update orientation overlay
    if (this.orientationOverlay) {
      const bg = this.orientationOverlay.getAt(
        0,
      ) as Phaser.GameObjects.Rectangle;
      const text = this.orientationOverlay.getAt(1) as Phaser.GameObjects.Text;
      if (bg && text) {
        bg.setSize(gameSize.width, gameSize.height);
        text.setPosition(gameSize.width / 2, gameSize.height / 2);
      }
    }

    this.checkOrientation(gameSize);
  }

  private createFullScreenButton() {
    if (!this.layoutManager.getMetrics().isMobile) return;

    if (this.isStandalone) return;

    this.fullScreenText = this.add
      .text(0, 0, " >>[ Cijeli Ekran ]<<", {
        fontSize: "30px",
        fontFamily: FONT_FAMILIES.heading,
        color: "#ffffff",
        padding: { x: 10, y: 10 },
      })
      .setOrigin(1, 0)
      .setInteractive({ useHandCursor: true })
      .on("pointerover", () =>
        this.fullScreenText.setStyle({ color: "#ff0000" }),
      )
      .on("pointerout", () =>
        this.fullScreenText.setStyle({ color: "#ffffff" }),
      )
      .on("pointerup", () => {
        if (this.isIOS && !this.isStandalone) {
          this.showIOSInstallInstructions();
          return;
        }
        if (this.scale.isFullscreen) {
          this.scale.stopFullscreen();
        } else {
          this.scale.startFullscreen();
        }
      })
      .setVisible(false);
    this.tweens.add({
      targets: this.fullScreenText,
      scaleX: { from: 1, to: 1.4 },
      scaleY: { from: 1, to: 1.4 },
      duration: 800,
      yoyo: true,
      repeat: -1,
      ease: "Sine.easeInOut",
    });

  }

  private createOrientationOverlay() {
    const { width, height } = this.scale.gameSize;

    const bg = this.add
      .rectangle(0, 0, width, height, 0x000000, 0.9)
      .setOrigin(0);
    const text = this.add
      .text(width / 2, height / 2, "OKRENI UREDJAJ!", {
        fontSize: "32px",
        fontFamily: FONT_FAMILIES.heading,
        color: "#ffffff",
        align: "center",
      })
      .setOrigin(0.5);

    this.orientationOverlay = this.add.container(0, 0, [bg, text]);
    this.orientationOverlay.setInteractive(
      new Phaser.Geom.Rectangle(0, 0, width, height),
      Phaser.Geom.Rectangle.Contains,
    );
    this.orientationOverlay.setDepth(999);
    this.orientationOverlay.setVisible(false);
  }

  private checkOrientation(gameSize: Phaser.Structs.Size): void {
    const isPortrait = window.innerHeight > window.innerWidth;

    if (isPortrait) {
      this.orientationOverlay?.setVisible(true);
      this.scene.bringToTop("UIScene");
      this.fullScreenText?.setVisible(false);
      if (this.scene.isActive("GameScene")) {
        this.scene.pause("GameScene");
      }
    } else {
      this.orientationOverlay?.setVisible(false);
      if (!this.scale.isFullscreen && !this.isStandalone) {
        this.fullScreenText?.setVisible(true);
      }

      if (this.scene.isPaused("GameScene")) {
        this.scene.resume("GameScene");
      }
    }
  }

  private showIOSInstallInstructions(): void {
    const { width, height } = this.scale.gameSize;

    // Inline Safari Share SVG structure
    const safariShareSvg = `
      <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="#2196F3" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="vertical-align: middle; margin: 0 4px; display: inline-block;">
        <path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"></path>
        <polyline points="16 6 12 2 8 6"></polyline>
        <line x1="12" y1="2" x2="12" y2="15"></line>
      </svg>
    `;

    // Inline Add to Home Screen (Plus in a square) SVG structure
    const addToHomeSvg = `
      <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="#ffffff" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="vertical-align: middle; margin: 0 4px; display: inline-block;">
        <rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect>
        <line x1="12" y1="8" x2="12" y2="16"></line>
        <line x1="8" y1="12" x2="16" y2="12"></line>
      </svg>
    `;

    const htmlContent = `
      <div id="ios-instructions-mask" style="
        width: ${width}px;
        height: ${height}px;
        position: absolute;
        top: 0;
        left: 0;
        background: rgba(0, 0, 0, 0.85);
        backdrop-filter: blur(5px);
        display: flex;
        justify-content: center;
        align-items: center;
        z-index: 10000;
        font-family: Arial, sans-serif;
        box-sizing: border-box;
      ">
        <div style="
          background: #162230;
          border: 3px solid #2196F3;
          border-radius: 16px;
          padding: 40px;
          width: 90%;
          max-width: 580px;
          color: #ffffff;
          box-sizing: border-box;
          text-align: center;
          box-shadow: 0 12px 36px rgba(0,0,0,0.5);
        ">
          <h3 style="color: #2196F3; margin-top: 0; font-size: 38px; font-weight: bold;">
            Igraj preko cijelog ekrana
          </h3>
          <p style="font-size: 26px; color: #cccccc; line-height: 1.4; margin-bottom: 30px;">
            iOS ne podržava klasičan cijeli ekran u pretraživaču. Da igraš bez ometanja, pokreni igru kao aplikaciju:
          </p>

          <ol style="text-align: left; font-size: 15px; line-height: 1.6; color: #ffffff; padding-left: 35px; margin-bottom: 35px;">
            <li style="margin-bottom: 12px;">
              Pritisni dugme <strong>Share</strong> ${safariShareSvg} (na dnu ekrana ili na vrhu u Safariju).
            </li>
            <li style="margin-bottom: 20px;">
              Izaberi opciju <strong>"Add to Home Screen"</strong> ${addToHomeSvg} (Dodaj na početni ekran).
            </li>
            <li>
              Pokreni <strong>remi</strong> direktno sa početnog ekrana tvog telefona!
            </li>
          </ol>

          <button id="close-ios-instructions" style="
            background: #2196F3;
            color: white;
            border: none;
            padding: 18px 36px;
            border-radius: 8px;
            cursor: pointer;
            font-weight: bold;
            font-size: 28px;
            transition: background 0.2s;
            width: 100%;
          ">
            Zatvori
          </button>
        </div>
      </div>
    `;

    // Render the instruction container overlay precisely centered on screen
    const domInstructions = this.add.dom(0, 0)
        .createFromHTML(htmlContent)
        .setOrigin(0, 0);

    // Wire up the close button listener to remove the DOM element on exit
    domInstructions.addListener('click'); //[cite: 1]
    domInstructions.on('click', (event: Event) => { //[cite: 1]
      if ((event.target as HTMLElement).id === 'close-ios-instructions') {
        domInstructions.destroy(); //[cite: 1]
      }
    });
  }

  shutdown(): void {
    // Remove all listeners
    this.scale.off("resize", this.handleResize, this);
    this.scale.off("fullscreenchange", this.onFullscreenChange, this);
    window.removeEventListener("resize", this.boundResize);
    window.removeEventListener(
      "orientationchange",
      this.boundOrientationChange,
    );
    // Destroy custom objects
    if (this.orientationOverlay) this.orientationOverlay.destroy();
  }
}
