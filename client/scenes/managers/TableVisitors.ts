// client/scenes/managers/TableVisitors.ts
//
// Tiny insects that wander the felt while you wait for your turn.
//
// They are pure decoration: they never touch game state, and tapping one is the
// only interaction — it leaves. The whole point is that they are ignorable, so
// several decisions below are about *not* competing with the game:
//
//   - **Depth below the cards** (`DEPTHS.CARDS - 5`). A visitor crawls *under* a
//     meld, the way a real bug would go under a card. It also means it can never
//     sit on top of a card face.
//   - **Input disabled while a card is being dragged.** Phaser's input is
//     `topOnly`, and a sprite at depth 5 sorts above the drop zones (depth 0 and
//     -1), so an insect under the cursor would swallow the DROP event and the
//     player's card would silently refuse to land. Drops resolve at drag end, so
//     clearing `interactive` for the duration closes that window.
//   - **`prefers-reduced-motion`** removes the wobble and the wiggle. A small
//     thing that squirms is exactly the pattern that triggers vestibular
//     discomfort; here it costs nothing to drop.
//
// One visitor at a time, spawned off the *visible* edge (the canvas is cropped
// under ENVELOP, so design-space (0,0) can be off-screen on a phone).

import * as Phaser from "phaser";
import { DEPTHS } from "../common";
import type { LayoutMetrics } from "../../lib/layout-manager";
import {
  buildCrawlPath,
  chooseSpawn,
  crawlDuration,
  nextSpawnDelay,
  pathLength,
  pauseDuration,
  PAUSE_AT,
  pointAtProgress,
  pickInsectType,
  type InsectType,
  type Point,
} from "../../lib/visitor-spec";

/** Drawn size of a visitor, in design px. */
const SIZE = { width: 24, height: 18 } as const;

/** How far the crawl wanders sideways, in design px. */
const WOBBLE = 16;

export interface TableVisitorsConfig {
  /** Current layout, read on demand so the path always targets the visible area. */
  getLayoutMetrics: () => LayoutMetrics;
}

export class TableVisitors {
  private readonly scene: Phaser.Scene;
  private readonly config: TableVisitorsConfig;
  private readonly reducedMotion: boolean;

  private current: Phaser.GameObjects.Image | null = null;
  private spawnTimer: Phaser.Time.TimerEvent | null = null;
  /** Tweens driving the current visitor's crawl. */
  private readonly crawlTweens: Phaser.Tweens.Tween[] = [];
  private readonly labels: Phaser.GameObjects.Text[] = [];
  /** Fade tweens for the tap labels, tracked so `destroy` can stop them. */
  private readonly labelTweens: Phaser.Tweens.Tween[] = [];
  /** Generated texture keys, so they are only built once per session. */
  private readonly textures = new Set<string>();
  private destroyed = false;

  constructor(scene: Phaser.Scene, config: TableVisitorsConfig) {
    this.scene = scene;
    this.config = config;
    this.reducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  // ===========================================================================
  // LIFECYCLE
  // ===========================================================================

  /**
   * Begin the spawn loop. Safe to call once.
   *
   * Also hooks the scene's drag lifecycle: while a card is in hand the visitor
   * must be untouchable, because Phaser's input is `topOnly` and a sprite at
   * depth 5 sorts above the drop zones (depth 0 / -1). Dropping a card resolves
   * on the same `pointerup` that ends the drag, so re-enabling in `DRAG_END`
   * would still be too early — it is deferred a tick, after the DROP has fired.
   */
  public start(): void {
    if (this.destroyed || this.spawnTimer) return;

    this.scene.input.on(Phaser.Input.Events.DRAG_START, this.onDragStart, this);
    this.scene.input.on(Phaser.Input.Events.DRAG_END, this.onDragEnd, this);

    this.scheduleNext();
  }

  private onDragStart(): void {
    this.setTouchable(false);
  }

  private onDragEnd(): void {
    // Deferred: DROP is processed after DRAG_END in the same pointerup, so the
    // visitor must stay out of the hit test until that has run.
    this.scene.time.delayedCall(0, () => this.setTouchable(true));
  }

  /** Whether the current visitor can be tapped. */
  private setTouchable(touchable: boolean): void {
    const sprite = this.current;
    if (!sprite) return;
    if (touchable) sprite.setInteractive({ useHandCursor: true });
    else sprite.disableInteractive();
  }

  /** Stop the loop and remove anything on screen. */
  public destroy(): void {
    this.destroyed = true;
    this.scene.input.off(
      Phaser.Input.Events.DRAG_START,
      this.onDragStart,
      this,
    );
    this.scene.input.off(Phaser.Input.Events.DRAG_END, this.onDragEnd, this);
    this.clearVisitor();
    this.spawnTimer?.remove(false);
    this.spawnTimer = null;
    for (const tween of this.labelTweens.splice(0)) {
      if (tween.isPlaying()) tween.stop();
    }
    for (const label of this.labels) label.destroy();
    this.labels.length = 0;
    // Textures outlive the manager (they belong to the scene's texture cache),
    // so they are deliberately left in place: regenerating them per match would
    // be wasted work, and the keys are stable.
  }

  // ===========================================================================
  // SPAWNING
  // ===========================================================================

  private scheduleNext(): void {
    if (this.destroyed) return;
    this.spawnTimer = this.scene.time.delayedCall(
      nextSpawnDelay(Math.random()),
      () => {
        this.spawnTimer = null;
        this.spawn();
        this.scheduleNext();
      },
    );
  }

  private spawn(): void {
    if (this.destroyed || this.current) return;

    const metrics = this.config.getLayoutMetrics();
    const plan = chooseSpawn(metrics.visibleArea, Math.random());
    const type = pickInsectType(Math.random());

    const points = buildCrawlPath(
      plan.from,
      plan.to,
      this.reducedMotion ? 0 : WOBBLE,
    );
    const sprite = this.createSprite(type, plan.from.x, plan.from.y);
    this.current = sprite;

    const length = pathLength(points);
    const start = pointAtProgress(points, 0);
    sprite.setPosition(start.point.x, start.point.y);

    this.crawl(sprite, points, length);
  }

  /**
   * Walk the path in two legs, pausing to look around between them.
   *
   * Split rather than a single tween because the pause needs a place to happen;
   * a yoyo would walk the visitor backwards, which is not what a bug does.
   */
  private crawl(
    sprite: Phaser.GameObjects.Image,
    points: Point[],
    length: number,
  ): void {
    const total = crawlDuration(length, Math.random());
    const pauseAt = PAUSE_AT;
    const progress = { t: 0 };

    const apply = (): void => {
      if (!sprite.active) return;
      const at = pointAtProgress(points, progress.t);
      sprite.setPosition(at.point.x, at.point.y);
      // Face the direction of travel. A bug always points the way it walks.
      if (!this.reducedMotion) {
        sprite.setRotation(Math.atan2(Math.sin(at.angle), Math.cos(at.angle)));
      }
    };

    const first = this.scene.tweens.add({
      targets: progress,
      t: pauseAt,
      duration: Math.round(total * pauseAt),
      ease: "Sine.InOut",
      onUpdate: apply,
      onComplete: () => {
        this.lookAround(sprite, () => {
          const second = this.scene.tweens.add({
            targets: progress,
            t: 1,
            duration: Math.round(total * (1 - pauseAt)),
            ease: "Sine.InOut",
            onUpdate: apply,
            onComplete: () => this.clearVisitor(),
          });
          this.crawlTweens.push(second);
        });
      },
    });
    this.crawlTweens.push(first);
  }

  /** The mid-path pause: a small scale/angle wiggle, then continue. */
  private lookAround(sprite: Phaser.GameObjects.Image, done: () => void): void {
    const pause = pauseDuration(Math.random());

    if (this.reducedMotion) {
      // No movement at all: just wait, then carry on.
      this.crawlTweens.push(
        this.scene.tweens.add({
          targets: sprite,
          alpha: sprite.alpha,
          duration: pause,
          onComplete: done,
        }),
      );
      return;
    }

    const baseAngle = sprite.rotation;
    this.crawlTweens.push(
      this.scene.tweens.add({
        targets: sprite,
        scaleX: { from: 1, to: 1.12 },
        scaleY: { from: 1, to: 0.92 },
        rotation: { from: baseAngle - 0.12, to: baseAngle + 0.12 },
        duration: pause / 4,
        yoyo: true,
        repeat: 1,
        ease: "Sine.InOut",
        onComplete: () => {
          sprite.setRotation(baseAngle);
          done();
        },
      }),
    );
  }

  // ===========================================================================
  // INTERACTION
  // ===========================================================================

  private createSprite(
    type: InsectType,
    x: number,
    y: number,
  ): Phaser.GameObjects.Image {
    const key = this.ensureTexture(type);
    return this.scene.add
      .image(x, y, key)
      .setDepth(DEPTHS.CARDS - 5)
      .setDisplaySize(SIZE.width, SIZE.height)
      .setInteractive({ useHandCursor: true })
      .on("pointerup", () => this.shoo(type));
  }

  /** Tap: the visitor leaves immediately. */
  private shoo(type: InsectType): void {
    const sprite = this.current;
    if (!sprite || this.destroyed) return;

    this.showLabel(type.tappedLabel, sprite.x, sprite.y);
    this.clearVisitor();

    if (
      typeof navigator !== "undefined" &&
      typeof navigator.vibrate === "function"
    ) {
      try {
        navigator.vibrate(10);
      } catch {
        /* vibration not allowed — purely cosmetic */
      }
    }
  }

  /** A short fading label where the visitor was. */
  private showLabel(text: string, x: number, y: number): void {
    const label = this.scene.add
      .text(x, y - 18, text, {
        fontFamily: '"DM Sans", "Arial", sans-serif',
        fontSize: "16px",
        color: "#f5c451",
        fontStyle: "bold",
      })
      .setOrigin(0.5)
      .setDepth(DEPTHS.CARDS - 4)
      .setAlpha(1);

    this.labels.push(label);
    const tween = this.scene.tweens.add({
      targets: label,
      y: y - 42,
      alpha: 0,
      duration: 900,
      ease: "Sine.Out",
      onComplete: () => {
        // Drop both references, or the arrays grow for the life of the match.
        const i = this.labels.indexOf(label);
        if (i >= 0) this.labels.splice(i, 1);
        const t = this.labelTweens.indexOf(tween);
        if (t >= 0) this.labelTweens.splice(t, 1);
        label.destroy();
      },
    });
    this.labelTweens.push(tween);
  }

  // ===========================================================================
  // CLEANUP
  // ===========================================================================

  /**
   * Remove the current visitor and the tweens driving it.
   *
   * Only the crawl tweens are stopped: a label tween belongs to text that is
   * already fading out, and killing it here would leave the label on screen
   * forever — which is exactly what happens if a tap both spawns a label and
   * clears the visitor.
   */
  private clearVisitor(): void {
    for (const tween of this.crawlTweens.splice(0)) {
      if (tween.isPlaying()) tween.stop();
    }

    const sprite = this.current;
    this.current = null;
    if (!sprite) return;

    sprite.removeAllListeners();
    sprite.disableInteractive();
    sprite.destroy();
  }

  // ===========================================================================
  // TEXTURES
  // ===========================================================================

  /**
   * Build (once) the texture for an insect type.
   *
   * Procedural rather than shipped art: three 24x18 sprites are not worth an
   * atlas, and drawing them keeps the pack-agnostic rule (no new asset files).
   */
  private ensureTexture(type: InsectType): string {
    const key = `visitor-${type.id}`;
    if (this.textures.has(key) || this.scene.textures.exists(key)) return key;

    const g = this.scene.add.graphics();
    const w = SIZE.width;
    const h = SIZE.height;

    // Shell: an oval, drawn wider than tall so it reads as a beetle from above.
    g.fillStyle(type.body, 1);
    g.fillEllipse(w * 0.45, h * 0.55, w * 0.62, h * 0.78);

    // Head.
    g.fillStyle(type.accent, 1);
    g.fillEllipse(w * 0.85, h * 0.5, w * 0.26, h * 0.5);

    // Wing-case seam, so it does not read as a plain blob.
    g.lineStyle(1, type.accent, 0.55);
    g.lineBetween(w * 0.45, h * 0.16, w * 0.45, h * 0.94);

    // Spots: the ladybug's defining feature; the others get a single highlight
    // so all three share a silhouette but not a pattern.
    if (type.id === "ladybug") {
      g.fillStyle(type.accent, 1);
      for (const [ox, oy] of [
        [0.3, 0.4],
        [0.55, 0.35],
        [0.3, 0.68],
        [0.55, 0.7],
      ]) {
        g.fillCircle(w * ox, h * oy, 1.7);
      }
    } else {
      g.fillStyle(0xffffff, type.id === "lucky-bug" ? 0.5 : 0.28);
      g.fillEllipse(w * 0.38, h * 0.36, w * 0.2, h * 0.22);
    }

    g.generateTexture(key, w, h);
    g.destroy();

    this.textures.add(key);
    return key;
  }
}
