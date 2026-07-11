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
  private isIOSStandalone: boolean = false;
  private colorCycleTimer?: Phaser.Time.TimerEvent;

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

    // 2. Check for standalone mode
    const isLegacyIOSStandalone = (window.navigator as any).standalone === true;
    const isModernIOSStandalone =
      window.matchMedia("(display-mode: standalone)").matches && this.isIOS;
    this.isIOSStandalone = isLegacyIOSStandalone || isModernIOSStandalone;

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
        .setPosition(cornerX - 70, cornerY + metrics.safeZone.height * 0.2)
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

    if (this.isIOS && this.isIOSStandalone) return;

    this.fullScreenText = this.add
      .text(0, 0, " >>[ Cijeli Ekran ]<<", {
        fontSize: "30px",
        fontFamily: FONT_FAMILIES.heading,
        color: "#FAFAFA",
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
        if (this.isIOS && !this.isIOSStandalone) {
          window.open(
            "https://support.apple.com/guide/iphone/open-as-web-app-iphea86e5236/ios",
            "_blank",
          );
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
    // Rainbow color cycle
    // Rainbow color cycle
    const rainbow = [
      "#ffffff",
        "#fcf5e3",
        "#f4c430",
        "#ff9e79",
        "#a3e5cd",
        "#e0b0ff",
        "#ffe5b4",
        "#c1f0a2",
        "#e6e6fa",
        "#ffd700"
    ];
    let colorIndex = 0;
    this.colorCycleTimer = this.time.addEvent({
      delay: 1500,
      loop: true,
      callback: () => {
        this.fullScreenText.setStyle({ color: rainbow[colorIndex % rainbow.length] });
        colorIndex++;
      },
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
      if (!this.scale.isFullscreen) {
        this.fullScreenText?.setVisible(true);
      }

      if (this.scene.isPaused("GameScene")) {
        this.scene.resume("GameScene");
      }
    }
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
    if (this.colorCycleTimer) this.colorCycleTimer.remove();
    // Destroy custom objects
    if (this.orientationOverlay) this.orientationOverlay.destroy();
  }
}
