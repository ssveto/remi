import { LayoutManager } from "../lib/layout-manager";
import Phaser from "phaser";
import { FONT_FAMILIES } from "../lib/fonts";
import { getActivePalette, hex, lighten } from "../lib/palette";
import {
  bilingualLines,
  detectInstallEnvironment,
  getInstallGuide,
  type InstallIcon,
} from "../lib/install-guide";

/** Inline SVG for each guide step icon, sized to sit next to the text. */
function installIconSvg(icon?: InstallIcon): string {
  const wrapper = (body: string, color: string) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="vertical-align: middle; margin: 0 6px 0 0; display: inline-block;">${body}</svg>`;

  switch (icon) {
    case "share":
      // Share: square with an arrow leaving the top.
      return wrapper(
        '<path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"></path><polyline points="16 6 12 2 8 6"></polyline><line x1="12" y1="2" x2="12" y2="15"></line>',
        "#2196F3",
      );
    case "add":
      // Add to Home Screen: plus inside a square.
      return wrapper(
        '<rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect><line x1="12" y1="8" x2="12" y2="16"></line><line x1="8" y1="12" x2="16" y2="12"></line>',
        "#ffffff",
      );
    case "menu":
      // Browser menu: three dots.
      return wrapper(
        '<circle cx="5" cy="12" r="1.6"></circle><circle cx="12" cy="12" r="1.6"></circle><circle cx="19" cy="12" r="1.6"></circle>',
        "#ffffff",
      );
    case "open-in-browser":
      // Open in browser: arrow leaving a frame.
      return wrapper(
        '<path d="M15 3h6v6"></path><path d="M10 14 21 3"></path><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path>',
        "#2196F3",
      );
    case "app":
      // Launch from home screen: rounded app glyph.
      return wrapper(
        '<rect x="4" y="4" width="16" height="16" rx="4"></rect><circle cx="12" cy="12" r="3"></circle>',
        "#4ade80",
      );
    default:
      return "";
  }
}

export class UIScene extends Phaser.Scene {
  private fullScreenButton!: Phaser.GameObjects.Container;
  private cornerArrow!: Phaser.GameObjects.Container;
  private fullscreenHint!: Phaser.GameObjects.Container;
  private orientationOverlay!: Phaser.GameObjects.Container;
  private orientationPhoneIcon!: Phaser.GameObjects.Container;
  /** Whether the scene was already raised for the current overlay visibility. */
  private overlaysRaised: boolean = false;
  private layoutManager!: LayoutManager;
  private boundResize!: () => void;
  private boundOrientationChange!: () => void;
  private isIOS: boolean = false;
  private isStandalone: boolean = false;

  /** Theme gold + a lighter hover variant, read live from the active palette. */
  private get gold(): number {
    return getActivePalette().gold;
  }
  private get goldLight(): number {
    return lighten(getActivePalette().gold, 0.2);
  }
  private get panel(): number {
    return getActivePalette().surface;
  }
  private get panelAlt(): number {
    return lighten(getActivePalette().surface, 0.06);
  }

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
      window.navigator.standalone === true ||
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
    // Raise the UI above the game once per visibility transition. Calling
    // bringToTop every frame churns the scene display list for no benefit.
    const shouldRaise = !!(
      this.orientationOverlay?.visible || this.fullscreenHint?.visible
    );
    if (shouldRaise && !this.overlaysRaised) {
      this.scene.bringToTop("UIScene");
    }
    this.overlaysRaised = shouldRaise;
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
    const buttonY = cornerY + metrics.safeZone.height * 0.2;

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
      const bg = this.fullscreenHint.getAt(0) as Phaser.GameObjects.Rectangle;
      const text = this.fullscreenHint.getAt(1) as Phaser.GameObjects.Text;
      if (bg && text) {
        bg.setSize(gameSize.width, gameSize.height);
        text.setPosition(gameSize.width / 2, gameSize.height / 2);
        text.setWordWrapWidth(gameSize.width * 0.8);
      }
    }

    // Update orientation overlay
    if (this.orientationOverlay) {
      const bg = this.orientationOverlay.getAt(
        0,
      ) as Phaser.GameObjects.Rectangle;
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
      label.style.letterSpacing = 1;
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
      label.setColor(hovered ? hex(this.goldLight) : "#ffffff");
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
          this.showInstallInstructions();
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
    g.fillStyle(this.gold, hovered ? 0.25 : 0.12);
    g.fillRoundedRect(
      -width / 2 - 4,
      -height / 2 - 4,
      width + 8,
      height + 8,
      radius + 4,
    );

    g.fillStyle(hovered ? this.panelAlt : this.panel, 0.92);
    g.fillRoundedRect(-width / 2, -height / 2, width, height, radius);

    g.lineStyle(2, hovered ? this.goldLight : this.gold, 1);
    g.strokeRoundedRect(-width / 2, -height / 2, width, height, radius);
  }

  private drawExpandIcon(g: Phaser.GameObjects.Graphics, size: number) {
    const half = size / 2;
    const arm = size * 0.45;
    g.clear();
    g.lineStyle(3, this.gold, 1);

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
    arrow.fillStyle(this.gold, 1);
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
    phone.fillStyle(this.panel, 1);
    phone.fillRoundedRect(-phoneW / 2, -phoneH / 2, phoneW, phoneH, radius);
    phone.lineStyle(4, this.gold, 1);
    phone.strokeRoundedRect(-phoneW / 2, -phoneH / 2, phoneW, phoneH, radius);

    // Screen
    phone.fillStyle(this.panelAlt, 1);
    phone.fillRoundedRect(
      -phoneW / 2 + 8,
      -phoneH / 2 + 14,
      phoneW - 16,
      phoneH - 28,
      6,
    );

    // Home indicator bar (also doubles as an "up" cue so the rotation reads clearly)
    phone.fillStyle(this.gold, 1);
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
      headX - 11,
      headY - 3,
      headX + 3,
      headY - 13,
      headX + 7,
      headY + 6,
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

  private showInstallInstructions(): void {
    const { width, height } = this.scale.gameSize;

    // Pick the steps that match this exact browser/device/iOS version.
    const env = detectInstallEnvironment({
      userAgent: navigator.userAgent,
      maxTouchPoints: navigator.maxTouchPoints,
      standalone: (navigator as { standalone?: boolean }).standalone,
      displayModeStandalone: window.matchMedia("(display-mode: standalone)")
        .matches,
    });
    const guide = getInstallGuide(env);

    // Croatian line first, English line underneath, for every string.
    const [titleHr, titleEn] = bilingualLines(guide.title);
    const [introHr, introEn] = bilingualLines(guide.intro);

    const stepItems = guide.steps
      .map((step) => {
        const [hr, en] = bilingualLines(step.text);
        return `
            <li style="margin-bottom: 18px;">
              ${installIconSvg(step.icon)}
              <span style="display: block; color: #ffffff;">${hr}</span>
              <span style="display: block; color: #9aa3b2; font-size: 0.85em; margin-top: 2px;">${en}</span>
            </li>`;
      })
      .join("");

    let noteHtml = "";
    if (guide.note) {
      const [hr, en] = bilingualLines(guide.note);
      noteHtml = `
          <p style="font-size: 16px; color: #f0b429; line-height: 1.4; margin: 0 0 24px;">
            ${hr}<br><span style="color: #c9a227;">${en}</span>
          </p>`;
    }

    // Only the flows that must switch to Safari need the copy-the-URL helper;
    // browsers with their own Add to Home Screen don't.
    const showCopyLink =
      guide.kind === "ios-in-app" || guide.kind === "ios-open-in-safari";
    const copyHtml = showCopyLink
      ? `
          <button id="copy-ios-link" style="
            background: transparent;
            color: #2196F3;
            border: 2px solid #2196F3;
            padding: 12px 24px;
            border-radius: 8px;
            cursor: pointer;
            font-weight: bold;
            font-size: 18px;
            margin-bottom: 16px;
            width: 100%;
          ">
            Kopiraj link / Copy link
          </button>`
      : "";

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
          background: #1f1f28;
          border: 3px solid #2196F3;
          border-radius: 16px;
          padding: 36px;
          width: 90%;
          max-width: 580px;
          max-height: 88%;
          overflow-y: auto;
          color: #ffffff;
          box-sizing: border-box;
          text-align: center;
          box-shadow: 0 12px 36px rgba(0,0,0,0.5);
        ">
          <h3 style="color: #2196F3; margin-top: 0; font-size: 32px; font-weight: bold;">
            ${titleHr}
          </h3>
          <p style="font-size: 17px; color: #9aa3b2; margin: -12px 0 20px;">${titleEn}</p>
          <p style="font-size: 20px; color: #c7ccd6; line-height: 1.4; margin-bottom: 8px;">
            ${introHr}
          </p>
          <p style="font-size: 15px; color: #8b93a1; line-height: 1.4; margin-bottom: 26px;">
            ${introEn}
          </p>

          <ol style="text-align: left; font-size: 17px; line-height: 1.5; color: #ffffff; padding-left: 28px; margin-bottom: 26px;">
            ${stepItems}
          </ol>

          ${noteHtml}
          ${copyHtml}

          <button id="close-ios-instructions" style="
            background: #2196F3;
            color: white;
            border: none;
            padding: 16px 36px;
            border-radius: 8px;
            cursor: pointer;
            font-weight: bold;
            font-size: 22px;
            transition: background 0.2s;
            width: 100%;
          ">
            Zatvori / Close
          </button>
        </div>
      </div>
    `;

    // Render the instruction container overlay precisely centered on screen
    const domInstructions = this.add
      .dom(0, 0)
      .createFromHTML(htmlContent)
      .setOrigin(0, 0);

    // Wire up the overlay's buttons; the overlay is removed on close.
    domInstructions.addListener("click");
    domInstructions.on("click", (event: Event) => {
      const target = event.target as HTMLElement;

      if (target.id === "close-ios-instructions") {
        domInstructions.destroy();
        return;
      }

      if (target.id === "copy-ios-link") {
        navigator.clipboard?.writeText(window.location.href).then(
          () => {
            target.textContent = "Kopirano! / Copied!";
          },
          () => {
            target.textContent = "Kopiraj ručno / Copy manually";
          },
        );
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
