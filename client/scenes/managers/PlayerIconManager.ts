// client/scenes/managers/PlayerIconManager.ts
import * as Phaser from "phaser";
import { DEPTHS } from "../common";
import { LayoutMetrics } from "../../lib/layout-manager";
import { FONT_FAMILIES } from "../../lib/fonts";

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
    OFFSET_Y: -22,        // sits just above the name text, inside the circle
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
  score?: number;
  predictionStreak?: number;
}

export type TensionState = "SAFE" | "WARNING" | "PANIC";

export interface SelfPlayerIcon {
  playerIndex: number;
  container: Phaser.GameObjects.Container;
  circle: Phaser.GameObjects.Arc;
  nameText: Phaser.GameObjects.Text;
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
  cardCount: Phaser.GameObjects.Text;
  cardCountBg: Phaser.GameObjects.Graphics;
  meldIndicator: Phaser.GameObjects.Arc;
  viewIndicator: Phaser.GameObjects.Image;
  innerGlow: Phaser.GameObjects.Arc;
  haloState: TensionState;
  predictionCrown?: Phaser.GameObjects.Text;
  predictionStreakText?: Phaser.GameObjects.Text;
}

export interface PlayerIconManagerConfig {
  getPlayersInfo: () => PlayerDisplayInfo[];
  onPlayerClick?: (playerIndex: number) => void;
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



  constructor(scene: Phaser.Scene, config: PlayerIconManagerConfig) {
    this.scene = scene;
    this.config = config;
  }

  // ===========================================================================
  // PUBLIC API - CREATION
  // ===========================================================================

  /**
   * Create player icons for all players (except self)
   */

  createIcons(): void {
    const savedDisconnected = new Set(this.disconnectedPlayers);
    // Clear any existing icons
    this.destroy();

    const players = this.config.getPlayersInfo();

    let iconIndex = 0;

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
    const circle = this.scene.add
      .circle(
        0,
        0,
        PLAYER_ICON_CONFIG.CIRCLE_RADIUS,
        this.getPlayerColor(playerIndex),
        1,
      )
      .setStrokeStyle(3, PLAYER_ICON_CONFIG.CIRCLE_STROKE);

    // Player name
    const nameText = this.scene.add
      .text(0, 0, this.truncateName(player.name), {
        fontSize: PLAYER_ICON_CONFIG.NAME_FONT_SIZE,
        fontFamily: FONT_FAMILIES.heading,
        color: "#ffffff",
        fontStyle: "bold",
      })
      .setOrigin(0.5);

    // Apply current player highlight if needed
    if (player.isCurrentPlayer) {
      this.setCurrentPlayerStyle(circle, true);
    }

    const container = this.scene.add.container(x, y, [
      circle,
      innerGlow,
      nameText,
    ]);
    container.setDepth(DEPTHS.UI);

    return {
      playerIndex,
      container,
      circle,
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
    // Circle avatar
    const circle = this.scene.add
      .circle(
        0,
        0,
        PLAYER_ICON_CONFIG.CIRCLE_RADIUS,
        this.getPlayerColor(playerIndex),
        1,
      )
      .setStrokeStyle(3, PLAYER_ICON_CONFIG.CIRCLE_STROKE);

    // Player name
    const nameText = this.scene.add
      .text(0, 0, this.truncateName(player.name), {
        fontSize: PLAYER_ICON_CONFIG.NAME_FONT_SIZE,
        fontFamily: FONT_FAMILIES.heading,
        color: "#ffffff",
        fontStyle: "bold",
      })
      .setOrigin(0.5);

    // Card count "pill" — rounded background drawn behind a plain text label
      const cardCountBg = this.scene.add.graphics().setPosition(-50, 0);
      const cardCount = this.scene.add
        .text(-50, 0, `${player.handSize}`, {
          fontSize: PLAYER_ICON_CONFIG.COUNT_FONT_SIZE,
          fontFamily: FONT_FAMILIES.data,
          color: "#ffffff",
        })
        .setOrigin(0.5);
      this.drawCardCountBadge(cardCountBg, cardCount);

    const meldIndicator = this.scene.add
      .circle(
        20,
        20,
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

    // Container for all elements
    const container = this.scene.add.container(x, y, [
      circle,
      innerGlow,
      nameText,
      cardCount,
      meldIndicator,
      viewIndicator,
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
      const columnWidth = 140 * uiScale;
        const perColumn = Math.ceil(opponentCount / 2);

        let col2Index = 0;
        let col1Index = 0;

        players.forEach((player, playerIndex) => {
            const container = player.isMe
                ? (this.selfIcon?.container ?? null)
                : (this.playerIcons.get(playerIndex)?.container ?? null);
            if (!container) return;

            container.setScale(uiScale);

            if (player.isMe) {
              container.setPosition(anchorX, anchorY);
              col1Index = 1;
                return;
            }

            if (col1Index < perColumn) {
                const y = anchorY + col1Index * PLAYER_ICON_CONFIG.SPACING * uiScale;
                container.setPosition(anchorX, y);
                col1Index++;
            } else {
                const y = anchorY + col2Index * PLAYER_ICON_CONFIG.SPACING * uiScale;
                container.setPosition(anchorX - columnWidth, y);
                col2Index++;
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
          this.selfIcon.nameText.setText(this.truncateName(player.name));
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

      this.updateIcon(icon, player);
    });
  }

  /**
   * Update a single player's icon
   */
   private updateIcon(icon: PlayerIcon, player: PlayerDisplayInfo): void {
     icon.nameText.setText(this.truncateName(player.name));

     icon.cardCount.setText(`${player.handSize}`);
     this.drawCardCountBadge(icon.cardCountBg, icon.cardCount);

     icon.meldIndicator.setVisible(player.hasOpened);
     icon.viewIndicator.setVisible(
       this.displayedOpponentIndex === icon.playerIndex,
     );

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



  /**
   * Destroy all icons and clean up
   */
  destroy(): void {
    this.playerIcons.forEach((icon) => {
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
