// client/scenes/managers/PlayerIconManager.ts
import * as Phaser from "phaser";
import { DEPTHS } from "../common";
import { LayoutMetrics } from "../../lib/layout-manager";
import { FONT_FAMILIES } from "../../lib/fonts";
import { generateHumanAvatarTexture } from "../../lib/avatar-generator";
import { isValidAvatarUrl } from "../../lib/utils";
import { VoiceClipManager } from "../../lib/voice-manager";


// =============================================================================
// CONSTANTS
// =============================================================================

export const PLAYER_ICON_CONFIG = {
  SPACING: 95,
  CIRCLE_RADIUS: 45,
  INDICATOR_RADIUS: 7,

  // Halo
  INNER_RADIUS_OFFSET: 2,

  HALO: {
    WARNING: { color: 0xffaa00, cycleMs: 1200, scalePeak: 1.1 },
    PANIC: { color: 0xff3333, cycleMs: 600, scalePeak: 1.15 },
  } as const,

  // Prediction crown
  CROWN: {
    FONT_SIZE: "20px",
    OFFSET_Y: -35,        // sits just above the name text, inside the circle
    POP_DURATION: 220,
    POP_EASE: "Back.easeOut",
    IDLE_FLOAT_PX: 3,      // gentle bob once it's settled — keeps it feeling alive
    IDLE_FLOAT_MS: 1400,
  },

  // Prediction streak badge (next to the crown)
  STREAK: {
    FONT_SIZE: "12px",
    OFFSET_X: 16,          // sits to the right of the crown
    BADGE_BG: "#3a2a00",
    TEXT_COLOR: "#ffd94a",
  },

  // Per-player avatar color, keyed by playerIndex % length
  PLAYER_PALETTE: [
    0x6b7280, // slate gray
    0x7a7267, // warm taupe
    0x6b7a72, // sage gray
    0x76707a, // muted plum-gray
    0x7a6f6f, // dusty rose-gray
    0x707a6b, // olive-gray
    0x6b7178, // cool steel
    0x7a746b, // sand gray
  ] as const,

  // Card count "pill" badge
  CARD_COUNT: {
    PADDING_X: 8,
    PADDING_Y: 4,
    CORNER_RADIUS: 10,
    BG_COLOR: 0x333333,
    BG_ALPHA: 0.9,
  },

  // Colors

  CIRCLE_STROKE: 0x333333,
  CIRCLE_STROKE_ACTIVE: 0xffff00,
  MELD_INDICATOR_COLOR: 0x00ff00,

  // Text styles
  NAME_FONT_SIZE: "16px",
  COUNT_FONT_SIZE: "18px",
} as const;

//const HALO_DEBUG_STATE: TensionState = "WARNING";

// =============================================================================
// TYPES
// =============================================================================

export interface PlayerDisplayInfo {
  id: string | number;
  name: string;
  handSize: number;
  hasOpened: boolean;
  isCurrentPlayer: boolean;
  isMe: boolean;
  isBot?: boolean;
  score?: number;
  predictionStreak?: number;
  avatarUrl?: string;
}

export type TensionState = "SAFE" | "WARNING" | "PANIC";

export interface SelfPlayerIcon {
  playerIndex: number;
  container: Phaser.GameObjects.Container;
  circle: Phaser.GameObjects.Arc;
  nameText: Phaser.GameObjects.Text;
  nameTextBg?: Phaser.GameObjects.Graphics;
  innerGlow: Phaser.GameObjects.Arc;
  haloState: TensionState;
  predictionCrown?: Phaser.GameObjects.Text;
  predictionStreakText?: Phaser.GameObjects.Text;

}

export interface PlayerIcon {
  playerIndex: number;
  container: Phaser.GameObjects.Container;
  circle: Phaser.GameObjects.Arc;
  nameText: Phaser.GameObjects.Text;
  nameTextBg?: Phaser.GameObjects.Graphics;
  cardCount: Phaser.GameObjects.Text;
  cardCountBg: Phaser.GameObjects.Graphics;
  meldIndicator: Phaser.GameObjects.Arc;
  viewIndicator: Phaser.GameObjects.Image;
  innerGlow: Phaser.GameObjects.Arc;
  haloState: TensionState;
  predictionCrown?: Phaser.GameObjects.Text;
  predictionStreakText?: Phaser.GameObjects.Text;
  audioBadge?: PlayerAudioBadge;
}

export interface PlayerIconManagerConfig {
  getPlayersInfo: () => PlayerDisplayInfo[];
  onPlayerClick?: (playerIndex: number) => void;
  voiceManager?: VoiceClipManager | null;
}
type AudioState = "idle" | "speaking" | "muted"

class PlayerAudioBadge extends Phaser.GameObjects.Container {
  private graphics: Phaser.GameObjects.Graphics;
  private playerId: string;
  private voiceManager: VoiceClipManager;
  private currentState: AudioState = "idle";
  private soundLines: Phaser.GameObjects.Graphics[] = [];


  constructor(
    scene: Phaser.Scene,
    x: number,
    y: number,
    playerId: string,
    voiceManager: VoiceClipManager,
  ) {
    super(scene, x, y);

    this.playerId = playerId;
    this.voiceManager = voiceManager;

    this.graphics = scene.add.graphics();
    this.add(this.graphics);

    this.draw("idle");
    this.voiceManager.setOnSpeakingChange(() => {
      if (this.scene) this.refresh();
    });

    this.setScale(0.27);
    this.setSize(140, 120);
    this.setInteractive(
      new Phaser.Geom.Rectangle(-70, -60, 140, 120),
      Phaser.Geom.Rectangle.Contains,
    );

    this.on("pointerup", (_pointer: Phaser.Input.Pointer, _lx: number, _ly: number, event: Phaser.Types.Input.EventData) => {
      if (event) event.stopPropagation();
      this.voiceManager.mutePlayer(this.playerId);
      this.refresh();
    });
  }

  refresh(): void {
    const muted = this.voiceManager.isPlayerMuted(this.playerId);
    const speaking = !muted && this.voiceManager.isPlayerSpeaking(this.playerId);
    const newState: AudioState = muted ? "muted" : speaking ? "speaking" : "idle";

    if (newState === this.currentState) return;

    this.currentState = newState;
    this.draw(newState);
  }

  private draw(state: AudioState): void {
    this.scene.tweens.killTweensOf(this.graphics);

    this.soundLines.forEach(g => {
      this.scene.tweens.killTweensOf(g);
      g.destroy();
    });
    this.soundLines.length = 0;

    this.graphics.clear();
    this.graphics.setScale(1);
    this.graphics.setAlpha(1);

    const color =
      state === "speaking"
        ? 0x30D98A
        : state === "muted"
        ? 0xF35A5A
        : 0xB7BEC8;

    const THICK = 2.6;
    const THIN = 1.2;

    // -------------------------------------------------------------------
    // Geometry anchors
    // -------------------------------------------------------------------
    const capX = 18;
    const capW = 20;
    const capTopY = -18, capBotY = 18;

    const mouthCx = -18, mouthCy = 1;
    const mouthRx = 16, mouthRy = 58;

    // -------------------------------------------------------------------
    // 1. Cross-hatched shadow band under the horn
    // -------------------------------------------------------------------
    this.graphics.lineStyle(0.8, color, 0.5);
    drawCrossHatchBand(
      this.graphics,
      { x: capX, y: capBotY }, { x: mouthCx, y: mouthCy + mouthRy },
      6, 20,
      5,
    );

    // -------------------------------------------------------------------
    // 2. Base cap with parallel hatching
    // -------------------------------------------------------------------
    this.graphics.lineStyle(0.8, color, 0.45);
    drawParallelHatch(this.graphics, capX, capTopY, capW, capBotY - capTopY, 4);

    this.graphics.lineStyle(THICK, color, 1);
    this.graphics.strokeRoundedRect(capX, capTopY, capW, capBotY - capTopY, 6);

    // -------------------------------------------------------------------
    // 3. Horn body — two flaring lines
    // -------------------------------------------------------------------
    this.graphics.lineStyle(THICK, color, 1);
    this.graphics.beginPath();
    this.graphics.moveTo(capX, capTopY);
    this.graphics.lineTo(mouthCx, mouthCy - mouthRy);
    this.graphics.strokePath();

    this.graphics.beginPath();
    this.graphics.moveTo(capX, capBotY);
    this.graphics.lineTo(mouthCx, mouthCy + mouthRy);
    this.graphics.strokePath();

    // -------------------------------------------------------------------
    // 4. Mouth: outer rim + inner rim
    // -------------------------------------------------------------------
    this.graphics.lineStyle(THICK, color, 1);
    this.graphics.strokeEllipse(mouthCx, mouthCy, mouthRx * 2, mouthRy * 2);

    this.graphics.lineStyle(THIN, color, 1);
    this.graphics.strokeEllipse(mouthCx, mouthCy, (mouthRx - 4) * 2, (mouthRy - 6) * 2);

    // -------------------------------------------------------------------
    // 5. Dust cap — concave hemisphere opening left
    // -------------------------------------------------------------------
    const dustCx = mouthCx - 8, dustCy = mouthCy, dustR = 10;
    this.graphics.lineStyle(THIN, color, 1);
    this.graphics.beginPath();
    this.graphics.arc(
      dustCx, dustCy, dustR,
      Phaser.Math.DegToRad(90),
      Phaser.Math.DegToRad(270),
      false,
    );
    this.graphics.strokePath();

    // -------------------------------------------------------------------
    // Mute
    // -------------------------------------------------------------------

    if (state === "muted") {
      this.graphics.lineStyle(THICK, color, 1);
      this.graphics.beginPath();
      this.graphics.moveTo(-10, -10);
      this.graphics.lineTo(10, 10);
      this.graphics.strokePath();

      this.graphics.beginPath();
      this.graphics.moveTo(-10, 10);
      this.graphics.lineTo(10, -10);
      this.graphics.strokePath();

      this.graphics.fillStyle(color);
      this.graphics.fillCircle(-10, -10, THICK * 0.5);
      this.graphics.fillCircle(10, 10, THICK * 0.5);
      this.graphics.fillCircle(-10, 10, THICK * 0.5);
      this.graphics.fillCircle(10, -10, THICK * 0.5);
      return;
    }

    // -------------------------------------------------------------------
    // Speaking — animated sound-wave arcs
    // -------------------------------------------------------------------

    if (state === "speaking") {

      const waves = [
        { r: 22, lw: 2.0, alpha: 1.00, delay: 0, halfAngleDeg: 30 },
        { r: 38, lw: 1.8, alpha: 0.65, delay: 120, halfAngleDeg: 40 },
        { r: 56, lw: 1.4, alpha: 0.30, delay: 240, halfAngleDeg: 50 },
      ];

      const waveCx = mouthCx - mouthRx - 6;
      const waveCy = mouthCy;

      waves.forEach((cfg) => {

        const wave = this.scene.add.graphics();
        this.add(wave);
        this.soundLines.push(wave);

        const anim = { radius: cfg.r - 1, alpha: 0.15 };

        const redraw = () => {
          wave.clear();
          wave.lineStyle(cfg.lw, color, anim.alpha);
          wave.beginPath();
          wave.arc(
            waveCx, waveCy, anim.radius,
            Phaser.Math.DegToRad(180 - cfg.halfAngleDeg),
            Phaser.Math.DegToRad(180 + cfg.halfAngleDeg),
            false,
          );
          wave.strokePath();

          const a1 = Phaser.Math.DegToRad(180 - cfg.halfAngleDeg);
          const a2 = Phaser.Math.DegToRad(180 + cfg.halfAngleDeg);
          wave.fillStyle(color, anim.alpha);
          wave.fillCircle(waveCx + Math.cos(a1) * anim.radius, waveCy + Math.sin(a1) * anim.radius, cfg.lw * 0.5);
          wave.fillCircle(waveCx + Math.cos(a2) * anim.radius, waveCy + Math.sin(a2) * anim.radius, cfg.lw * 0.5);
        };

        redraw();

        this.scene.tweens.add({
          targets: anim,
          radius: cfg.r + 1,
          alpha: cfg.alpha,
          duration: 650,
          yoyo: true,
          repeat: -1,
          delay: cfg.delay,
          ease: "Sine.easeInOut",
          onUpdate: redraw,
        });

      });

      this.scene.tweens.add({
        targets: this.graphics,
        scaleX: 1.035,
        scaleY: 1.035,
        alpha: { from: .92, to: 1 },
        duration: 900,
        yoyo: true,
        repeat: -1,
        ease: "Sine.easeInOut",
      });
    }
  }

  private spawnPingRing(color: number): void {
    const ring = this.scene.add.graphics({ x: this.graphics.x, y: this.graphics.y });
    ring.lineStyle(2, color, 0.5);
    ring.strokeCircle(0, 0, 17);
    this.scene.tweens.add({
      targets: ring,
      scaleX: 1.9,
      scaleY: 1.9,
      alpha: 0,
      duration: 900,
      ease: "Sine.easeOut",
      repeat: -1,
      onRepeat: () => {
        ring.setScale(1);
        ring.setAlpha(0.5);
      },
      onDestroy: () => ring.destroy(),
    });
    // tie ring's lifetime to the icon so it cleans up on redraw/destroy
    this.graphics.once("destroy", () => ring.destroy());
    this.scene.tweens.killTweensOf(ring); // safety if reused rapidly
  }

  destroy(fromScene?: boolean): void {
    this.scene.tweens.killTweensOf(this.graphics);
    this.soundLines.forEach((line) => line.destroy());
      this.graphics.destroy();
    super.destroy(fromScene);
  }
}

// =============================================================================
// PLAYER ICON MANAGER
// =============================================================================

/**
 * Manages player icon display, including avatars, names, card counts, and status indicators.
 *
 * Responsibilities:
 * - Creating player icon visuals (circle, name, card count, meld indicator)
 * - Updating icons when game state changes
 * - Handling click events on player icons
 * - Managing current player highlight
 */
export class PlayerIconManager {
  private scene: Phaser.Scene;

  // Icon state
  private selfIcon: SelfPlayerIcon | null = null;
  private playerIcons: Map<number, PlayerIcon> = new Map();

  // Configuration
  private config: PlayerIconManagerConfig;
  private layoutMetrics: LayoutMetrics | null = null;
  private displayedOpponentIndex: number | null = null;
  private disconnectedPlayers: Set<number> = new Set();
  private loadedAvatarIds: Set<string | number> = new Set();
  private avatarGeneration = 0;
  private voiceManager: VoiceClipManager | null = null;



  constructor(scene: Phaser.Scene, config: PlayerIconManagerConfig) {
    this.scene = scene;
    this.config = config;
    this.voiceManager = config.voiceManager ?? null;
  }

  // ===========================================================================
  // PUBLIC API - CREATION
  // ===========================================================================

  /**
   * Create player icons for all players (except self)
   */

   private loadAvatarTexture(player: PlayerDisplayInfo): void {
       if (player.avatarUrl) {
         const key = `avatar_${player.id}`;
         if (this.scene.textures.exists(key)) return;
         const gen = this.avatarGeneration;
         const img = new Image();
         img.onerror = () => { /* fallback to circle color */ };
         img.onload = () => {
           if (gen !== this.avatarGeneration) return;
           if (!this.scene || !this.scene.textures) return;
           const canvas = document.createElement("canvas");
           canvas.width = img.width;
           canvas.height = img.height;
           const ctx = canvas.getContext("2d")!;
           ctx.drawImage(img, 0, 0);
           this.scene.textures.addCanvas(key, canvas);

           const allPlayers = this.config.getPlayersInfo();
           const playerIdx = allPlayers.findIndex(p => `${p.id}` === `${player.id}`);
           if (playerIdx !== -1) {
             const matched = allPlayers[playerIdx];
             if (matched.isMe && this.selfIcon) {
               this.ensureAvatarImage(this.selfIcon, matched);
             } else {
               const icon = this.playerIcons.get(playerIdx);
               if (icon) this.ensureAvatarImage(icon, matched);
             }
           }
         };
         const safeUrl = isValidAvatarUrl(player.avatarUrl);
         if (!safeUrl) return;
         img.src = safeUrl;
       } else if (player.isBot) {
         this.ensureBotTexture();
       } else {
         this.ensureHumanTexture();
       }
     }

  createIcons(): void {
    const savedDisconnected = new Set(this.disconnectedPlayers);
    // Clear any existing icons
    this.destroy();
    this.avatarGeneration++;

    const players = this.config.getPlayersInfo();
    players.forEach((p) => this.loadAvatarTexture(p));

    let iconIndex = 0;
    this.ensureBotTexture();

    players.forEach((player, playerIndex) => {
      if (player.isMe) {
        this.selfIcon = this.createSelfIcon(playerIndex, player, 0, 0);
        return; // don't add to this.playerIcons
      }

      //const y = PLAYER_ICON_CONFIG.START_Y + iconIndex * PLAYER_ICON_CONFIG.SPACING;
      const y = iconIndex * PLAYER_ICON_CONFIG.SPACING;
      const icon = this.createPlayerIcon(playerIndex, player, 0, 0);

      this.playerIcons.set(playerIndex, icon);
      iconIndex++;
    });
    if (this.layoutMetrics) {
      this.updateLayout();
    }
    savedDisconnected.forEach((idx) => {
      if (this.selfIcon && this.selfIcon.playerIndex === idx) {
        this.selfIcon.container.setAlpha(0.4);
      }
      const icon = this.playerIcons.get(idx);
      if (icon) icon.container.setAlpha(0.4);
    });
    this.disconnectedPlayers = savedDisconnected;
  }

  private createSelfIcon(
    playerIndex: number,
    player: PlayerDisplayInfo,
    x: number,
    y: number,
  ): SelfPlayerIcon {
    const innerGlow = this.createInnerGlow();
    // Circle always created (for click/hover/positioning)
    const circle = this.scene.add
      .circle(0, 0, PLAYER_ICON_CONFIG.CIRCLE_RADIUS, this.getPlayerColor(playerIndex), 1)
      .setStrokeStyle(3, PLAYER_ICON_CONFIG.CIRCLE_STROKE);

    // Try avatar image
    let avatarImage: Phaser.GameObjects.Image | null = null;
    const textureKey = player.avatarUrl
      ? `avatar_${player.id}`
      : player.isBot
        ? "bot_avatar"
        : "human_avatar";
    if (this.scene.textures.exists(textureKey)) {
      avatarImage = this.scene.add.image(0, 0, textureKey)
        .setDisplaySize(PLAYER_ICON_CONFIG.CIRCLE_RADIUS * 2, PLAYER_ICON_CONFIG.CIRCLE_RADIUS * 2)
        .setName(`avatar_img_${player.id}`);
      circle.setFillStyle(circle.fillColor, 0);
    }
    // Player name
    const nameStyle: Phaser.Types.GameObjects.Text.TextStyle = {
      fontSize: PLAYER_ICON_CONFIG.NAME_FONT_SIZE,
      fontFamily: FONT_FAMILIES.heading,
      color: "#ffffff",
      fontStyle: "700",
    };
    const nameText = this.scene.add
      .text(0, 25, this.truncateName(player.name), nameStyle)
      .setOrigin(0.5);

    let nameTextBg: Phaser.GameObjects.Graphics | undefined;
    if (player.avatarUrl) {
      nameTextBg = this.scene.add.graphics();
      this.drawNameBg(nameTextBg, nameText);
    }

    // Apply current player highlight if needed
    if (player.isCurrentPlayer) {
      this.setCurrentPlayerStyle(circle, true);
    }

    const container = this.scene.add.container(x, y, [
      circle,
      ...(avatarImage ? [avatarImage] : []),
      innerGlow,
      ...(nameTextBg ? [nameTextBg] : []),
      nameText,
    ]);
    container.setDepth(DEPTHS.UI);

    return {
      playerIndex,
      container,
      circle,
      nameTextBg,
      nameText,
      innerGlow,
      haloState: "SAFE",
    };
  }

  /**
   * Create a single player icon
   */
  private createPlayerIcon(
    playerIndex: number,
    player: PlayerDisplayInfo,
    x: number,
    y: number,
  ): PlayerIcon {
    const innerGlow = this.createInnerGlow();

    // Circle always created (for click/hover/positioning)
    const circle = this.scene.add
      .circle(0, 0, PLAYER_ICON_CONFIG.CIRCLE_RADIUS, this.getPlayerColor(playerIndex), 1)
      .setStrokeStyle(3, PLAYER_ICON_CONFIG.CIRCLE_STROKE);

    // Try avatar image
    let avatarImage: Phaser.GameObjects.Image | null = null;
    const textureKey = player.avatarUrl
      ? `avatar_${player.id}`
      : player.isBot
        ? "bot_avatar"
        : "human_avatar";
    if (this.scene.textures.exists(textureKey)) {
      avatarImage = this.scene.add.image(0, 0, textureKey)
        .setDisplaySize(PLAYER_ICON_CONFIG.CIRCLE_RADIUS * 2, PLAYER_ICON_CONFIG.CIRCLE_RADIUS * 2)
        .setName(`avatar_img_${player.id}`);
      circle.setFillStyle(circle.fillColor, 0);
    }

    // Player name
    const nameStyle: Phaser.Types.GameObjects.Text.TextStyle = {
      fontSize: PLAYER_ICON_CONFIG.NAME_FONT_SIZE,
      fontFamily: FONT_FAMILIES.heading,
      color: "#ffffff",
      fontStyle: "700",
    };

    const nameText = this.scene.add
      .text(0, 25, this.truncateName(player.name), nameStyle)
      .setOrigin(0.5);

    let nameTextBg: Phaser.GameObjects.Graphics | undefined;

    if (player.avatarUrl) {
      nameTextBg = this.scene.add.graphics();
      this.drawNameBg(nameTextBg, nameText);
    }
    // Card count "pill" — rounded background drawn behind a plain text label
      const cardCountBg = this.scene.add.graphics().setPosition(-50, 0);
      const cardCount = this.scene.add
        .text(-55, 0, `${player.handSize}`, {
          fontSize: PLAYER_ICON_CONFIG.COUNT_FONT_SIZE,
          fontFamily: FONT_FAMILIES.data,
          color: "#ffffff",
        })
        .setOrigin(0.5);
      this.drawCardCountBadge(cardCountBg, cardCount);

    const meldIndicator = this.scene.add
      .circle(
        25,
        -20,
        PLAYER_ICON_CONFIG.INDICATOR_RADIUS,
        PLAYER_ICON_CONFIG.MELD_INDICATOR_COLOR,
        1,
      )
      .setStrokeStyle(2, 0xffffff)
      .setVisible(player.hasOpened);

    // Meld indicator (green dot for "has opened")
    const viewIndicator = this.scene.add
      .image(-80, 0, "playing-cards")
      .setDisplaySize(24, 24)
      .setVisible(false);
    let audioBadge: PlayerAudioBadge | undefined;
    if (this.voiceManager && !player.isBot) {
      audioBadge = new PlayerAudioBadge(this.scene, -55, -30, String(player.id), this.voiceManager);
    }

    // Container for all elements
    const container = this.scene.add.container(x, y, [
      circle,
      ...(avatarImage ? [avatarImage] : []),
      innerGlow,
      ...(nameTextBg ? [nameTextBg] : []),
      nameText,
      cardCount,
      meldIndicator,
      viewIndicator,
      ...(audioBadge ? [audioBadge] : []),
    ]);
    container.setDepth(DEPTHS.UI);

    // Make circle interactive for clicking
    circle.setInteractive({ useHandCursor: true });
    circle.on("pointerup", () => {
      this.config.onPlayerClick?.(playerIndex);
    });

    // Hover effects
    circle.on("pointerover", () => {
      if (!player.isCurrentPlayer) {
        circle.setScale(1.1);
      }
    });

    circle.on("pointerout", () => {
      circle.setScale(1.0);
    });

    // Apply current player highlight if needed
    if (player.isCurrentPlayer) {
      this.setCurrentPlayerStyle(circle, true);
    }

    return {
      playerIndex,
      container,
      circle,
      nameText,
      cardCount,
      cardCountBg,
      meldIndicator,
      viewIndicator,
      innerGlow,
      haloState: "SAFE",
    };
  }

  private ensureBotTexture(): void {
    if (this.scene.textures.exists("bot_avatar")) return;

    const g = this.scene.add.graphics();
    const s = 220;
    const cx = s / 2, cy = s / 2 - 20;

    // Background circle
    g.fillStyle(0x444444);
    g.fillCircle(cx, cy + 20, cx - 2);



    // Dark slate stroke color matching the line art
    const strokeColor = 0xffffff;
    const strokeWidth = 3;

    g.lineStyle(strokeWidth, strokeColor, 1);
    g.fillStyle(strokeColor, 1);

    // Antenna
    g.lineBetween(cx, cy - 18, cx, cy - 36);
    g.fillCircle(cx, cy - 40, 6);

    // Left & Right Ears
    g.strokeRoundedRect(cx - 48, cy - 6, 12, 28, 6);
    g.strokeRoundedRect(cx + 36, cy - 6, 12, 28, 6);

    // Head
    g.strokeRoundedRect(cx - 38, cy - 18, 76, 52, 26);

    // Eyes
    g.strokeCircle(cx - 16, cy + 8, 8);
    g.strokeCircle(cx + 16, cy + 8, 8);

    // Shoulders Arc (Phaser Curve API)
    const shoulders = new Phaser.Curves.CubicBezier(
      new Phaser.Math.Vector2(cx - 38, cy + 50),
      new Phaser.Math.Vector2(cx - 38, cy + 26),
      new Phaser.Math.Vector2(cx + 38, cy + 26),
      new Phaser.Math.Vector2(cx + 38, cy + 50)
    );
    shoulders.draw(g);

    g.generateTexture("bot_avatar", s, s);
    g.destroy();
  }

  private ensureHumanTexture(): void {
    generateHumanAvatarTexture(this.scene);
  }

  updateLayout(metrics?: LayoutMetrics): void {
    if (metrics) this.layoutMetrics = metrics;

    const hasAnyIcons = this.playerIcons.size > 0 || this.selfIcon !== null;
    if (!this.layoutMetrics || !hasAnyIcons) return;

    const { safeZone, uiScale } = this.layoutMetrics;
    const anchorX = safeZone.right - safeZone.width * 0.01;
    const anchorY = safeZone.top + safeZone.height * 0.15;

    const players = this.config.getPlayersInfo();
    const opponentCount = players.filter(p => !p.isMe).length;
    // Total players (including self): opponents + 1
    const totalPlayers = opponentCount + 1;

    if (totalPlayers > 6) {
        // Two-column layout
      const columnWidth = 145 * uiScale;
      const maxRightIcons = 6;
      let rightIndex = 1;  // self is at index 0
      let leftIndex = 0;

      players.forEach((player, playerIndex) => {
        const container = player.isMe
            ? (this.selfIcon?.container ?? null)
            : (this.playerIcons.get(playerIndex)?.container ?? null);
        if (!container) return;

        container.setScale(uiScale);

        if (player.isMe) {
          container.setPosition(anchorX, anchorY);
          rightIndex = 1;
            return;
        }

        if (rightIndex < maxRightIcons) {
            const y = anchorY + rightIndex * PLAYER_ICON_CONFIG.SPACING * uiScale;
            container.setPosition(anchorX, y);
            rightIndex++;
        } else {
            const y = anchorY + leftIndex * PLAYER_ICON_CONFIG.SPACING * uiScale;
            container.setPosition(anchorX - columnWidth, y);
            leftIndex++;
        }
      });
    } else {
        // Single column (current behavior)
        let iconIndex = 0;
        players.forEach((player, playerIndex) => {
            const container = player.isMe
                ? (this.selfIcon?.container ?? null)
                : (this.playerIcons.get(playerIndex)?.container ?? null);
            if (!container) return;

            const y = anchorY + iconIndex * PLAYER_ICON_CONFIG.SPACING * uiScale;
            container.setScale(uiScale);
            container.setPosition(anchorX, y);
            iconIndex++;
        });
    }
  }

  private drawNameBg(bg: Phaser.GameObjects.Graphics, text: Phaser.GameObjects.Text): void {
    const PADDING_X = 3, PADDING_Y = 2, CORNER_RADIUS = 6;
    bg.clear();
    if (!text.visible || !text.text) return;
    text.updateText();
    bg.fillStyle(0x000000, 0.8);
    bg.fillRoundedRect(
      text.x - text.width / 2 - PADDING_X,
      text.y - text.height / 2 + 1,
      text.width + PADDING_X * 2,
      text.height + 1,
      CORNER_RADIUS,
    );
  }

  // ===========================================================================
  // PUBLIC API - UPDATES
  // ===========================================================================

  /**
   * Update all player icons with current game state
   */
  updateAll(): void {
    const players = this.config.getPlayersInfo();

    players.forEach((player, playerIndex) => {
      if (player.isMe) {
        if (this.selfIcon) {
          this.ensureAvatarImage(this.selfIcon, player);
          this.selfIcon.nameText.setText(this.truncateName(player.name));
          if (this.selfIcon.nameTextBg) this.drawNameBg(this.selfIcon.nameTextBg, this.selfIcon.nameText);
          this.setCurrentPlayerStyle(
            this.selfIcon.circle,
            player.isCurrentPlayer,
          );
          this.applyHaloState(
            this.selfIcon,
            this.resolveTensionState(player.handSize),
          );
        }
        return;
      }


      const icon = this.playerIcons.get(playerIndex);

      if (!icon) return;
      this.ensureAvatarImage(icon, player);

      this.updateIcon(icon, player);
    });
  }

  /**
   * Update a single player's icon
   */
   private updateIcon(icon: PlayerIcon, player: PlayerDisplayInfo): void {
     icon.nameText.setText(this.truncateName(player.name));
     if (icon.nameTextBg) this.drawNameBg(icon.nameTextBg, icon.nameText);

     icon.cardCount.setText(`${player.handSize}`);
     this.drawCardCountBadge(icon.cardCountBg, icon.cardCount);

     icon.meldIndicator.setVisible(player.hasOpened);
     icon.viewIndicator.setVisible(
       this.displayedOpponentIndex === icon.playerIndex,
     );

     icon.audioBadge?.refresh();
     this.setCurrentPlayerStyle(icon.circle, player.isCurrentPlayer);
     this.applyHaloState(icon, this.resolveTensionState(player.handSize));
   }

  /**
   * Update only the card count for a specific player
   */
   updateCardCount(playerIndex: number): void {
     const players = this.config.getPlayersInfo();
     const player = players[playerIndex];
     if (!player) return;

     const icon = this.playerIcons.get(playerIndex);
     if (!icon) return;

     icon.cardCount.setText(`${player.handSize}`);
     this.drawCardCountBadge(icon.cardCountBg, icon.cardCount);
     this.applyHaloState(icon, this.resolveTensionState(player.handSize));
   }

  /**
   * Update only the meld indicator for a specific player
   */
  updateMeldStatus(playerIndex: number, hasOpened: boolean): void {
    const icon = this.playerIcons.get(playerIndex);
    if (!icon) return;

    icon.meldIndicator.setVisible(hasOpened);
  }

  updatePredictions(predictorIds: Set<string>, myPlayerId: string): void {
    const players = this.config.getPlayersInfo();

    if (!players.length) return;

    players.forEach((player, playerIndex) => {
      const icon = player.isMe ? this.selfIcon : this.playerIcons.get(playerIndex);
      if (!icon) return;

      const predictedWin = predictorIds.has(String(player.id));
      const streak = player.predictionStreak ?? 0;

      // --- Crown ---
      if (predictedWin && !icon.predictionCrown) {
        const crown = this.scene.add
          .text(0, PLAYER_ICON_CONFIG.CROWN.OFFSET_Y, "👑", {
            fontSize: PLAYER_ICON_CONFIG.CROWN.FONT_SIZE,
          })
          .setOrigin(0.5)
          .setDepth(DEPTHS.UI + 1)
          .setShadow(0, 2, "#000000", 3, false, true)
          .setScale(0);

        icon.container.add(crown);
        icon.predictionCrown = crown;

        this.scene.tweens.add({
          targets: crown,
          scale: 1,
          duration: PLAYER_ICON_CONFIG.CROWN.POP_DURATION,
          ease: PLAYER_ICON_CONFIG.CROWN.POP_EASE,
          onComplete: () => this.startCrownIdleFloat(crown),
        });
      } else if (!predictedWin && icon.predictionCrown) {
        this.scene.tweens.killTweensOf(icon.predictionCrown);
        icon.predictionCrown.destroy();
        icon.predictionCrown = undefined;
      }

      // --- Streak badge ---
      const showStreak = predictedWin && streak > 1;
      const label = `×${streak}`;

      if (showStreak && !icon.predictionStreakText) {
        const streakText = this.scene.add
          .text(
            PLAYER_ICON_CONFIG.STREAK.OFFSET_X,
            PLAYER_ICON_CONFIG.CROWN.OFFSET_Y + 2,
            label,
            {
              fontSize: PLAYER_ICON_CONFIG.STREAK.FONT_SIZE,
              fontFamily: FONT_FAMILIES.data,
              color: PLAYER_ICON_CONFIG.STREAK.TEXT_COLOR,
              backgroundColor: PLAYER_ICON_CONFIG.STREAK.BADGE_BG,
              padding: { x: 3, y: 1 },
            },
          )
          .setOrigin(0, 0.5)
          .setDepth(DEPTHS.UI + 1)
          .setScale(0);

        icon.container.add(streakText);
        icon.predictionStreakText = streakText;

        this.scene.tweens.add({
          targets: streakText,
          scale: 1,
          duration: PLAYER_ICON_CONFIG.CROWN.POP_DURATION,
          ease: PLAYER_ICON_CONFIG.CROWN.POP_EASE,
        });
      } else if (showStreak && icon.predictionStreakText) {
        icon.predictionStreakText.setText(label); // streak count changed, badge already showing
      } else if (!showStreak && icon.predictionStreakText) {
        this.scene.tweens.killTweensOf(icon.predictionStreakText);
        icon.predictionStreakText.destroy();
        icon.predictionStreakText = undefined;
      }
    });
  }

  private startCrownIdleFloat(crown: Phaser.GameObjects.Text): void {
    this.scene.tweens.add({
      targets: crown,
      y: crown.y - PLAYER_ICON_CONFIG.CROWN.IDLE_FLOAT_PX,
      duration: PLAYER_ICON_CONFIG.CROWN.IDLE_FLOAT_MS,
      yoyo: true,
      repeat: -1,
      ease: "Sine.easeInOut",
    });
  }

  /**
   * Set a player as the current turn player (highlight)
   */
  setCurrentPlayer(playerIndex: number): void {
    // Remove highlight from all
    this.playerIcons.forEach((icon) => {
      this.setCurrentPlayerStyle(icon.circle, false);
    });

    // Add highlight to current player
    const icon = this.playerIcons.get(playerIndex);
    if (icon) {
      this.setCurrentPlayerStyle(icon.circle, true);
    }

    if (this.selfIcon) {
      const isSelf = this.selfIcon.playerIndex === playerIndex;
      this.setCurrentPlayerStyle(this.selfIcon.circle, isSelf);
    }
  }

  setDisplayedOpponent(playerIndex: number | null): void {
    this.displayedOpponentIndex = playerIndex;

    this.playerIcons.forEach((icon) => {
      icon.viewIndicator.setVisible(
        this.displayedOpponentIndex === icon.playerIndex,
      );
    });
  }

  public setVoiceManager(vm: VoiceClipManager | null): void {
    this.voiceManager = vm;

    if (vm) {
      const players = this.config.getPlayersInfo();

      this.playerIcons.forEach((icon, playerIndex) => {
        if (!icon.audioBadge) {
          const player = players[playerIndex];
          if (player && !player.isBot) {
            const badge = new PlayerAudioBadge(this.scene, 30, -30, String(player.id), vm);
            icon.container.add(badge);
            icon.audioBadge = badge;
          }
        }
      });
    }
  }

  /**
   * Update a player's name
   */
  updatePlayerName(playerIndex: number, name: string): void {
    const icon = this.playerIcons.get(playerIndex);
    if (!icon) return;

    icon.nameText.setText(this.truncateName(name));
  }

  /**
   * Set player disconnected visual state (grays out their icon)
   */
  setPlayerDisconnected(playerIndex: number, disconnected: boolean): void {
    if (disconnected) {
      this.disconnectedPlayers.add(playerIndex);
    } else {
      this.disconnectedPlayers.delete(playerIndex);
    }

    // Apply to opponent icon
    const icon = this.playerIcons.get(playerIndex);
    if (icon) {
      icon.container.setAlpha(disconnected ? 0.4 : 1);
    }
  }

  // ===========================================================================
  // PUBLIC API - VISUAL EFFECTS
  // ===========================================================================

  /**
   * Pulse animation on a player icon (e.g., when it's their turn)
   */
  pulseIcon(playerIndex: number): void {
    const icon = this.playerIcons.get(playerIndex);
    if (!icon) return;

    this.scene.tweens.add({
      targets: icon.circle,
      scaleX: 1.2,
      scaleY: 1.2,
      duration: 200,
      yoyo: true,
      repeat: 2,
      ease: "Sine.easeInOut",
    });
  }

  /**
   * Shake animation (e.g., when player makes invalid move)
   */
  shakeIcon(playerIndex: number): void {
    const icon = this.playerIcons.get(playerIndex);
    if (!icon) return;

    const originalX = icon.container.x;

    this.scene.tweens.add({
      targets: icon.container,
      x: originalX + 5,
      duration: 50,
      yoyo: true,
      repeat: 5,
      ease: "Sine.easeInOut",
      onComplete: () => {
        icon.container.x = originalX;
      },
    });
  }

  /**
   * Flash the meld indicator when player opens
   */
  flashMeldIndicator(playerIndex: number): void {
    const icon = this.playerIcons.get(playerIndex);
    if (!icon) return;

    icon.meldIndicator.setVisible(true);

    this.scene.tweens.add({
      targets: icon.meldIndicator,
      scaleX: 1.5,
      scaleY: 1.5,
      alpha: 0.5,
      duration: 200,
      yoyo: true,
      repeat: 3,
      ease: "Sine.easeInOut",
      onComplete: () => {
        icon.meldIndicator.setScale(1);
        icon.meldIndicator.setAlpha(1);
      },
    });
  }

  /**
   * Highlight card count change (e.g., when cards drawn/discarded)
   */
  highlightCardCountChange(playerIndex: number, increased: boolean): void {
    const icon = this.playerIcons.get(playerIndex);
    if (!icon) return;

    const color = increased ? "#00ff00" : "#ff6666";
    const originalColor = "#ffffff";

    icon.cardCount.setColor(color);

    this.scene.time.delayedCall(500, () => {
      icon.cardCount.setColor(originalColor);
    });
  }

  private getPlayerColor(playerIndex: number): number {
    const palette = PLAYER_ICON_CONFIG.PLAYER_PALETTE;
    return palette[playerIndex % palette.length];
  }

  private drawCardCountBadge(
    bg: Phaser.GameObjects.Graphics,
    text: Phaser.GameObjects.Text,
  ): void {
    const { PADDING_X, PADDING_Y, CORNER_RADIUS, BG_COLOR, BG_ALPHA } =
      PLAYER_ICON_CONFIG.CARD_COUNT;

    const width = text.width + PADDING_X * 2;
    const height = text.height + PADDING_Y * 2;

    bg.clear();
    bg.fillStyle(BG_COLOR, BG_ALPHA);
    bg.fillRoundedRect(-width / 2, -height / 2, width, height, CORNER_RADIUS);
  }

  // ===========================================================================
  // PUBLIC API - QUERIES
  // ===========================================================================

  /**
   * Get icon for a specific player
   */
  getIcon(playerIndex: number): PlayerIcon | undefined {
    return this.playerIcons.get(playerIndex);
  }

  /**
   * Check if icons have been created
   */
  hasIcons(): boolean {
    return this.playerIcons.size > 0 || this.selfIcon !== null;
  }

  /**
   * Get all player indices with icons
   */
  getPlayerIndices(): number[] {
    return Array.from(this.playerIcons.keys());
  }

  // ===========================================================================
  // PUBLIC API - CLEANUP
  // ===========================================================================

  /**
   * Remove a specific player's icon
   */
   removeIcon(playerIndex: number): void {
     const icon = this.playerIcons.get(playerIndex);
     if (!icon) return;

     this.scene.tweens.killTweensOf(icon.innerGlow);
     if (icon.predictionCrown) this.scene.tweens.killTweensOf(icon.predictionCrown);
     if (icon.predictionStreakText) this.scene.tweens.killTweensOf(icon.predictionStreakText);
     icon.circle.removeAllListeners();
     icon.container.destroy();
     this.playerIcons.delete(playerIndex);
   }

  private resolveTensionState(handSize: number): TensionState {
    //if (HALO_DEBUG_STATE !== "SAFE") return HALO_DEBUG_STATE; // TEMP DEBUG
    if (handSize === 1) return "PANIC";
    if (handSize === 2) return "WARNING";
    return "SAFE";
  }
  private createInnerGlow(): Phaser.GameObjects.Arc {
    return this.scene.add.circle(
      0,
      0,
      PLAYER_ICON_CONFIG.CIRCLE_RADIUS - PLAYER_ICON_CONFIG.INNER_RADIUS_OFFSET,
      0x000000,
      0,
    );
  }

  private applyHaloState(
    target: { innerGlow: Phaser.GameObjects.Arc; haloState: TensionState },
    state: TensionState,
  ): void {
    if (target.haloState === state) return;
    target.haloState = state;

    this.scene.tweens.killTweensOf(target.innerGlow);

    if (state === "SAFE") {
      target.innerGlow.setAlpha(0);
      return;
    }

    const { color, cycleMs } = PLAYER_ICON_CONFIG.HALO[state];
    target.innerGlow.setFillStyle(color);
    target.innerGlow.setAlpha(0.15);

    this.scene.tweens.add({
      targets: target.innerGlow,
      alpha: { from: 0.15, to: 0.65 },
      duration: cycleMs / 2,
      yoyo: true,
      repeat: -1,
      ease: "Sine.easeInOut",
    });
  }

  private ensureAvatarImage(
     icon: { container: Phaser.GameObjects.Container; circle: Phaser.GameObjects.Arc },
     player: PlayerDisplayInfo,
   ): void {
     const key = player.avatarUrl
       ? `avatar_${player.id}`
       : player.isBot
         ? "bot_avatar"
        : "human_avatar";
    if (!this.scene.textures.exists(key)) return;
     if (icon.container.getByName(`avatar_img_${player.id}`)) return;

     const img = this.scene.add
       .image(0, 0, key)
       .setDisplaySize(
         PLAYER_ICON_CONFIG.CIRCLE_RADIUS * 2,
         PLAYER_ICON_CONFIG.CIRCLE_RADIUS * 2,
       )
       .setName(`avatar_img_${player.id}`);
     const circleIdx = icon.container.getIndex(icon.circle);
     icon.container.addAt(img, circleIdx);
     icon.circle.setFillStyle(icon.circle.fillColor, 0);
   }



  /**
   * Destroy all icons and clean up
   */
  destroy(): void {
    this.loadedAvatarIds.clear();
    this.avatarGeneration++;
    this.playerIcons.forEach((icon) => {
      if (icon.audioBadge) icon.audioBadge.destroy();

      this.scene.tweens.killTweensOf(icon.innerGlow);
      if (icon.predictionCrown) this.scene.tweens.killTweensOf(icon.predictionCrown);
      if (icon.predictionStreakText) this.scene.tweens.killTweensOf(icon.predictionStreakText);
      icon.circle.removeAllListeners();
      icon.container.destroy();
    });
    this.playerIcons.clear();
    if (this.selfIcon) {
      this.scene.tweens.killTweensOf(this.selfIcon.innerGlow);
      if (this.selfIcon.predictionCrown) this.scene.tweens.killTweensOf(this.selfIcon.predictionCrown);
        if (this.selfIcon.predictionStreakText) this.scene.tweens.killTweensOf(this.selfIcon.predictionStreakText);
      this.selfIcon.circle.removeAllListeners();
      this.selfIcon.container.destroy();
      this.selfIcon = null;
    }
  }

  // ===========================================================================
  // PRIVATE HELPERS
  // ===========================================================================

  /**
   * Apply current player styling to circle
   */
   private setCurrentPlayerStyle(
     circle: Phaser.GameObjects.Arc,
     isCurrent: boolean,
   ): void {
     circle.setStrokeStyle(
       isCurrent ? 4 : 3,
       isCurrent
         ? PLAYER_ICON_CONFIG.CIRCLE_STROKE_ACTIVE
         : PLAYER_ICON_CONFIG.CIRCLE_STROKE,
     );
   }

  /**
   * Truncate long names with ellipsis
   */
  private truncateName(name: string, maxLength: number = 6): string {
    const chars = Array.from(name); // code points, not UTF-16 units
    if (chars.length <= maxLength) return name;
    return chars.slice(0, maxLength - 1).join("") + "…";
  }
}

// =============================================================================
// HORN DRAWING HELPERS
// =============================================================================

/** Parallel diagonal hatch inside a rectangular region. */
function drawParallelHatch(
  g: Phaser.GameObjects.Graphics,
  rx: number, ry: number, rw: number, rh: number,
  spacing: number,
): void {
  for (let ox = -rh; ox < rw; ox += spacing) {
    const x1 = Phaser.Math.Clamp(rx + ox, rx, rx + rw);
    const y1 = ry + Math.max(0, -ox);
    const x2 = Phaser.Math.Clamp(rx + ox + rh, rx, rx + rw);
    const y2 = ry + rh - Math.max(0, rw - (ox + rh));
    g.beginPath();
    g.moveTo(x1, y1);
    g.lineTo(x2, y2);
    g.strokePath();
  }
}

/** Cross-hatched band tracing a line, tapering in thickness. */
function drawCrossHatchBand(
  g: Phaser.GameObjects.Graphics,
  from: { x: number; y: number },
  to: { x: number; y: number },
  bandStart: number,
  bandEnd: number,
  spacing: number,
): void {
  const steps = Math.floor(
    Phaser.Math.Distance.Between(from.x, from.y, to.x, to.y) / spacing,
  );
  const dx = to.x - from.x, dy = to.y - from.y;
  const nx = -dy, ny = dx;
  const nLen = Math.hypot(nx, ny) || 1;

  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const bandW = Phaser.Math.Linear(bandStart, bandEnd, t);
    const px = from.x + dx * t;
    const py = from.y + dy * t;

    g.beginPath();
    g.moveTo(px, py);
    g.lineTo(px + (nx / nLen) * bandW * 0.6, py + (ny / nLen) * bandW);
    g.strokePath();

    g.beginPath();
    g.moveTo(px + (nx / nLen) * bandW, py + (ny / nLen) * bandW);
    g.lineTo(px + (nx / nLen) * bandW * 0.4, py);
    g.strokePath();
  }
}
