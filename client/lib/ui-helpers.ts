// client/lib/ui-helpers.ts
import * as Phaser from "phaser";
import { COLORS } from "../scenes/common";
import { FONT_FAMILIES } from "./fonts";

/**
 * Helper functions for creating common UI elements
 */
export class UIHelpers {
  /**
   * Create a styled button
   */
   static createButton(
     scene: Phaser.Scene,
     x: number,
     y: number,
     text: string,
     color: string | number = COLORS.PRIMARY,
     width: number = 400,
     height: number = 70,
     options?: {
       fillColor?: number;        // default: 0x000000 (was 0x2e8b57 — this is the bug fix)
       fillAlpha?: number;        // default: 0.8
       borderWidth?: number;      // default: 3
       circle?: boolean;          // circular variant for arrow buttons
       disabled?: boolean;        // disables + dims
       noScale?: boolean;         // skip scale tween on hover (for meld button)
       textStyle?: Phaser.Types.GameObjects.Text.TextStyle;
     },
   ): Phaser.GameObjects.Container {
     const container = scene.add.container(x, y);

    // Convert hex string to number if needed
    const colorNum =
      typeof color === "string" ? parseInt(color.replace("#", "0x")) : color;

    const fillColor = options?.fillColor ?? 0x000000;
    const fillAlpha = options?.fillAlpha ?? 0.8;
    const borderWidth = options?.borderWidth ?? 3;
    const cornerRadius = 14;

    // Soft drop shadow, drawn once and never redrawn — gives the button lift off the felt
    let shadow: Phaser.GameObjects.Graphics | Phaser.GameObjects.Arc;
    if (options?.circle) {
      shadow = scene.add.circle(0, 4, Math.min(width, height) / 2, 0x000000, 0.35);
    } else {
      const shadowG = scene.add.graphics();
      shadowG.fillStyle(0x000000, 0.35);
      shadowG.fillRoundedRect(-width / 2, -height / 2 + 4, width, height, cornerRadius);
      shadow = shadowG;
    }

    // Soft outer glow ring, layered rings of decreasing alpha fading outward from the border
    const glowLayers = 5;
    const glowRings: Phaser.GameObjects.Arc[] = [];
    if (options?.circle) {
      const radius = Math.min(width, height) / 2;
      for (let i = glowLayers; i >= 1; i--) {
        const ring = scene.add.circle(0, 0, radius + i * 3, 0x000000, 0);
        ring.setStrokeStyle(3, colorNum, 0.05 * (glowLayers - i + 1));
        glowRings.push(ring);
      }
    }

    // Background — Graphics for rounded rect, Arc for circular (arrow buttons)
    let bg: Phaser.GameObjects.Graphics | Phaser.GameObjects.Arc;
    if (options?.circle) {
      bg = scene.add.circle(0, 0, Math.min(width, height) / 2, fillColor, fillAlpha);
      (bg as Phaser.GameObjects.Arc).setStrokeStyle(borderWidth, colorNum, 0.9);
    } else {
      bg = scene.add.graphics();
      const drawBg = (g: Phaser.GameObjects.Graphics, fill: number, alpha: number, border: number) => {
        g.clear();
        // Soft outer glow — several fading rounded-rect outlines behind the button
        for (let i = glowLayers; i >= 1; i--) {
          g.lineStyle(3, border, 0.05 * (glowLayers - i + 1));
          g.strokeRoundedRect(
            -width / 2 - i * 2,
            -height / 2 - i * 2,
            width + i * 4,
            height + i * 4,
            cornerRadius + i * 2,
          );
        }
        // Flat fill
        g.fillStyle(fill, alpha);
        g.fillRoundedRect(-width / 2, -height / 2, width, height, cornerRadius);
        // Border
        g.lineStyle(borderWidth, border, 0.9);
        g.strokeRoundedRect(-width / 2, -height / 2, width, height, cornerRadius);
        // Glossy top-edge highlight for a bit of polish
        g.lineStyle(1.5, 0xffffff, 0.18);
        g.beginPath();
        g.arc(
          -width / 2 + cornerRadius,
          -height / 2 + cornerRadius,
          cornerRadius - 2,
          Phaser.Math.DegToRad(180),
          Phaser.Math.DegToRad(270),
        );
        g.arc(
          width / 2 - cornerRadius,
          -height / 2 + cornerRadius,
          cornerRadius - 2,
          Phaser.Math.DegToRad(270),
          Phaser.Math.DegToRad(360),
        );
        g.strokePath();
      };
      (bg as Phaser.GameObjects.Graphics & { _draw: Function })._draw = drawBg;
      drawBg(bg, fillColor, fillAlpha, colorNum);
    }

    // Text, with a soft shadow so it lifts off the button rather than sitting flat
    const label = scene.add
      .text(0, 0, text, {
        fontSize: `${Math.floor(height * 0.4)}px`,
        fontFamily: FONT_FAMILIES.heading,
        color: "#ffffff",
      })
      .setOrigin(0.5)
      .setShadow(0, 2, "rgba(0,0,0,0.5)", 2, true, true);

    container.add([shadow, ...glowRings, bg, label]);
    container.setSize(width, height);
    container.setInteractive({ useHandCursor: true });

    const hoverScale = options?.noScale ? 1 : 1.05;
    const pressScale = Math.max(0.94, hoverScale - 0.08);

    // Hover effect
    container.on("pointerover", () => {
      if (options?.circle) {
        (bg as Phaser.GameObjects.Arc).setFillStyle(colorNum, 0.3);
        glowRings.forEach((ring) => scene.tweens.add({ targets: ring, alpha: 1.6, duration: 120 }));
      } else {
        (bg as any)._draw(bg as Phaser.GameObjects.Graphics, colorNum, 0.3, colorNum);
      }
      scene.tweens.add({
        targets: container,
        scaleX: hoverScale,
        scaleY: hoverScale,
        duration: 120,
        ease: "Power2",
      });
    });

    container.on("pointerout", () => {
      if (options?.circle) {
        (bg as Phaser.GameObjects.Arc).setFillStyle(fillColor, fillAlpha);
        glowRings.forEach((ring) => scene.tweens.add({ targets: ring, alpha: 1, duration: 120 }));
      } else {
        (bg as any)._draw(bg as Phaser.GameObjects.Graphics, fillColor, fillAlpha, colorNum);
      }
      scene.tweens.add({
        targets: container,
        scaleX: 1,
        scaleY: 1,
        duration: 120,
        ease: "Power2",
      });
    });

    // Tactile press feedback — a quick squash on down, springing back on release
    container.on("pointerdown", () => {
      scene.tweens.add({
        targets: container,
        scaleX: pressScale,
        scaleY: pressScale,
        duration: 70,
        ease: "Power2",
      });
    });

    container.on("pointerup", () => {
      scene.tweens.add({
        targets: container,
        scaleX: hoverScale,
        scaleY: hoverScale,
        duration: 90,
        ease: "Back.easeOut",
      });
    });

    // Store references
    (container as any).background = bg;
     (container as any).label = label;

     (container as any).setDisabled = (disabled: boolean) => {
       if (disabled) {
         container.disableInteractive();
         container.setAlpha(0.5);
       } else {
         container.setInteractive({ useHandCursor: true });
         container.setAlpha(1);
       }
     };

    return container;
  }

  /**
   * Create a text input field using DOM
   */
  static createTextInput(
    scene: Phaser.Scene,
    x: number,
    y: number,
    placeholder: string,
    id: string,
    width: number = 300,
    height: number = 50,
    maxLength: number = 20,
  ): Phaser.GameObjects.DOMElement {
    return scene.add.dom(x, y).createFromHTML(`
      <input type="text"
             id="${id}"
             placeholder="${placeholder}"
             maxlength="${maxLength}"
             style="
               width: ${width}px;
               height: ${height}px;
               font-size: ${Math.floor(height * 0.5)}px;
               text-align: center;
               border: 2px solid #4CAF50;
               border-radius: 8px;
               background: #1a1a1a;
               color: white;
               padding: 8px;
             ">
    `);
  }

  /**
   * Show a toast message
   */
  static showToast(
    scene: Phaser.Scene,
    message: string,
    duration: number = 2000,
    color: number = COLORS.SUCCESS,
  ): Phaser.GameObjects.Text {
    const text = scene.add
      .text(scene.scale.width / 2, scene.scale.height - 50, message, {
        fontSize: "24px",
        fontFamily: FONT_FAMILIES.data,
        color: "#ffffff",
        backgroundColor: `#${color.toString(16).padStart(6, "0")}`,
        padding: { x: 20, y: 10 },
      })
      .setOrigin(0.5)
      .setDepth(1000);

    scene.tweens.add({
      targets: text,
      alpha: 0,
      y: text.y - 30,
      duration: duration,
      ease: "Power2",
      onComplete: () => text.destroy(),
    });

    return text;
  }

  /**
   * Create a modal dialog
   */
  static createModal(
    scene: Phaser.Scene,
    title: string,
    message: string,
    buttons: Array<{ text: string; callback: () => void; color?: number }>,
  ): Phaser.GameObjects.Container {
    const { width, height } = scene.scale;
    const container = scene.add.container(0, 0).setDepth(2000);

    // Overlay
    const overlay = scene.add.rectangle(
      width / 2,
      height / 2,
      width,
      height,
      0x000000,
      0.8,
    );
    overlay.setInteractive();

    // Modal background
    const modalWidth = Math.min(600, width * 0.9);
    const modalHeight = Math.min(400, height * 0.7);
    const modal = scene.add.rectangle(
      width / 2,
      height / 2,
      modalWidth,
      modalHeight,
      0x1a1a1a,
    );
    modal.setStrokeStyle(3, COLORS.PRIMARY);

    // Title
    const titleText = scene.add
      .text(width / 2, height / 2 - modalHeight / 3, title, {
        fontSize: "36px",
        fontFamily: FONT_FAMILIES.heading,
        color: "#ffffff",
        fontStyle: "bold",
      })
      .setOrigin(0.5);

    // Message
    const messageText = scene.add
      .text(width / 2, height / 2, message, {
        fontSize: "24px",
        fontFamily: FONT_FAMILIES.data,
        color: "#cccccc",
        align: "center",
        wordWrap: { width: modalWidth - 40 },
      })
      .setOrigin(0.5);

    container.add([overlay, modal, titleText, messageText]);

    // Buttons
    const buttonY = height / 2 + modalHeight / 3.5;
    const buttonSpacing = modalWidth / (buttons.length + 1);

    buttons.forEach((btn, index) => {
      const x = width / 2 - 150 + index * 300;
      const button = this.createButton(
        scene,
        x,
        buttonY,
        btn.text,
        btn.color || COLORS.PRIMARY,
        200,
        60,
      );

      button.on("pointerup", () => {
        btn.callback();
        container.destroy();
      });

      container.add(button);
    });

    return container;
  }

  /**
   * Create a loading spinner
   */
  static createLoadingSpinner(
    scene: Phaser.Scene,
    x: number,
    y: number,
    size: number = 50,
  ): Phaser.GameObjects.Container {
    const container = scene.add.container(x, y);

    // Create circle segments
    const segments = 8;
    for (let i = 0; i < segments; i++) {
      const angle = (i / segments) * Math.PI * 2;
      const x = Math.cos(angle) * size;
      const y = Math.sin(angle) * size;

      const segment = scene.add.circle(x, y, 4, 0xffffff, 1 - i / segments);
      container.add(segment);
    }

    // Rotate animation
    scene.tweens.add({
      targets: container,
      angle: 360,
      duration: 100,
      repeat: -1,
      ease: "Linear",
    });

    return container;
  }

  /**
   * Create a progress bar
   */
  static createProgressBar(
    scene: Phaser.Scene,
    x: number,
    y: number,
    width: number,
    height: number,
    fillColor: number = COLORS.SUCCESS,
  ): {
    container: Phaser.GameObjects.Container;
    setProgress: (value: number) => void;
  } {
    const container = scene.add.container(x, y);

    // Background
    const bg = scene.add.rectangle(0, 0, width, height, 0x333333);
    bg.setStrokeStyle(2, 0x666666);

    // Fill
    const fill = scene.add.rectangle(-width / 2, 0, 0, height, fillColor);
    fill.setOrigin(0, 0.5);

    container.add([bg, fill]);

    const setProgress = (value: number) => {
      value = Phaser.Math.Clamp(value, 0, 1);
      scene.tweens.add({
        targets: fill,
        width: width * value,
        duration: 200,
        ease: "Power2",
      });
    };

    return { container, setProgress };
  }

  /**
   * Create a player info card
   */
  static createPlayerCard(
    scene: Phaser.Scene,
    x: number,
    y: number,
    playerName: string,
    isActive: boolean = false,
    cardCount: number = 0,
    score: number = 0,
  ): Phaser.GameObjects.Container {
    const container = scene.add.container(x, y);

    const width = 250;
    const height = 100;

    // Background
    const bg = scene.add.rectangle(0, 0, width, height, 0x1a1a1a, 0.9);
    bg.setStrokeStyle(3, isActive ? COLORS.SUCCESS : 0x333333);

    // Name
    const nameText = scene.add
      .text(-width / 2 + 10, -height / 2 + 15, playerName, {
        fontSize: "24px",
        fontFamily: FONT_FAMILIES.heading,
        color: isActive ? "#4CAF50" : "#ffffff",
        fontStyle: "bold",
      })
      .setOrigin(0);

    // Card count
    const cardText = scene.add
      .text(-width / 2 + 10, 0, `🃏 ${cardCount} cards`, {
        fontSize: "18px",
        fontFamily: FONT_FAMILIES.data,
        color: "#cccccc",
      })
      .setOrigin(0);

    // Score
    const scoreText = scene.add
      .text(-width / 2 + 10, height / 2 - 15, `Score: ${score}`, {
        fontSize: "18px",
        fontFamily: FONT_FAMILIES.data,
        color: score >= 0 ? "#4CAF50" : "#F44336",
      })
      .setOrigin(0, 1);

    container.add([bg, nameText, cardText, scoreText]);

    // Store references for updates
    (container as any).updateInfo = (
      name: string,
      active: boolean,
      cards: number,
      scr: number,
    ) => {
      nameText.setText(name);
      nameText.setColor(active ? "#4CAF50" : "#ffffff");
      cardText.setText(`🃏 ${cards} cards`);
      scoreText.setText(`Score: ${scr}`);
      scoreText.setColor(scr >= 0 ? "#4CAF50" : "#F44336");
      bg.setStrokeStyle(3, active ? COLORS.SUCCESS : 0x333333);
    };

    return container;
  }

  /**
   * Shake effect for errors
   */
  static shake(
    scene: Phaser.Scene,
    target: Phaser.GameObjects.GameObject,
  ): void {
    scene.tweens.add({
      targets: target,
      x: (target as any).x + 10,
      duration: 50,
      yoyo: true,
      repeat: 3,
      ease: "Power2",
    });
  }

  /**
   * Pulse effect for emphasis
   */
  static pulse(
    scene: Phaser.Scene,
    target: Phaser.GameObjects.GameObject,
    scale: number = 1.1,
  ): void {
    scene.tweens.add({
      targets: target,
      scaleX: scale,
      scaleY: scale,
      duration: 300,
      yoyo: true,
      ease: "Sine.easeInOut",
    });
  }

  /**
   * Fade in animation
   */
  static fadeIn(
    scene: Phaser.Scene,
    target: Phaser.GameObjects.GameObject,
    duration: number = 500,
  ): void {
    (target as any).alpha = 0;
    scene.tweens.add({
      targets: target,
      alpha: 1,
      duration,
      ease: "Power2",
    });
  }

  /**
   * Fade out animation
   */
  static fadeOut(
    scene: Phaser.Scene,
    target: Phaser.GameObjects.GameObject,
    duration: number = 500,
    destroy: boolean = true,
  ): void {
    scene.tweens.add({
      targets: target,
      alpha: 0,
      duration,
      ease: "Power2",
      onComplete: () => {
        if (destroy) {
          target.destroy();
        }
      },
    });
  }

  /**
   * Slide in from side
   */
  static slideIn(
    scene: Phaser.Scene,
    target: Phaser.GameObjects.GameObject,
    from: "left" | "right" | "top" | "bottom",
    duration: number = 500,
  ): void {
    const startPos: any = {};
    const endPos: any = {};

    switch (from) {
      case "left":
        startPos.x = -(target as any).x - 100;
        endPos.x = (target as any).x;
        break;
      case "right":
        startPos.x = scene.scale.width + 100;
        endPos.x = (target as any).x;
        break;
      case "top":
        startPos.y = -(target as any).y - 100;
        endPos.y = (target as any).y;
        break;
      case "bottom":
        startPos.y = scene.scale.height + 100;
        endPos.y = (target as any).y;
        break;
    }

    Object.assign(target, startPos);
    scene.tweens.add({
      targets: target,
      ...endPos,
      duration,
      ease: "Back.easeOut",
    });
  }
}
