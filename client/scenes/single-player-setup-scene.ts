import * as Phaser from "phaser";
import { SCENE_KEYS } from "./common";
import { LayoutManager, LayoutMetrics } from "../lib/layout-manager";
import { GAME_CONFIG } from "@shared/index";
import { FONT_FAMILIES } from "../lib/fonts";
import { GameScene } from "./game-scene";
import { UIHelpers } from "../lib/ui-helpers";

/**
 * Single Player Setup Scene - Configure AI players and game rounds
 * Matches the Lobby Scene's minimal, clean UI style
 */
export class SinglePlayerSetupScene extends Phaser.Scene {
  // Design Resolution constants - Ensure these match your Game Scene
  private layoutManager!: LayoutManager;

  private titleText!: Phaser.GameObjects.Text;
  private aiLabel!: Phaser.GameObjects.Text;
  private aiText!: Phaser.GameObjects.Text;
  private aiLeftArrow!: Phaser.GameObjects.Container;
  private aiRightArrow!: Phaser.GameObjects.Container;

  private roundsLabel!: Phaser.GameObjects.Text;
  private roundsText!: Phaser.GameObjects.Text;
  private roundsLeftArrow!: Phaser.GameObjects.Container;
  private roundsRightArrow!: Phaser.GameObjects.Container;

  private startBtn!: Phaser.GameObjects.Container;
  private backBtn!: Phaser.GameObjects.Container;

  private readonly CONFIG = {
    colors: {
      background: 0x2e8b57,
      text: "#ffffff",
      accent: "#FFD700",
      disabled: "#666666",
      primary: "#4CAF50",
      secondary: "#2196F3",
    },
    animation: {
      hoverScale: 100,
    },
  };

  private selectedAICount: number = 2;
  private selectedRounds: number = 3;

  constructor() {
    super({ key: SCENE_KEYS.SINGLE_PLAYER_SETUP });
  }

  create(): void {
    this.layoutManager = new LayoutManager(this.scale.width, this.scale.height);

    //this.createBackground(metrics);
    this.createBackground();

    this.createTitle();
    this.createAISelection();
    this.createRoundsSelection();
    this.createActionButtons();

    this.refreshLayout();

    this.events.once(Phaser.Scenes.Events.SHUTDOWN, this.shutdown, this);

    this.scale.on("resize", this.handleResize, this);
  }
  shutdown(): void {
    this.scale.off("resize", this.handleResize, this);
  }

  // ==========================================================================
  // SCALING LOGIC
  // ==========================================================================

  private handleResize(gameSize: Phaser.Structs.Size): void {
    if (!this.scene.isActive()) return;
    // Update layout manager with new screen dimensions
    this.layoutManager.resize(this.scale.width, this.scale.height);
    this.refreshLayout();
  }

  // ==========================================================================
  // UI CREATION
  // ==========================================================================

  private refreshLayout(): void {
    if (!this.titleText) {
      return;
    }

    const metrics = this.layoutManager.getMetrics();
    const safe = metrics.safeZone;
    const fontSize = metrics.fontSize;
    const uiScale = metrics.uiScale;

    const x = safe.centerX;
    const y = safe.centerY;


    // Helper to update text
    const updText = (
      txt: Phaser.GameObjects.Text,
      designX: number,
      designY: number,
      newSize: number,
    ) => {
      const x = designX;
      const y = designY;
      if (!txt) return; // Critical safety check
      txt.setPosition(x, y).setFontSize(newSize);
    };

    // Helper to update arrow
    const updArrow = (
      arr: Phaser.GameObjects.Container,
      designX: number,
      designY: number,
    ) => {
      arr.setPosition(designX, designY);
    };

    const updBtn = (
      btn: Phaser.GameObjects.Container,
      designX: number,
      designY: number,
      _isLarge: boolean,
    ) => {
      btn.setPosition(designX, designY);
    };

    const titleY = safe.top + safe.height * 0.2;
    const sectionY1 = safe.top + safe.height * 0.4;
    const sectionY2 = safe.top + safe.height * 0.6;
    const buttonY = safe.bottom - safe.height * 0.2;
    const arrowOffset = safe.width * 0.08;
    const labelOffset = safe.height * 0.04;
    const valueOffset = safe.height * 0.02;

    // 1. Title
    updText(this.titleText, safe.centerX, titleY, fontSize.large);

    // 2. AI Section
    updText(
      this.aiLabel,
      safe.centerX,
      sectionY1 - labelOffset,
      fontSize.normal,
    );
    updText(
      this.aiText,
      safe.centerX,
      sectionY1 + valueOffset,
      fontSize.normal,
    );
    updArrow(this.aiLeftArrow, safe.centerX - arrowOffset, sectionY1 + 20);
    updArrow(this.aiRightArrow, safe.centerX + arrowOffset, sectionY1 + 20);

    // 3. Rounds Section
    updText(
      this.roundsLabel,
      safe.centerX,
      sectionY2 - labelOffset,
      fontSize.normal,
    );
    updText(
      this.roundsText,
      safe.centerX,
      sectionY2 + valueOffset,
      fontSize.normal,
    );
    updArrow(this.roundsLeftArrow, safe.centerX - arrowOffset, sectionY2 + 20);
    updArrow(this.roundsRightArrow, safe.centerX + arrowOffset, sectionY2 + 20);

    // 4. Buttons (Re-use logic from MenuScene or do manually)

    updBtn(this.startBtn, safe.centerX, buttonY, true);
    updBtn(
      this.backBtn,
      safe.left + safe.width * 0.05,
      safe.top + safe.height * 0.1,
      false,
    );
  }

  private createBackground(): void {
    this.add.rectangle(
      this.scale.width / 2,
      this.scale.height / 2,
      this.scale.width,
      this.scale.height,
      this.CONFIG.colors.background,
    );
  }

  private createTitle(): void {
    this.titleText = this.add.text(0, 0, "Single Player Setup", {
      fontFamily: FONT_FAMILIES.heading,
      color: this.CONFIG.colors.text,
      fontStyle: "bold",
    });
    this.titleText.setOrigin(0.5);
  }

  private createAISelection(): void {
    this.aiLabel = this.add
      .text(0, 0, "BROJ BOTOVA:", {
        fontFamily: FONT_FAMILIES.data,
        color: this.CONFIG.colors.text,
      })
      .setOrigin(0.5);

    this.aiText = this.add
      .text(0, 0, `${this.selectedAICount}`, {
        fontFamily: FONT_FAMILIES.data,
        color: this.CONFIG.colors.accent,
        fontStyle: "bold",
      })
      .setOrigin(0.5);

    const radius = this.layoutManager.getMetrics().gap * 0.8;
      this.aiRightArrow = UIHelpers.createButton(
        this, 0, 0, "→",
        "#4CAF50",
        radius * 2, radius * 2,
        { circle: true, disabled: this.selectedAICount >= 5 },
      );
      this.aiRightArrow.on("pointerup", () => this.increaseAICount());

      this.aiLeftArrow = UIHelpers.createButton(
        this, 0, 0, "←",
        "#4CAF50",
        radius * 2, radius * 2,
        { circle: true, disabled: this.selectedAICount <= 1 },
      );
      this.aiLeftArrow.on("pointerup", () => this.decreaseAICount());
  }

  private createRoundsSelection(): void {
    this.roundsLabel = this.add.text(0, 0, "BROJ RUNDI:", {
      fontFamily: FONT_FAMILIES.data,
      color: this.CONFIG.colors.text,
    });
    this.roundsLabel.setOrigin(0.5);

    this.roundsText = this.add.text(0, 0, `${this.selectedRounds}`, {
      fontFamily: FONT_FAMILIES.data,
      color: this.CONFIG.colors.accent,
      fontStyle: "bold",
    });
    this.roundsText.setOrigin(0.5);

    const radius = this.layoutManager.getMetrics().gap * 0.8;
    this.roundsLeftArrow = UIHelpers.createButton(
      this, 0, 0, "←",
      "#4CAF50",
      radius * 2, radius * 2,
      { circle: true, disabled: false },
    );
    this.roundsLeftArrow.on("pointerup", () => this.decreaseRounds());

    this.roundsRightArrow = UIHelpers.createButton(
      this, 0, 0,"→",
      "#4CAF50",
      radius * 2, radius * 2,
      { circle: true, disabled: false },
    );
    this.roundsRightArrow.on("pointerup", () => this.increaseRounds());
  }

  private createActionButtons(): void {
    const m = this.layoutManager.getMetrics();
    this.startBtn = UIHelpers.createButton(
      this,
      0, 0,
      "🎮 Start Game",
      this.CONFIG.colors.primary,
      m.button.width,
      m.button.height,
    );
    this.startBtn.on("pointerup", () => this.startGame())
    this.backBtn = UIHelpers.createButton(
      this,
      0, 0,
      "← Back",
      this.CONFIG.colors.disabled,
      Math.round(m.button.width * 0.6),
      Math.round(m.button.height * 0.6),
    );
    this.backBtn.on("pointerup", () => this.goBack())
  }

  private increaseAICount(): void {
    if (this.selectedAICount < 5) {
      this.selectedAICount++;
      //this.scene.restart();
      this.aiText.setText(`${this.selectedAICount}`);
    }
  }

  private decreaseAICount(): void {
    if (this.selectedAICount > 1) {
      this.selectedAICount--;
      //this.scene.restart();
      this.aiText.setText(`${this.selectedAICount}`);
    }
  }

  private increaseRounds(): void {
    if (this.selectedRounds < GAME_CONFIG.MAX_ROUNDS) {
      this.selectedRounds++;
      this.updateRoundsDisplay();
    }
  }

  private decreaseRounds(): void {
    if (this.selectedRounds > 1) {
      this.selectedRounds--;
      this.updateRoundsDisplay();
    }
  }

  private updateRoundsDisplay(): void {
    this.roundsText.setText(`${this.selectedRounds}`);
  }

  private startGame(): void {
      const existing = this.scene.get(SCENE_KEYS.GAME);
      if (existing) {
          this.scene.stop(SCENE_KEYS.GAME);
          this.scene.remove(SCENE_KEYS.GAME);
      }
      this.scene.add(SCENE_KEYS.GAME, GameScene);
      this.scene.start(SCENE_KEYS.GAME, {
          isMultiplayer: false,
          gameConfig: {
              maxPlayers: this.selectedAICount + 1,
              rounds: this.selectedRounds,
              aiCount: this.selectedAICount,
          },
      });
  }

  private goBack(): void {
    this.scene.start(SCENE_KEYS.MENU);
  }
}
