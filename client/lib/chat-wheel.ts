//This class draws a translucent white dot at the bottom-left of the screen. When you press it, six text options pop out in a quarter-circle arc (up and to the right). Releasing the pointer over an option sends that string via networkManager.sendChatMessage(). Releasing anywhere else just cancels.
import Phaser from "phaser";
import { NetworkManager } from "./network-manager";
import { DEPTHS } from "../scenes/common";
import { FONT_FAMILIES } from "./fonts";

const WHEEL_OPTIONS = [
  "Kornjaca",
  "Djes",
  "Ide li?",
  "LOL",
  "Mrs",
  "Botina",
  "GG",
];

const RADIUS = 160;
const OPTION_RADIUS = 45;
const TRIGGER_RADIUS = 40;

export class ChatWheel {
  private scene: Phaser.Scene;
  private networkManager: NetworkManager;
  private container: Phaser.GameObjects.Container;
  private trigger: Phaser.GameObjects.Arc;
  private options: Array<{
    text: Phaser.GameObjects.Text;
    bg: Phaser.GameObjects.Arc;
    label: string;
  }> = [];
  private isOpen: boolean = false;
  private wheelOptions: string[] = [];

  // Stored handler references so we can cleanly remove them in destroy()
  private onPointerUp: () => void;
  private onPointerMove: (pointer: Phaser.Input.Pointer) => void;

  constructor(
    scene: Phaser.Scene,
    x: number,
    y: number,
    networkManager: NetworkManager,
    options?: string[],
  ) {
    this.scene = scene;
    this.networkManager = networkManager;
    this.wheelOptions = options ?? WHEEL_OPTIONS;

    this.container = scene.add
      .container(x, y)
      .setDepth(DEPTHS.UI + 10)
      .setVisible(true);

    // Translucent white trigger dot
    this.trigger = scene.add
      .circle(0, 0, TRIGGER_RADIUS, 0xffffff, 0.3)
      .setInteractive({ useHandCursor: true });
    this.container.add(this.trigger);

    // Arrange options in a 90° arc from straight up (-90°) to straight right (0°)
    const totalAngle = Math.PI;
    const angleStep = totalAngle / (this.wheelOptions.length - 1);

    this.wheelOptions.forEach((label, i) => {
      const angle = angleStep * i + (3.3 * Math.PI) / 4;
      const ox = Math.cos(angle) * RADIUS;
      const oy = Math.sin(angle) * RADIUS;

      const bg = scene.add
        .circle(ox, oy, OPTION_RADIUS, 0x000000, 1)
        .setVisible(false);
      const text = scene.add
        .text(ox, oy, label, {
          fontSize: "20px",
          fontFamily: FONT_FAMILIES.data,
          color: "#ffffff",
          align: "center",
        })
        .setOrigin(0.5)
        .setVisible(false);

      this.container.add([bg, text]);
      this.options.push({ text, bg, label });
    });

    this.onPointerUp = () => this.handlePointerUp();
    this.onPointerMove = (pointer: Phaser.Input.Pointer) =>
      this.handlePointerMove(pointer);

    this.setupInput();
  }

  private setupInput(): void {
    // Open wheel on press
    this.trigger.on("pointerdown", () => this.open());

    // Global listeners so you can drag outside the dot and still select/release
    this.scene.input.on("pointerup", this.onPointerUp);
    this.scene.input.on("pointermove", this.onPointerMove);
  }

  private open(): void {
    this.isOpen = true;
    this.trigger.setFillStyle(0xffffff, 0.8);

    this.options.forEach((opt) => {
      opt.bg.setScale(0).setVisible(true);
      opt.text.setScale(0).setVisible(true);

      this.scene.tweens.add({
        targets: [opt.bg, opt.text],
        scaleX: 1,
        scaleY: 1,
        duration: 150,
        ease: "Back.easeOut",
      });
    });
  }

  private close(): void {
    this.isOpen = false;
    this.trigger.setFillStyle(0xffffff, 0.4);

    this.options.forEach((opt) => {
      this.scene.tweens.add({
        targets: [opt.bg, opt.text],
        scaleX: 0,
        scaleY: 0,
        duration: 100,
        ease: "Power2",
        onComplete: () => {
          opt.bg.setVisible(false);
          opt.text.setVisible(false);
        },
      });
      opt.bg.setFillStyle(0x000000, 1);
    });
  }

  private handlePointerUp(): void {
    if (!this.isOpen) return;

    const pointer = this.scene.input.activePointer;
    const localX = pointer.x - this.container.x;
    const localY = pointer.y - this.container.y;

    for (const opt of this.options) {
      const dx = localX - opt.text.x;
      const dy = localY - opt.text.y;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist < OPTION_RADIUS) {
        this.networkManager.sendChatMessage(opt.label);
        break;
      }
    }

    this.close();
  }

  private handlePointerMove(pointer: Phaser.Input.Pointer): void {
    if (!this.isOpen) return;

    const localX = pointer.x - this.container.x;
    const localY = pointer.y - this.container.y;

    this.options.forEach((opt) => {
      const dx = localX - opt.text.x;
      const dy = localY - opt.text.y;
      const dist = Math.sqrt(dx * dx + dy * dy);
      // Highlight hovered option in green
      if (dist < OPTION_RADIUS) {
        opt.bg.setFillStyle(0x4caf50, 1);
      } else {
        opt.bg.setFillStyle(0x000000, 1);
      }
    });
  }

  setPosition(x: number, y: number): void {
    this.container.setPosition(x, y);
  }

  destroy(): void {
    // Important: remove only our own global listeners so drag/drop isn't broken
    this.scene.input.off("pointerup", this.onPointerUp);
    this.scene.input.off("pointermove", this.onPointerMove);
    this.container.destroy();
  }
}
