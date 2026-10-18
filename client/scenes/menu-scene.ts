// client/scenes/menu-scene.ts
import * as Phaser from "phaser";
import { SCENE_KEYS, refreshColors } from "./common";
import { NetworkManager } from "../lib/network-manager";
import { LayoutManager, LayoutMetrics } from "../lib/layout-manager";
import { FONT_FAMILIES } from "../lib/fonts";
import { signInWithGoogle, fetchCurrentUser } from "../lib/auth";
import { UIHelpers, type UIButtonContainer } from "../lib/ui-helpers";
import { generateHumanAvatarTexture } from "../lib/avatar-generator";
import { isValidAvatarUrl } from "../lib/utils";
import {
  createEyes,
  EYE_STYLES,
  pickRandomStyle,
  type EyeStyle,
} from "../lib/eyes";
import {
  createThemeBackground,
  type ThemeBackground,
} from "../lib/theme-background";
import { drawCrest } from "../lib/crest";
import { themeIdentity } from "../lib/theme-identity";
import { createFamiliar, type Familiar } from "../lib/familiar";
import {
  backgroundSwatchStops,
  ensureTheme,
  getActiveEyeId,
  getActivePalette,
  hex,
  lighten,
} from "../lib/palette";
import { createThemeMenu, type ThemeMenu } from "../lib/theme-menu";
import { isModuleEnabled } from "../lib/theme-modules";

/**
 * Main menu scene - Choose between single player and multiplayer
 */
export class MenuScene extends Phaser.Scene {
  private networkManager: NetworkManager | null = null;
  /** Stable bound handler for the DOM rules-modal close button. */
  private rulesCloseHandler?: () => void;
  private layoutManager!: LayoutManager;
  private titleText!: Phaser.GameObjects.Text;
  private subtitleText!: Phaser.GameObjects.Text;
  private subtitleUnderline!: Phaser.GameObjects.Rectangle;
  private singlePlayerBtn!: Phaser.GameObjects.Container;
  private multiplayerBtn!: Phaser.GameObjects.Container;
  private settingsBtn!: UIButtonContainer;
  private googleButton!: Phaser.GameObjects.Container;
  private avatarBgCircle!: Phaser.GameObjects.Arc;
  private avatarDefaultImg!: Phaser.GameObjects.Image;
  private avatarBorderCircle!: Phaser.GameObjects.Arc;
  private avatarPreviewImg: Phaser.GameObjects.Image | null = null;
  private avatarDisplayNameText!: Phaser.GameObjects.Text;
  private avatarNameBg!: Phaser.GameObjects.Graphics;

  private avatarRadiusScaled: number = 0;
  private rulesBtn!: Phaser.GameObjects.Container;
  /** Left-edge button that opens the theme popup (palette + modules + brightness). */
  private themeBtn!: UIButtonContainer;
  /** The theme popup itself (built lazily when opened). */
  private themeMenu!: ThemeMenu;
  /** Theme-button width, fixed at creation (like the buttons). */
  private sliderWidth = 0;

  // Face eyes — the title/subtitle read as hair + forehead, eyes sit below.
  private faceEyes!: Phaser.GameObjects.Container;
  /** The eye style paired with the active theme (its look matches the palette). */
  private eyeStyle!: EyeStyle;
  /** Base vertical half-extent of the chosen eye art (before uiScale). */
  private eyeHalfHeight = 43;

  /**
   * Decorative drifting wisp the face watches — a stand-in for the profile
   * icon / Google button, so the eyes feel alive without moving a click target.
   */
  private gazeOrb!: Phaser.GameObjects.Container;
  /** Point the orb drifts around (profile / Google spot), in world space. */
  private readonly gazeAnchor = { x: 0, y: 0 };
  /** Current + target offset of the orb relative to its anchor. */
  private readonly gazeOffset = { x: 0, y: 0 };
  private readonly gazeTarget = { x: 0, y: 0 };
  /** Time the orb next darts to a fresh resting spot. */
  private gazeNextAt = 0;
  /**
   * Last time the pointer moved — eyes follow the cursor while it's live, and
   * start out watching the orb (no cursor yet) rather than the (0,0) default.
   */
  private lastPointerMoveAt = Number.NEGATIVE_INFINITY;

  /** Shared themed backdrop (gradient + glow + twinkling stars). */
  private themeBg!: ThemeBackground;

  /** Faint emblem watermark behind the title/face, matching the active theme. */
  private themeWatermark?: Phaser.GameObjects.Graphics;

  /** Themed companion that keeps the face company (and mirrors its gaze). */
  private familiar?: Familiar;
  /** Crest drawn on the theme button; rebuilt live when the theme changes. */
  private themeCrest?: Phaser.GameObjects.Graphics;
  /** The theme button label's original x, so the crest offset never drifts. */
  private themeLabelBaseX: number | null = null;
  /** True while the theme button is hovered — the familiar perks up. */
  private themeHover = false;

  /** Drives whether the profile circle sits in the Google button's spot. */
  private isLoggedIn = false;

  constructor() {
    super({ key: SCENE_KEYS.MENU });
  }

  create(): void {
    this.layoutManager = new LayoutManager(this.scale.width, this.scale.height);
    // Adopt the session theme (random on first load, then whatever the theme
    // button last selected) and keep the flat COLORS tokens in sync.
    ensureTheme();
    refreshColors();
    this.eyeStyle =
      EYE_STYLES.find((e) => e.id === getActiveEyeId()) ?? pickRandomStyle();
    this.createBackground();
    this.createUI(); // creates empty placeholders
    this.refreshUI(this.layoutManager.getMetrics());

    const animateEntry = (
      target:
        | Phaser.GameObjects.Text
        | Phaser.GameObjects.Rectangle
        | Phaser.GameObjects.Container,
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
    animateEntry(this.titleText, 0, 1);
    animateEntry(this.subtitleText, 120, 1);
    animateEntry(this.subtitleUnderline, 240, 1);
    animateEntry(this.faceEyes, 320, 1);

    if (!this.scene.isActive("UIScene")) {
      this.scene.launch("UIScene");
    }
    const closeBtn = document.getElementById("rules-close-btn");
    if (closeBtn) {
      this.rulesCloseHandler = () => this.hideRulesOverlay();
      closeBtn.addEventListener("click", this.rulesCloseHandler);
    }
    this.fetchUser();

    // The eyes look at the cursor while it moves, then drift back to the orb.
    this.input.on(Phaser.Input.Events.POINTER_MOVE, () => {
      this.lastPointerMoveAt = this.time.now;
    });

    this.events.once(Phaser.Scenes.Events.SHUTDOWN, this.shutdown, this);

    this.scale.on("resize", this.handleResize, this);
  }
  shutdown(): void {
    this.scale.off("resize", this.handleResize, this);
    this.themeMenu?.destroy();
    if (this.networkManager) {
      this.networkManager.disconnect();
      this.networkManager = null;
    }
    // Ensure overlay is hidden and input restored
    this.hideRulesOverlay();
    // Remove close button listener
    const closeBtn = document.getElementById("rules-close-btn");
    if (closeBtn && this.rulesCloseHandler) {
      closeBtn.removeEventListener("click", this.rulesCloseHandler);
    }
    this.rulesCloseHandler = undefined;
  }

  private createBackground(): void {
    // The shared theme backdrop is used by every scene, so the whole game
    // reads as one place. `themeBg.resize` is driven from refreshUI. The
    // drifting mood is one of the toggleable theme modules.
    this.themeBg?.destroy();
    this.themeBg = createThemeBackground(this, {
      mood: isModuleEnabled("ambience") ? "auto" : false,
    });
  }

  /**
   * Rebuild the theme visuals that a palette or module change affects, live,
   * behind the open popup — backdrop (ambience), crest watermark + button
   * emblem, face eyes and companion — then re-apply the layout.
   */
  private rebuildThemeVisuals(): void {
    refreshColors();

    this.createBackground();

    this.themeWatermark?.destroy();
    this.themeWatermark = undefined;
    this.createThemeWatermark();

    this.attachThemeCrest();

    // A palette change can re-pick the paired eye style, so re-resolve it.
    this.eyeStyle =
      EYE_STYLES.find((e) => e.id === getActiveEyeId()) ?? pickRandomStyle();
    this.faceEyes.destroy();
    this.createFaceEyes();

    this.familiar?.destroy();
    this.familiar = undefined;
    this.createCompanion();

    this.refreshUI(this.layoutManager.getMetrics());
  }

  /**
   * Refresh the theme button's edge to the live backdrop colours. Called when
   * the brightness slider moves, so the gradient border (and its glow) brighten
   * with it.
   */
  private refreshThemeDisplay(): void {
    this.themeBtn.setBorderGradient?.(backgroundSwatchStops());
  }

  /** Paint the active theme's emblem as a faint, oversized backdrop watermark. */
  private createThemeWatermark(): void {
    if (!isModuleEnabled("crest")) return;
    const p = getActivePalette();
    const id = themeIdentity(p.id).crest;
    this.themeWatermark = this.add.graphics().setDepth(-6).setAlpha(0.06);
    drawCrest(this.themeWatermark, id, 460, {
      primary: p.primary,
      gold: p.gold,
    });
  }

  /**
   * Put the theme crest on the theme button, inline with its label. The button
   * is built text-only by UIHelpers, so we nudge the label right to make room
   * and add the emblem as a child.
   */
  private attachThemeCrest(): void {
    this.themeCrest?.destroy();
    this.themeCrest = undefined;

    const size = 26;
    const on = isModuleEnabled("crest");
    const label = this.themeBtn.label;
    if (label && this.themeLabelBaseX === null) this.themeLabelBaseX = label.x;
    if (label && this.themeLabelBaseX !== null) {
      label.setX(this.themeLabelBaseX + (on ? size * 0.85 : 0));
    }
    if (!on) return;

    const p = getActivePalette();
    const id = themeIdentity(p.id).crest;
    const g = this.add.graphics();
    drawCrest(g, id, size, { primary: p.primary, gold: p.gold });
    g.setPosition(-this.sliderWidth / 2 + 24, 0);
    this.themeBtn.add(g);
    this.themeCrest = g;
  }

  private createUI(): void {
    this.layoutManager = new LayoutManager(this.scale.width, this.scale.height);
    const m = this.layoutManager.getMetrics();
    const p = getActivePalette();
    // Title

    this.titleText = this.add
      .text(m.safeZone.centerX, m.safeZone.top, "REMI.ba", {
        fontSize: `52px`,
        fontFamily: FONT_FAMILIES.heading,
        color: hex(p.text),
        fontStyle: "bold",
        letterSpacing: 8,
      })
      .setOrigin(0.5)
      .setShadow(0, 4, "rgba(0,0,0,0.5)", 4, false, true);

    this.subtitleText = this.add
      .text(
        m.safeZone.centerX,
        m.safeZone.top + m.safeZone.height * 0.2,
        "Igra sa kartama",
        {
          fontSize: `22px`,
          fontFamily: FONT_FAMILIES.heading,
          color: hex(p.gold),
          letterSpacing: 2,
        },
      )
      .setOrigin(0.5)
      .setShadow(0, 2, "rgba(0,0,0,0.5)", 3, false, true);

    this.subtitleUnderline = this.add
      .rectangle(0, 0, 120, 3, p.secondary, 0.75)
      .setOrigin(0.5);

    // A faint theme emblem behind the face, so each palette reads as its own
    // "brand" even before you notice the colours.
    this.createThemeWatermark();

    // A drifting wisp the face watches (decoration, not a click target).
    this.createGazeOrb();

    // Eyes below the title + subtitle, turning the menu into a face
    // (title/subtitle = hair + forehead, buttons = lower face).
    this.createFaceEyes();

    // A themed companion hovering beside the face, watching the same target.
    this.createCompanion();

    // Call once to ensure the texture exists
    generateHumanAvatarTexture(this);

    // Background fill circle (light, matching the player-icon discs so the
    // dark line art of the default avatar stays readable).
    this.avatarBgCircle = this.add.circle(0, 0, 50, 0x444444).setVisible(false);

    // Default human avatar image
    this.avatarDefaultImg = this.add
      .image(0, 0, "human_avatar")
      .setDisplaySize(120, 120)
      .setVisible(false);

    // Border on top
    this.avatarBorderCircle = this.add
      .circle(0, 0, 60)
      .setStrokeStyle(3, p.secondary)
      .setVisible(false);

    // Name below avatar
    this.avatarDisplayNameText = this.add
      .text(0, 0, "", {
        fontSize: "14px",
        fontFamily: FONT_FAMILIES.data,
        color: hex(p.text),
      })
      .setOrigin(0.5)
      .setVisible(false)
      .setDepth(500);

    this.avatarNameBg = this.add.graphics().setDepth(499);

    // Single Player Button
    this.singlePlayerBtn = UIHelpers.createButton(
      this,
      m.safeZone.centerX + m.safeZone.width * 0.1,
      m.safeZone.centerY * 0.4,
      "🎮 Solo",
      p.primary,
      m.button.width,
      m.button.height,
    );

    this.singlePlayerBtn.on("pointerup", () => {
      this.startSinglePlayerSetup();
    });

    // Multiplayer Button
    this.multiplayerBtn = UIHelpers.createButton(
      this,
      m.safeZone.centerX + m.safeZone.width * 0.1,
      m.safeZone.centerY * 0.55,
      "🌐 Online",
      p.secondary,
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
      p.gold,
      m.button.width * 0.45,
      m.button.height,
    );

    this.settingsBtn.on("pointerup", () => {
      this.showSettings();
    });

    this.settingsBtn.setDisabled(true);

    // Rules Button — left side
    this.rulesBtn = UIHelpers.createButton(
      this,
      m.safeZone.centerX - m.safeZone.width * 0.2,
      m.safeZone.centerY,
      "📖 Remi \n    pravila",
      lighten(p.primary, 0.08),
      m.button.width * 0.45,
      m.button.height,
    );

    this.rulesBtn.on("pointerup", () => {
      this.showRulesOverlay();
    });

    // Theme button — left edge: opens the theme popup (palette, modules,
    // brightness). Its border + glow are drawn from the current backdrop
    // colours and brighten live with the brightness slider inside the popup.
    this.sliderWidth = m.button.width * 0.42;
    this.themeBtn = UIHelpers.createButton(
      this,
      0,
      0,
      "Tema",
      p.gold,
      this.sliderWidth,
      m.button.height * 0.72,
      { borderGradient: backgroundSwatchStops(), noHoverTint: true },
    );
    this.attachThemeCrest();
    this.themeBtn.on("pointerover", () => {
      this.themeHover = true;
    });
    this.themeBtn.on("pointerout", () => {
      this.themeHover = false;
    });
    this.themeBtn.on("pointerup", () => {
      this.themeMenu.toggle(this.layoutManager.getMetrics(), {
        x: this.themeBtn.x,
        y: this.themeBtn.y,
        buttonWidth: this.sliderWidth,
        buttonHeight: this.themeBtn.height,
      });
    });

    // The theme popup. Colour + brightness changes apply live; palette and
    // module changes flag a rebuild that runs once the popup closes.
    this.themeMenu = createThemeMenu(this, {
      onPreview: () => {
        refreshColors();
        this.themeBg.refresh();
        this.refreshThemeDisplay();
      },
      // Palette / module changes rebuild the themed visuals behind the popup.
      onChange: () => this.rebuildThemeVisuals(),
      onClose: (changed) => {
        if (changed) this.scene.restart();
      },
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
  }

  /**
   * Build the menu face from the shared eye library (no textures — Graphics
   * only). A random style from EYE_STYLES is picked on every load, so the
   * face changes between visits. The eyes track the cursor and blink on their
   * own; `faceEyes` is the container the UI fades/scales as a whole.
   */
  private createFaceEyes(): void {
    this.faceEyes = this.add.container(0, 0);

    // Eyes are an optional module — leave an empty container (still faded in
    // and positioned) and collapse the eye band when they're switched off.
    if (!isModuleEnabled("eyes")) {
      this.eyeHalfHeight = 0;
      return;
    }

    const radius = 43;

    // Origin (0, 0): createEyes spaces the pair symmetrically. The container
    // is repositioned/scaled in refreshUI, so the whole face moves as one.
    const eyes = createEyes(this, 0, 0, {
      style: this.eyeStyle,
      radius,
      lidColor: 0x0a1020,
      target: () => this.getGazeTarget(),
    });
    for (const eye of eyes) {
      this.faceEyes.add(eye);
    }

    // Largest vertical half-extent across the pair (some styles — e.g. the
    // cyclops — are much bigger). Used to keep a snug gap above the buttons.
    this.eyeHalfHeight = Math.max(
      radius,
      ...eyes.map((e) => radius * (e.st.scale ?? 1)),
    );
  }

  /**
   * A small themed companion beside the face. It watches the same target the
   * eyes do, so the pair read as one character. The species comes from the
   * active theme's identity.
   */
  private createCompanion(): void {
    if (!isModuleEnabled("familiar")) return;
    const id = themeIdentity(getActivePalette().id).familiar;
    this.familiar = createFamiliar(this, 0, 0, {
      species: id,
      radius: 26,
      target: () => this.getGazeTarget(),
      depth: -4,
    });
  }

  /**
   * A small glowing wisp that drifts in the upper area of the menu. It gives
   * the face something to watch when the cursor is still, without moving the
   * real (clickable) profile icon / Google button.
   */
  private createGazeOrb(): void {
    const accent = getActivePalette().primary;
    const g = this.add.graphics();
    for (let i = 6; i >= 1; i--) {
      g.fillStyle(accent, 0.045 * i);
      g.fillCircle(0, 0, 3 + i * 3);
    }
    g.fillStyle(accent, 1);
    g.fillCircle(0, 0, 5.5);
    g.fillStyle(0xffffff, 0.85);
    g.fillCircle(-1.6, -1.6, 2);
    this.gazeOrb = this.add.container(0, 0, [g]).setDepth(-5);

    // Soft breathing glow so the wisp reads as alive between glances.
    this.tweens.add({
      targets: g,
      alpha: { from: 0.7, to: 1 },
      duration: 2000,
      yoyo: true,
      repeat: -1,
      ease: "Sine.easeInOut",
    });
  }

  /** Cursor position while it's moving, otherwise the drifting orb. */
  private getGazeTarget(): { x: number; y: number } {
    if (this.gazeOrb && this.time.now - this.lastPointerMoveAt >= 1500) {
      return { x: this.gazeOrb.x, y: this.gazeOrb.y };
    }
    const p = this.input.activePointer;
    return { x: p.worldX, y: p.worldY };
  }

  update(_time: number, delta: number): void {
    if (!this.gazeOrb) return;
    const now = this.time.now;

    // Keep the companion in step with the player: perk up on the theme button,
    // get curious while the cursor is moving, otherwise settle to idle.
    if (this.familiar) {
      const active = now - this.lastPointerMoveAt < 1200;
      this.familiar.setMood(
        this.themeHover ? "happy" : active ? "curious" : "idle",
      );
    }

    // Every few seconds the orb darts to a fresh spot near its anchor; the
    // eyes' spring chase turns each hop into a lively idle "glance".
    if (now >= this.gazeNextAt) {
      const r = Phaser.Math.FloatBetween(12, 46);
      const a = Phaser.Math.FloatBetween(0, Math.PI * 2);
      this.gazeTarget.x = Math.cos(a) * r;
      this.gazeTarget.y = Math.sin(a) * r * 0.7;
      this.gazeNextAt = now + Phaser.Math.Between(1500, 3800);
    }

    // Exponential approach: a quick snap that settles, i.e. reads as a saccade.
    const dt = Math.min(delta, 33) / 1000;
    const k = Math.min(1, 9 * dt);
    this.gazeOffset.x += (this.gazeTarget.x - this.gazeOffset.x) * k;
    this.gazeOffset.y += (this.gazeTarget.y - this.gazeOffset.y) * k;

    // A slow bob keeps it alive even while parked between glances.
    const bob = Math.sin(now / 900) * 3;
    this.gazeOrb.setPosition(
      this.gazeAnchor.x + this.gazeOffset.x,
      this.gazeAnchor.y + this.gazeOffset.y + bob,
    );
  }

  private handleResize(gameSize: Phaser.Structs.Size): void {
    if (!this.scene.isActive()) return;
    if (gameSize.width <= 0 || gameSize.height <= 0) return;
    const metrics = this.layoutManager.resize(gameSize.width, gameSize.height);

    this.refreshUI(metrics);
  }

  private refreshUI(metrics: LayoutMetrics): void {
    const { visibleArea, safeZone, fontSize, button, gap, uiScale } = metrics;

    // --- Themed backdrop ---
    this.themeBg.resize(visibleArea);

    // Faint crest watermark centred behind the title + face (kept faint so it
    // reads as texture, not content).
    this.themeWatermark?.setPosition(
      safeZone.centerX,
      safeZone.top + safeZone.height * 0.34,
    );

    const titleY = safeZone.top + 190;
    const subtitleY = safeZone.top + 238;

    this.titleText
      .setPosition(safeZone.centerX, titleY)
      .setFontSize(fontSize.large);

    this.subtitleText
      .setPosition(safeZone.centerX, subtitleY)
      .setFontSize(fontSize.normal);

    this.subtitleUnderline
      .setPosition(
        safeZone.centerX,
        subtitleY + Math.round(fontSize.normal / 2) + 10,
      )
      .setSize(Math.round(this.subtitleText.width * 0.85), 3);

    // Eyes sit just below the subtitle: anchor the *top* of the eye art a
    // fixed gap under the underline so large styles (e.g. the cyclops) can
    // never creep up over the subtitle.
    const eyeGap = 16 * uiScale;
    const eyeY =
      this.subtitleUnderline.y + eyeGap + this.eyeHalfHeight * uiScale;
    this.faceEyes.setPosition(safeZone.centerX, eyeY).setScale(uiScale);

    // Companion hovers beside the face, a touch above its eye line so it reads
    // as perched near (not on) the buttons below.
    if (this.familiar) {
      this.familiar
        .setPosition(
          safeZone.centerX - safeZone.width * 0.3,
          eyeY + this.eyeHalfHeight * uiScale * 0.25,
        )
        .setScale(uiScale);
    }

    // --- Buttons (vertical stack using gap) ---
    // Hug the eyes: the first row starts a short, fixed distance below the
    // bottom of the eye art (which varies per style) rather than being pushed
    // far down the screen.
    const eyeBottom = eyeY + this.eyeHalfHeight * uiScale;
    const firstRowY = eyeBottom + 28 * uiScale + button.height / 2;
    const buttonStartY = firstRowY - gap;
    const googleY = buttonStartY + gap * 5;

    const avatarRadius = 50 * uiScale;
    this.avatarRadiusScaled = avatarRadius;
    // Logged in: the profile circle takes the Google button's spot.
    // Logged out: it floats in the upper-right, above the button column.
    const avatarX = this.isLoggedIn
      ? safeZone.centerX
      : safeZone.centerX + safeZone.width * 0.15;
    const avatarY = this.isLoggedIn
      ? googleY
      : safeZone.top + safeZone.height * 0.28;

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

    this.singlePlayerBtn.setPosition(
      safeZone.centerX + safeZone.width * 0.1,
      buttonStartY + gap * 1,
    );

    this.multiplayerBtn.setPosition(
      safeZone.centerX + safeZone.width * 0.1,
      buttonStartY + gap * 3,
    );

    this.settingsBtn.setPosition(
      safeZone.centerX - safeZone.width * 0.1,
      buttonStartY + gap * 3,
    );

    this.rulesBtn.setPosition(
      safeZone.centerX - safeZone.width * 0.1,
      buttonStartY + gap * 1,
    );

    // Theme button (with its built-in colour display) low on the left edge; it
    // opens the theme popup. The brightness slider lives inside that popup now.
    const leftEdge = safeZone.left + 18 * uiScale;
    const sliderX = leftEdge + this.sliderWidth / 2;
    const themeY = safeZone.bottom - 30 * uiScale;

    this.themeBtn.setPosition(sliderX, themeY);

    this.googleButton.setPosition(safeZone.centerX, googleY);

    // Anchor the drifting wisp near the profile (logged in) or the empty
    // spot the avatar placeholder occupies when logged out.
    this.gazeAnchor.x = avatarX;
    this.gazeAnchor.y = this.isLoggedIn
      ? avatarY - avatarRadius - 26 * uiScale
      : avatarY;

    this.redrawNameBg();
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
      this.avatarDisplayNameText.setText(user.displayName).setVisible(true);
      this.redrawNameBg();
      // Show avatar container elements
      this.avatarBgCircle.setVisible(true);
      this.avatarDefaultImg.setVisible(true);
      this.avatarBorderCircle.setVisible(true);

      // Profile circle now stands in for the Google button.
      this.isLoggedIn = true;
      this.refreshUI(this.layoutManager.getMetrics());

      const avatarUrl =
        user.avatarUrl || localStorage.getItem("remi.avatarUrl") || undefined;
      this.settingsBtn.setDisabled(false); // ← ensure interactive for re-entry
      this.googleButton.setVisible(false);
      if (avatarUrl) {
        const key = "menu_avatar";
        if (this.textures.exists(key)) this.textures.remove(key);
        const safeUrl = isValidAvatarUrl(avatarUrl);
        if (!safeUrl) return;
        this.load.image(key, safeUrl);
        this.load.once("complete", () => {
          if (!this.scene.isActive()) return;
          if (this.textures.exists(key)) {
            this.avatarDefaultImg.setVisible(false);
            // Remove old preview if exists
            if (this.avatarPreviewImg) {
              this.avatarPreviewImg.destroy();
              this.avatarPreviewImg = null;
            }
            this.avatarPreviewImg = this.add
              .image(this.avatarDefaultImg.x, this.avatarDefaultImg.y, key)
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
      // Back to the guest layout — profile circle returns to the upper-right.
      this.isLoggedIn = false;
      this.refreshUI(this.layoutManager.getMetrics());
      this.settingsBtn.setDisabled(true); // ← same pattern as singlePlayerBtn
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
      t.x - t.width / 2 - 4, // left
      t.y - t.height / 2 + 2, // top
      t.width + 8, // width (4px padding each side)
      t.height - 2, // height (2px padding top/bottom)
      6, // corner radius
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
