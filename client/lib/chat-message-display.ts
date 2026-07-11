//This class shows up to 3 incoming messages in the top-left. New messages slide in at the top and push older ones down. After 4 seconds a message fades out and is destroyed. If a 4th message arrives while 3 are visible, the oldest is removed immediately.
import Phaser from "phaser";
import { DEPTHS } from "../scenes/common";
import { FONT_FAMILIES } from "./fonts";

interface ActiveMessage {
  container: Phaser.GameObjects.Container;
  timer: Phaser.Time.TimerEvent;
}

export class ChatMessageDisplay {
  private scene: Phaser.Scene;
  private container: Phaser.GameObjects.Container;
  private messages: ActiveMessage[] = [];
  private readonly maxMessages = 3;
  private readonly messageDuration = 4000;
  private startX: number;
  private startY: number;

  constructor(scene: Phaser.Scene, x: number, y: number) {
    this.scene = scene;
    this.startX = x;
    this.startY = y;
    this.container = scene.add.container(0, 0).setDepth(DEPTHS.UI + 5);
  }

  addMessage(playerName: string, text: string, isMe: boolean = false): void {
    if (this.messages.length >= this.maxMessages) {
      this.removeOldest();
    }

    const bg = this.scene.add
      .rectangle(0, 0, 400, 50, 0x000000, 1)
      .setOrigin(0, 0);

    const nameText = this.scene.add
      .text(10, 5, `${playerName}:`, {
        fontSize: "18px",
        fontFamily: FONT_FAMILIES.heading,
        color: isMe ? "#4caf50" : "#ffffff",
        fontStyle: "bold",
      })
      .setOrigin(0, 0);

    const msgText = this.scene.add
      .text(90, 20, text, {
        fontSize: "20px",
        fontFamily: FONT_FAMILIES.data,
        color: "#ffffff",
      })
      .setOrigin(0, 0);

    const targetWidth = Math.max(
      240,
      Math.max(nameText.width, msgText.width) + 24,
    );
    bg.setSize(targetWidth, 50);

    const msgContainer = this.scene.add.container(this.startX, this.startY, [
      bg,
      nameText,
      msgText,
    ]);
    this.container.add(msgContainer);

    // Push existing messages down
    this.messages.forEach((m) => {
      this.scene.tweens.add({
        targets: m.container,
        y: m.container.y + 55,
        duration: 200,
        ease: "Power2",
      });
    });

    const timer = this.scene.time.delayedCall(this.messageDuration, () => {
      this.removeMessage(msgContainer);
    });

    this.messages.unshift({ container: msgContainer, timer });
  }

  private removeMessage(target: Phaser.GameObjects.Container): void {
    const idx = this.messages.findIndex((m) => m.container === target);
    if (idx === -1) return;

    this.messages[idx].timer.remove();
    this.messages.splice(idx, 1);

    this.scene.tweens.add({
      targets: target,
      alpha: 0,
      duration: 300,
      onComplete: () => target.destroy(),
    });
  }

  private removeOldest(): void {
    if (this.messages.length === 0) return;
    const oldest = this.messages[this.messages.length - 1];
    this.removeMessage(oldest.container);
  }

  setPosition(x: number, y: number): void {
    this.startX = x;
    this.startY = y;

    this.messages.forEach((m, i) => {
      m.container.setPosition(x, y + i * 55);
    });
  }

  destroy(): void {
    this.messages.forEach((m) => {
      m.timer.remove();
      m.container.destroy();
    });
    this.messages = [];
    this.container.destroy();
  }
}
