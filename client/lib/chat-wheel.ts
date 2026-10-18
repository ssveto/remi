//This class draws a translucent white dot at the bottom-left of the screen. When you press it, six text options pop out in a quarter-circle arc (up and to the right). Releasing the pointer over an option sends that string via networkManager.sendChatMessage(). Releasing anywhere else just cancels.
import Phaser from "phaser";
import { NetworkManager } from "./network-manager";
import { DEPTHS } from "../scenes/common";
import { FONT_FAMILIES } from "./fonts";
import { getActivePalette } from "./palette";

const WHEEL_OPTIONS = ["Djes", "Ide li?", "LOL", "Mrs", "Botina", "GG"];

const RADIUS = 180;
const PILL_RADIUS = 18;
const TRIGGER_RADIUS = 45;
const PILL_W = 150;
const PILL_H = 46;

const COLUMN_X = -165; // shifts the whole column left, away from the thumb
const COLUMN_Y_STEP = 55; // vertical gap between stacked pills
const COLUMN_BOTTOM_Y = 100; // y of the pill closest to the trigger (index 0)
const PTT_PILL_H = PILL_H + 20;
const PTT_Y = -(TRIGGER_RADIUS + PTT_PILL_H / 2 + 20);

function getOffsetForIndex(i: number, total: number): { x: number; y: number } {
  // Single column, stacked upward — closest option to the trigger at the
  // bottom, furthest option at the top.
  return {
    x: COLUMN_X,
    y: COLUMN_BOTTOM_Y - COLUMN_Y_STEP * i,
  };
}

// Palette — follows the active theme
const COLOR_PILL_STROKE = 0xffffff;
const COLOR_TRIGGER = 0xffffff;

export class ChatWheel {
  /** Pill surface + hover accent, read live from the active palette. */
  private get pill(): number {
    return getActivePalette().surface;
  }
  private get pillHover(): number {
    return getActivePalette().primary;
  }

  private scene: Phaser.Scene;
  private networkManager: NetworkManager;
  private container: Phaser.GameObjects.Container;
  private trigger: Phaser.GameObjects.Arc;
  private triggerRing: Phaser.GameObjects.Arc;
  private options: Array<{
    text: Phaser.GameObjects.Text;
    bg: Phaser.GameObjects.Graphics;
    centerX: number;
    centerY: number;
    container: Phaser.GameObjects.Container;
    label: string;
    hovered: boolean;
  }> = [];
  private isOpen: boolean = false;
  private wheelOptions: string[] = [];
  private chatIcon: Phaser.GameObjects.Text;
  private breatheTween?: Phaser.Tweens.Tween;

  private onStartTalking?: () => void;
  private onStopTalking?: () => void;
  private pttPill: {
    container: Phaser.GameObjects.Container;
    bg: Phaser.GameObjects.Graphics;
    text: Phaser.GameObjects.Text;
    hovered: boolean;
    active: boolean;
  } | null = null;

  private onWheelOpen?: () => void;
  private onWheelClose?: () => void;
  // Stored handler references so we can cleanly remove them in destroy()
  private onPointerUp: () => void;
  private onPointerMove: (pointer: Phaser.Input.Pointer) => void;

  constructor(
    scene: Phaser.Scene,
    x: number,
    y: number,
    networkManager: NetworkManager,
    options?: string[],
    onStartTalking?: () => void,
    onStopTalking?: () => void,
    onWheelOpen?: () => void,
    onWheelClose?: () => void,
  ) {
    this.scene = scene;
    this.networkManager = networkManager;
    this.wheelOptions = options ?? WHEEL_OPTIONS;

    this.onStartTalking = onStartTalking;
    this.onStopTalking = onStopTalking;
    this.onWheelOpen = onWheelOpen;
    this.onWheelClose = onWheelClose;

    this.container = scene.add
      .container(x, y)
      .setDepth(DEPTHS.UI + 10)
      .setVisible(true);

    // Soft outer ring that breathes gently to invite the player to press it
    this.triggerRing = scene.add
      .circle(0, 0, TRIGGER_RADIUS + 6, COLOR_TRIGGER, 0)
      .setStrokeStyle(2, COLOR_TRIGGER, 0.5);
    this.container.add(this.triggerRing);

    // Translucent white trigger dot
    this.trigger = scene.add
      .circle(0, 0, TRIGGER_RADIUS, COLOR_TRIGGER, 0.5)
      .setInteractive({ useHandCursor: true });
    this.container.add(this.trigger);

    this.chatIcon = scene.add
      .text(0, 0, "💬", {
        fontSize: "34px",
        padding: { top: 6, bottom: 2, left: 2, right: 2 },
      })
      .setOrigin(0.5)
      .setAlpha(0.7);
    this.container.add(this.chatIcon);

    this.startBreathing();

    this.wheelOptions.forEach((label, i) => {
      const { x: ox, y: oy } = getOffsetForIndex(i, this.wheelOptions.length);

      const optContainer = scene.add.container(ox, oy).setVisible(false);

      // Drop shadow so pills lift off busy game backgrounds
      const shadow = scene.add.graphics();
      shadow.fillStyle(0x000000, 0.35);
      shadow.fillRoundedRect(
        -PILL_W / 2 + 2,
        -PILL_H / 2 + 4,
        PILL_W,
        PILL_H,
        PILL_RADIUS,
      );
      optContainer.add(shadow);

      const bg = scene.add.graphics();
      optContainer.add(bg);

      // Text is local to optContainer, positioned at its own origin (0,0),
      // NOT at (ox, oy) — it already inherits the container's offset.
      const text = scene.add
        .text(0, 0, label, {
          fontSize: "19px",
          fontFamily: FONT_FAMILIES.data,
          color: "#ffffff",
          align: "center",
        })
        .setOrigin(0.5)
        .setShadow(0, 1, "#000000", 2, false, true);
      optContainer.add(text);

      this.container.add(optContainer);
      this.options.push({
        container: optContainer,
        bg,
        text,
        centerX: ox,
        centerY: oy,
        label,
        hovered: false,
      });

      this.drawPill(bg, this.pill, 0.92, false);
    });

    this.onPointerUp = () => this.handlePointerUp();
    this.onPointerMove = (pointer: Phaser.Input.Pointer) =>
      this.handlePointerMove(pointer);
    // ── PTT pill above trigger ──────────────────────────────────────────
    if (this.onStartTalking) {
      const pttContainer = scene.add.container(0, PTT_Y).setVisible(false);

      const shadow = scene.add.graphics();
      shadow.fillStyle(0x000000, 0.35);
      shadow.fillRoundedRect(
        -PILL_W / 2 + 2,
        -PTT_PILL_H / 2 + 4,
        PILL_W,
        PTT_PILL_H,
        PILL_RADIUS,
      );
      pttContainer.add(shadow);

      const bg = scene.add.graphics();
      pttContainer.add(bg);

      const text = scene.add
        .text(0, 0, "🎤 Drzi da \n   govoris", {
          fontSize: "19px",
          fontFamily: FONT_FAMILIES.data,
          color: "#ffffff",
          align: "center",
        })
        .setOrigin(0.5)
        .setShadow(0, 1, "#000000", 2, false, true);
      pttContainer.add(text);
      const hit = scene.add
        .rectangle(0, 0, PILL_W, PTT_PILL_H, 0x000000, 0)
        .setInteractive();
      pttContainer.add(hit);

      this.container.add(pttContainer);
      this.pttPill = {
        container: pttContainer,
        bg,
        text,
        hovered: false,
        active: false,
      };
      hit.on("pointerdown", () => {
        if (!this.isOpen || !this.pttPill || this.pttPill.active) return;
        this.pttPill.active = true;
        this.onStartTalking?.();
      });
      bg.fillStyle(this.pill, 0.92);
      bg.fillRoundedRect(
        -PILL_W / 2,
        -PTT_PILL_H / 2,
        PILL_W,
        PTT_PILL_H,
        PILL_RADIUS,
      );
    }

    this.setupInput();
  }

  private startBreathing(): void {
    this.breatheTween = this.scene.tweens.add({
      targets: this.triggerRing,
      scale: 1.15,
      alpha: 0.15,
      duration: 1100,
      yoyo: true,
      repeat: -1,
      ease: "Sine.easeInOut",
    });
  }

  private setupInput(): void {
    // Open wheel on press
    this.trigger.on("pointerdown", () => this.open());

    // Global listeners so you can drag outside the dot and still select/release
    this.scene.input.on("pointerup", this.onPointerUp);
    this.scene.input.on("pointermove", this.onPointerMove);
  }

  private open(): void {
    if (this.isOpen) return;
    this.isOpen = true;
    this.trigger.setFillStyle(COLOR_TRIGGER, 0.85);
    this.chatIcon.setAlpha(1);
    this.breatheTween?.pause();
    this.onWheelOpen?.();

    this.options.forEach((opt, i) => {
      opt.hovered = false;
      this.drawPill(opt.bg, this.pill, 0.92, false);
      opt.container.setScale(0).setVisible(true).setAlpha(0);
      this.scene.tweens.add({
        targets: opt.container,
        scaleX: 1,
        scaleY: 1,
        alpha: 1,
        duration: 200,
        delay: i * 25, // slight stagger reads as a "fan out" instead of a pop
        ease: "Back.easeOut",
      });
    });
    if (this.pttPill) {
      this.pttPill.hovered = false;
      this.pttPill.active = false;
      this.pttPill.bg.clear();
      this.pttPill.bg.fillStyle(this.pill, 0.92);
      this.pttPill.bg.fillRoundedRect(
        -PILL_W / 2,
        -PTT_PILL_H / 2,
        PILL_W,
        PTT_PILL_H,
        PILL_RADIUS,
      );
      this.pttPill.container.setScale(0).setVisible(true).setAlpha(0);
      this.scene.tweens.add({
        targets: this.pttPill.container,
        scaleX: 1,
        scaleY: 1,
        alpha: 1,
        duration: 200,
        ease: "Back.easeOut",
      });
    }
  }

  private close(): void {
    this.isOpen = false;
    this.trigger.setFillStyle(COLOR_TRIGGER, 0.5);
    this.chatIcon.setAlpha(0.7);
    this.breatheTween?.resume();

    this.options.forEach((opt) => {
      this.scene.tweens.add({
        targets: opt.container,
        scaleX: 0,
        scaleY: 0,
        alpha: 0,
        duration: 100,
        ease: "Power2",
        onComplete: () => {
          opt.container.setVisible(false);
        },
      });
    });
    if (this.pttPill) {
      if (this.pttPill.active) {
        this.pttPill.active = false;
        this.onStopTalking?.();
      }
      this.scene.tweens.add({
        targets: this.pttPill.container,
        scaleX: 0,
        scaleY: 0,
        alpha: 0,
        duration: 100,
        ease: "Power2",
        onComplete: () => {
          this.pttPill!.container.setVisible(false);
        },
      });
    }
    this.onWheelClose?.();
  }

  private handlePointerUp(): void {
    if (!this.isOpen) return;

    const pointer = this.scene.input.activePointer;
    const localX = pointer.x - this.container.x;
    const localY = pointer.y - this.container.y;

    // Check left-column options first
    for (const opt of this.options) {
      const dx = localX - opt.centerX;
      const dy = localY - opt.centerY;
      if (Math.abs(dx) < PILL_W / 2 && Math.abs(dy) < PILL_H / 2) {
        this.selectOption(opt);
        this.close();
        return;
      }
    }

    this.close();
  }

  private selectOption(opt: (typeof this.options)[number]): void {
    this.networkManager.sendChatMessage(opt.label);

    // Quick confirmation bounce so the tap feels acknowledged before it closes
    this.scene.tweens.add({
      targets: opt.container,
      scaleX: 1.15,
      scaleY: 1.15,
      duration: 60,
      yoyo: true,
      ease: "Sine.easeOut",
    });
  }

  private handlePointerMove(pointer: Phaser.Input.Pointer): void {
    if (!this.isOpen) return;

    const localX = pointer.x - this.container.x;
    const localY = pointer.y - this.container.y;

    this.options.forEach((opt) => {
      const dx = localX - opt.centerX;
      const dy = localY - opt.centerY;
      const hovered = Math.abs(dx) < PILL_W / 2 && Math.abs(dy) < PILL_H / 2;

      if (hovered !== opt.hovered) {
        opt.hovered = hovered;
        this.drawPill(
          opt.bg,
          hovered ? this.pillHover : this.pill,
          0.95,
          hovered,
        );
        this.scene.tweens.add({
          targets: opt.container,
          scaleX: hovered ? 1.08 : 1,
          scaleY: hovered ? 1.08 : 1,
          duration: 90,
          ease: "Sine.easeOut",
        });
      }
    });
    if (this.pttPill) {
      const dx = localX;
      const dy = localY - PTT_Y;
      const hovering =
        Math.abs(dx) < PILL_W / 2 && Math.abs(dy) < PTT_PILL_H / 2;

      if (hovering && pointer.isDown && !this.pttPill.active) {
        this.pttPill.active = true;
        this.onStartTalking?.();
      }

      if (hovering !== this.pttPill.hovered) {
        this.pttPill.hovered = hovering;
        this.pttPill.bg.clear();
        this.pttPill.bg.fillStyle(
          hovering ? this.pillHover : this.pill,
          hovering ? 0.95 : 0.92,
        );
        this.pttPill.bg.fillRoundedRect(
          -PILL_W / 2,
          -PTT_PILL_H / 2,
          PILL_W,
          PTT_PILL_H,
          PILL_RADIUS,
        );
        if (hovering) {
          this.pttPill.bg.lineStyle(2, COLOR_PILL_STROKE, 0.8);
          this.pttPill.bg.strokeRoundedRect(
            -PILL_W / 2,
            -PTT_PILL_H / 2,
            PILL_W,
            PTT_PILL_H,
            PILL_RADIUS,
          );
        }
        this.scene.tweens.add({
          targets: this.pttPill.container,
          scaleX: hovering ? 1.08 : 1,
          scaleY: hovering ? 1.08 : 1,
          duration: 90,
          ease: "Sine.easeOut",
        });
      }
    }
  }

  private drawPill(
    g: Phaser.GameObjects.Graphics,
    color: number,
    alpha: number,
    withStroke: boolean,
  ): void {
    g.clear();
    g.fillStyle(color, alpha);
    g.fillRoundedRect(-PILL_W / 2, -PILL_H / 2, PILL_W, PILL_H, PILL_RADIUS);
    if (withStroke) {
      g.lineStyle(2, COLOR_PILL_STROKE, 0.8);
      g.strokeRoundedRect(
        -PILL_W / 2,
        -PILL_H / 2,
        PILL_W,
        PILL_H,
        PILL_RADIUS,
      );
    }
  }

  setPosition(x: number, y: number): void {
    this.container.setPosition(x, y);
  }

  destroy(): void {
    // Important: remove only our own global listeners so drag/drop isn't broken
    this.scene.input.off("pointerup", this.onPointerUp);
    this.scene.input.off("pointermove", this.onPointerMove);
    this.breatheTween?.stop();
    if (this.pttPill) {
      this.onStopTalking?.();
      this.scene.tweens.killTweensOf(this.pttPill.container);
    }
    this.scene.tweens.killTweensOf(this.options.map((o) => o.container));
    this.container.destroy();
  }
}
