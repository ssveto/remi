import { LayoutManager } from "../lib/layout-manager";
import Phaser from "phaser";
import { FONT_FAMILIES } from "../lib/fonts";

export class UIScene extends Phaser.Scene {
  private fullScreenButton!: Phaser.GameObjects.Container;
  private cornerArrow!: Phaser.GameObjects.Container;
  private fullscreenHint!: Phaser.GameObjects.Container;
  private orientationOverlay!: Phaser.GameObjects.Container;
  private orientationPhoneIcon!: Phaser.GameObjects.Container;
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

    // 1. Future-proof iOS/iPadOS detection (Zero deprecated properties)
    this.isIOS =
      /iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (navigator.userAgent.includes("Macintosh") &&
        navigator.maxTouchPoints > 1);

    this.isStandalone =
      (window.navigator as any).standalone === true ||
      window.matchMedia("(display-mode: standalone)").matches;

    this.createFullScreenButton();
    this.createOrientationOverlay();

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
    if (this.orientationOverlay?.visible || this.fullscreenHint?.visible) {
      this.scene.bringToTop("UIScene");
    }
  }

  private onFullscreenChange(): void {
    this.handleResize(this.scale.gameSize);
  }

  private handleResize(gameSize: Phaser.Structs.Size): void {
    if (!this.fullScreenButton) return;
    const metrics = this.layoutManager.resize(gameSize.width, gameSize.height);

    const cornerX = metrics.safeZone.right;
    const cornerY = metrics.safeZone.top;

    const buttonX = cornerX - 50;
    const buttonY = cornerY + metrics.safeZone.height * 0.20;

    this.checkOrientation(gameSize);
    if (this.scale.isFullscreen) {
      this.fullScreenButton.setVisible(false);
      this.cornerArrow?.setVisible(false);
      this.fullscreenHint?.setVisible(false);
    } else {
      // Container is centered on itself, so offset by half its size to
      // keep the same top-right anchor point the old text object used
      const btnWidth = this.fullScreenButton.width;
      const btnHeight = this.fullScreenButton.height;
      this.fullScreenButton
        .setPosition(buttonX - btnWidth / 2, buttonY + btnHeight / 2)
        .setDepth(100);

      const bounds = this.fullScreenButton.getBounds();

      if (this.cornerArrow) {
        const arrowX = bounds.centerX - 250;
        const arrowY = bounds.centerY + 100;
        const angle = Phaser.Math.Angle.Between(
          arrowX,
          arrowY,
          bounds.centerX,
          bounds.centerY,
        );
        this.cornerArrow.setPosition(arrowX, arrowY).setRotation(angle);
      }
    }

    // Update the fullscreen hint overlay to cover the current screen size
    if (this.fullscreenHint) {
      const bg = this.fullscreenHint.getAt(
        0,
      ) as Phaser.GameObjects.Rectangle;
      const text = this.fullscreenHint.getAt(
        1,
      ) as Phaser.GameObjects.Text;
      if (bg && text) {
        bg.setSize(gameSize.width, gameSize.height);
        text.setPosition(gameSize.width / 2, gameSize.height / 2);
        text.setWordWrapWidth(gameSize.width * 0.8);
      }
    }

    // Update orientation overlay
    if (this.orientationOverlay) {
      const bg = this.orientationOverlay.getAt(0) as Phaser.GameObjects.Rectangle;
      const text = this.orientationOverlay.getAt(2) as Phaser.GameObjects.Text;
      if (bg && text) {
        bg.setSize(gameSize.width, gameSize.height);
        this.orientationPhoneIcon?.setPosition(
          gameSize.width / 2,
          gameSize.height / 2 - 90,
        );
        text.setPosition(gameSize.width / 2, gameSize.height / 2 + 90);
      }
    }

    this.checkOrientation(gameSize);
  }

  private createFullScreenButton() {
    if (!this.layoutManager.getMetrics().isMobile) return;

    if (this.isStandalone) return;

    const label = this.add
      .text(0, 0, "CIJELI EKRAN", {
        fontSize: "30px",
        fontFamily: FONT_FAMILIES.heading,
        color: "#ffffff",
        fontStyle: "bold",
      })
      .setOrigin(0, 0.5)
      .setShadow(0, 2, "#000000", 3, true, true);

    if ("letterSpacing" in label.style) {
      (label.style as any).letterSpacing = 1;
      label.updateText();
    }

    const iconSize = 30;
    const paddingX = 30;
    const paddingY = 18;
    const gap = 14;

    const btnWidth = iconSize + gap + label.width + paddingX * 2;
    const btnHeight = Math.max(iconSize, label.height) + paddingY * 2;

    const bg = this.add.graphics();
    const icon = this.add.graphics();
    this.drawExpandIcon(icon, iconSize);

    icon.setPosition(-btnWidth / 2 + paddingX + iconSize / 2, 0);
    label.setPosition(-btnWidth / 2 + paddingX + iconSize + gap, 0);

    const setButtonHovered = (hovered: boolean) => {
      this.drawFullScreenButtonBg(bg, btnWidth, btnHeight, hovered);
      label.setColor(hovered ? "#ffe66d" : "#ffffff");
    };
    setButtonHovered(false);

    this.fullScreenButton = this.add.container(0, 0, [bg, icon, label]);
    this.fullScreenButton.setSize(btnWidth, btnHeight);
    this.fullScreenButton.setInteractive({ useHandCursor: true });

    // Gentle breathing pulse — noticeable without feeling gimmicky
    const breathingTween = this.tweens.add({
      targets: this.fullScreenButton,
      scaleX: { from: 1, to: 1.06 },
      scaleY: { from: 1, to: 1.06 },
      duration: 900,
      yoyo: true,
      repeat: -1,
      ease: "Sine.easeInOut",
    });

    const resetPress = () => {
      this.tweens.add({
        targets: this.fullScreenButton,
        scaleX: 1,
        scaleY: 1,
        duration: 120,
        ease: "Quad.easeOut",
        onComplete: () => breathingTween.resume(),
      });
    };

    this.fullScreenButton
      .on("pointerover", () => setButtonHovered(true))
      .on("pointerout", () => {
        setButtonHovered(false);
        resetPress();
      })
      .on("pointerdown", () => {
        breathingTween.pause();
        this.tweens.add({
          targets: this.fullScreenButton,
          scaleX: 0.95,
          scaleY: 0.95,
          duration: 80,
          ease: "Quad.easeOut",
        });
      })
      .on("pointerup", () => {
        resetPress();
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

    this.createCornerArrow();
    this.createFullscreenHint();
  }

  private drawFullScreenButtonBg(
    g: Phaser.GameObjects.Graphics,
    width: number,
    height: number,
    hovered: boolean,
  ) {
    const radius = 14;
    g.clear();

    // Soft gold glow behind the panel, same accent used by the arrow/hint
    g.fillStyle(0xffd93d, hovered ? 0.25 : 0.12);
    g.fillRoundedRect(
      -width / 2 - 4,
      -height / 2 - 4,
      width + 8,
      height + 8,
      radius + 4,
    );

    g.fillStyle(hovered ? 0x1c2f3f : 0x0f1b26, 0.92);
    g.fillRoundedRect(-width / 2, -height / 2, width, height, radius);

    g.lineStyle(2, hovered ? 0xffe66d : 0xffd93d, 1);
    g.strokeRoundedRect(-width / 2, -height / 2, width, height, radius);
  }

  private drawExpandIcon(g: Phaser.GameObjects.Graphics, size: number) {
    const half = size / 2;
    const arm = size * 0.45;
    g.clear();
    g.lineStyle(3, 0xffd93d, 1);

    const corners: [number, number, number, number, number, number][] = [
      [-half + arm, -half, -half, -half, -half, -half + arm],
      [half - arm, -half, half, -half, half, -half + arm],
      [-half + arm, half, -half, half, -half, half - arm],
      [half - arm, half, half, half, half, half - arm],
    ];

    for (const [x1, y1, x2, y2, x3, y3] of corners) {
      g.beginPath();
      g.moveTo(x1, y1);
      g.lineTo(x2, y2);
      g.lineTo(x3, y3);
      g.strokePath();
    }
  }

  private createFullscreenHint() {
    const { width, height } = this.scale.gameSize;

    const bg = this.add
      .rectangle(0, 0, width, height, 0x000000, 0.8)
      .setOrigin(0);
    const text = this.add
      .text(
        width / 2,
        height / 2,
        "Pritisni dugme CIJELI EKRAN u gornjem desnom uglu",
        {
          fontSize: "50px",
          fontFamily: FONT_FAMILIES.heading,
          color: "#ffffff",
          align: "center",
          wordWrap: { width: width * 0.8 },
        },
      )
      .setOrigin(0.5);

    this.fullscreenHint = this.add.container(0, 0, [bg, text]);
    // Sits below both the button and the arrow so they read on top of it
    this.fullscreenHint.setDepth(90);
    this.fullscreenHint.setVisible(false);
  }

  private createCornerArrow() {
    // Arrow art, drawn pointing along +x from its own origin so that
    // rotating the parent container aims it at the fullscreen button.
    const arrow = this.add.graphics();

    // Soft glow pass behind the solid arrow for a bit of pop
    arrow.fillStyle(0xffffff, 0.3);
    arrow.fillRect(-60, -12, 82, 24);
    arrow.fillTriangle(18, -36, 18, 36, 75, 0);

    // Solid gold arrow on top
    arrow.fillStyle(0xffd93d, 1);
    arrow.fillRect(-52, -6, 75, 12);
    arrow.fillTriangle(22, -27, 22, 27, 67, 0);
    arrow.lineStyle(2, 0xffffff, 0.9);
    arrow.strokeTriangle(22, -27, 22, 27, 67, 0);

    this.cornerArrow = this.add.container(0, 0, [arrow]);
    this.cornerArrow.setDepth(99);
    this.cornerArrow.setVisible(false);
  }

  private createOrientationOverlay() {
    const { width, height } = this.scale.gameSize;

    const bg = this.add
      .rectangle(0, 0, width, height, 0x000000, 0.9)
      .setOrigin(0);

    this.orientationPhoneIcon = this.createRotatingPhoneIcon();
    this.orientationPhoneIcon.setPosition(width / 2, height / 2 - 90);

    const text = this.add
      .text(width / 2, height / 2 + 90, "OKRENI UREDJAJ!", {
        fontSize: "32px",
        fontFamily: FONT_FAMILIES.heading,
        color: "#ffffff",
        align: "center",
      })
      .setOrigin(0.5);

    this.orientationOverlay = this.add.container(0, 0, [
      bg,
      this.orientationPhoneIcon,
      text,
    ]);
    this.orientationOverlay.setInteractive(
      new Phaser.Geom.Rectangle(0, 0, width, height),
      Phaser.Geom.Rectangle.Contains,
    );
    this.orientationOverlay.setDepth(999);
    this.orientationOverlay.setVisible(false);
  }

  private createRotatingPhoneIcon(): Phaser.GameObjects.Container {
    const phoneW = 60;
    const phoneH = 110;
    const radius = 12;

    // The phone body — this is the piece that actually rotates
    const phone = this.add.graphics();
    phone.fillStyle(0x0f1b26, 1);
    phone.fillRoundedRect(-phoneW / 2, -phoneH / 2, phoneW, phoneH, radius);
    phone.lineStyle(4, 0xffd93d, 1);
    phone.strokeRoundedRect(-phoneW / 2, -phoneH / 2, phoneW, phoneH, radius);

    // Screen
    phone.fillStyle(0x1c2f3f, 1);
    phone.fillRoundedRect(
      -phoneW / 2 + 8,
      -phoneH / 2 + 14,
      phoneW - 16,
      phoneH - 28,
      6,
    );

    // Home indicator bar (also doubles as an "up" cue so the rotation reads clearly)
    phone.fillStyle(0xffd93d, 1);
    phone.fillRoundedRect(-10, phoneH / 2 - 8, 20, 4, 2);

    // Curved arrow behind it — hints at *which way* to rotate, stays static
    const arrow = this.add.graphics();
    const arcRadius = 78;
    arrow.lineStyle(4, 0xffffff, 0.8);
    arrow.beginPath();
    arrow.arc(
      0,
      0,
      arcRadius,
      Phaser.Math.DegToRad(-150),
      Phaser.Math.DegToRad(30),
      false,
    );
    arrow.strokePath();

    const headAngle = Phaser.Math.DegToRad(30);
    const headX = Math.cos(headAngle) * arcRadius;
    const headY = Math.sin(headAngle) * arcRadius;
    arrow.fillStyle(0xffffff, 0.8);
    arrow.fillTriangle(
      headX - 11, headY - 3,
      headX + 3, headY - 13,
      headX + 7, headY + 6,
    );

    const container = this.add.container(0, 0, [arrow, phone]);

    // Rotate the phone from portrait -> landscape and back, with a brief
    // hold in each state so it reads as "this is the before/after", not just spin
    this.tweens.add({
      targets: phone,
      rotation: { from: 0, to: -Math.PI / 2 },
      duration: 650,
      ease: "Cubic.easeInOut",
      yoyo: true,
      hold: 550,
      repeatDelay: 350,
      repeat: -1,
    });

    return container;
  }

  private checkOrientation(gameSize: Phaser.Structs.Size): void {
    const isPortrait = window.innerHeight > window.innerWidth;

    if (isPortrait) {
      this.orientationOverlay?.setVisible(true);
      this.scene.bringToTop("UIScene");
      this.fullScreenButton?.setVisible(false);
      this.cornerArrow?.setVisible(false);
      this.fullscreenHint?.setVisible(false);
      if (this.scene.isActive("GameScene")) {
        this.scene.pause("GameScene");
      }
    } else {
      this.orientationOverlay?.setVisible(false);
      if (!this.scale.isFullscreen && !this.isStandalone) {
        this.fullScreenButton?.setVisible(true);
        this.cornerArrow?.setVisible(true);
        this.fullscreenHint?.setVisible(true);
        this.scene.bringToTop("UIScene");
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
    if (this.cornerArrow) this.cornerArrow.destroy();
    if (this.fullscreenHint) this.fullscreenHint.destroy();
  }
}
