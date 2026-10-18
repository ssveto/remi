//This class shows up to 3 incoming messages in the top-left. New messages slide in at the top and push older ones down. After 4 seconds a message fades out and is destroyed. If a 4th message arrives while 3 are visible, the oldest is removed immediately.
import Phaser from "phaser";
import { DEPTHS } from "../scenes/common";
import { FONT_FAMILIES } from "./fonts";
import { getActivePalette, hex, lighten } from "./palette";

interface ActiveMessage {
  container: Phaser.GameObjects.Container;
  timer: Phaser.Time.TimerEvent;
  height: number;
}

const GAP = 10; // vertical spacing between stacked messages
const PADDING = 10;
const MAX_TEXT_WIDTH = 250; // message text wraps beyond this
const MIN_BOX_WIDTH = 240;
const MAX_BOX_WIDTH = 300;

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

    const palette = getActivePalette();
    const accentMe = palette.primary;
    const accentOther = palette.secondary;

    const nameText = this.scene.add
      .text(PADDING + 8, PADDING, `${playerName}`, {
        fontSize: "16px",
        fontFamily: FONT_FAMILIES.heading,
        color: isMe
          ? hex(palette.primary)
          : hex(lighten(palette.secondary, 0.25)),
        fontStyle: "bold",
      })
      .setOrigin(0, 0);

    // Message sits on its own line below the name, so long names can never
    // collide with message text (the old fixed x=90 offset could overlap).
    const msgText = this.scene.add
      .text(PADDING + 8, PADDING + nameText.height + 4, text, {
        fontSize: "19px",
        fontFamily: FONT_FAMILIES.data,
        color: "#ffffff",
        wordWrap: { width: MAX_TEXT_WIDTH },
      })
      .setOrigin(0, 0);

    const contentWidth =
      Math.max(nameText.width, msgText.width) + PADDING * 2 + 8;
    const boxWidth = Phaser.Math.Clamp(
      contentWidth,
      MIN_BOX_WIDTH,
      MAX_BOX_WIDTH,
    );
    const boxHeight = PADDING * 2 + nameText.height + 4 + msgText.height;

    const bg = this.scene.add.graphics();
    bg.fillStyle(0x000000, 0.35);
    bg.fillRoundedRect(2, 3, boxWidth, boxHeight, 12); // soft drop shadow
    bg.fillStyle(palette.surface, 0.92);
    bg.fillRoundedRect(0, 0, boxWidth, boxHeight, 12);

    // Accent bar to distinguish your own messages from others at a glance
    const accent = this.scene.add.graphics();
    accent.fillStyle(isMe ? accentMe : accentOther, 1);
    accent.fillRoundedRect(0, 0, 4, boxHeight, {
      tl: 12,
      bl: 12,
      tr: 0,
      br: 0,
    });

    // Start off-screen to the left and transparent, then slide/fade in
    const msgContainer = this.scene.add
      .container(this.startX - 40, this.startY, [bg, accent, nameText, msgText])
      .setAlpha(0);
    this.container.add(msgContainer);

    this.scene.tweens.add({
      targets: msgContainer,
      x: this.startX,
      alpha: 1,
      duration: 220,
      ease: "Back.easeOut",
    });

    const timer = this.scene.time.delayedCall(this.messageDuration, () => {
      this.removeMessage(msgContainer);
    });

    this.messages.unshift({
      container: msgContainer,
      timer,
      height: boxHeight,
    });
    this.reflow();
  }

  // Recomputes every visible message's y position from scratch, based on
  // actual box heights. This replaces the old fixed "+55 per message" push,
  // which assumed every box was the same height and could only ever be
  // correct if removals always happened at the very bottom of the stack.
  private reflow(): void {
    let y = this.startY;
    this.messages.forEach((m) => {
      this.scene.tweens.add({
        targets: m.container,
        y,
        duration: 200,
        ease: "Power2",
      });
      y += m.height + GAP;
    });
  }

  private removeMessage(target: Phaser.GameObjects.Container): void {
    const idx = this.messages.findIndex((m) => m.container === target);
    if (idx === -1) return;

    this.messages[idx].timer.remove();
    this.messages.splice(idx, 1);

    this.scene.tweens.add({
      targets: target,
      alpha: 0,
      x: target.x - 20,
      duration: 250,
      ease: "Power2",
      onComplete: () => target.destroy(),
    });

    this.reflow();
  }

  private removeOldest(): void {
    if (this.messages.length === 0) return;
    const oldest = this.messages[this.messages.length - 1];
    this.removeMessage(oldest.container);
  }

  setPosition(x: number, y: number): void {
    this.startX = x;
    this.startY = y;
    this.reflow();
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
