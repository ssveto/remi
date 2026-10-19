// client/lib/familiar-2d.ts
//
// Canvas 2D runtime for the companion species in `familiar.ts`.
//
// A direct port of the Phaser `Familiar` container: same easing, same bob, same
// blink curve and lid alpha. Only the drawing surface changed.
import { createPen, paintPen, type Pt, type RecordingPen } from "./pen";
import type { Stage2DLayer } from "./eye-2d";
import { SPECIES, type FamiliarMood } from "./familiar";
import { getActivePalette, mix } from "./palette";
import type { Familiar as FamiliarSpecies } from "./theme-identity";

/** Per-mood animation dials. */
const MOODS: Record<
  FamiliarMood,
  {
    bob: number;
    speed: number;
    lean: number;
    pupil: number;
    droop: number;
    lid: number;
  }
> = {
  idle: { bob: 2.2, speed: 700, lean: 0.1, pupil: 1, droop: 0, lid: 0 },
  curious: { bob: 2.6, speed: 620, lean: 0.17, pupil: 1.4, droop: 0, lid: 0 },
  happy: { bob: 4, speed: 420, lean: 0.12, pupil: 1.1, droop: 0, lid: 0 },
  sad: { bob: 1.4, speed: 1100, lean: 0.05, pupil: 0.7, droop: 0.22, lid: 0.5 },
};

export interface CreateFamiliarOptions {
  species?: FamiliarSpecies;
  radius?: number;
  color?: number;
  accent?: number;
  lidColor?: number;
  target?: () => Pt;
  mood?: FamiliarMood;
}

/** A small mouse-aware companion. Transform-only animation (no redraws). */
export class Familiar2D {
  private readonly R: number;
  private readonly pupilR: number;
  private readonly body: RecordingPen;
  private readonly eyeLayer: RecordingPen;
  private readonly pupil: RecordingPen;
  private readonly lid: RecordingPen;
  private readonly getTarget?: () => Pt;

  private mood: FamiliarMood;
  private px = 0;
  private py = 0;
  private lean = 0;
  private artY = 0;
  private lidAlpha = 0;
  private blinkT = -1;
  private blinkAt: number;

  constructor(
    species: FamiliarSpecies,
    color: number,
    accent: number,
    R: number,
    lidColor: number,
    mood: FamiliarMood,
    getTarget?: () => Pt,
  ) {
    this.R = R;
    this.mood = mood;
    this.getTarget = getTarget;

    const art = SPECIES[species];
    this.pupilR = art.pupilR;

    this.body = createPen();
    art.body(this.body, R, color, accent);

    this.eyeLayer = createPen();
    this.eyeLayer.fillStyle(0xffffff, 1);
    for (const [fx, fy] of art.eyes) {
      this.eyeLayer.fillCircle(fx * R, fy * R, art.eyeR * R);
    }

    this.pupil = createPen();
    this.pupil.fillStyle(0x0a0a12, 1);
    for (const [fx, fy] of art.eyes) {
      this.pupil.fillCircle(fx * R, fy * R, art.pupilR * R);
    }

    this.lid = createPen();
    this.lid.fillStyle(lidColor, 1);
    for (const [fx, fy] of art.eyes) {
      this.lid.fillEllipse(
        fx * R,
        fy * R,
        art.eyeR * R * 2.3,
        art.eyeR * R * 2.3,
      );
    }

    this.blinkAt = 1200 + Math.random() * 3000;
  }

  /** Switch expression (e.g. "happy" while hovering the theme button). */
  setMood(mood: FamiliarMood): void {
    this.mood = mood;
  }

  tick(time: number, delta: number, worldX: number, worldY: number): void {
    const spec = MOODS[this.mood];
    const R = this.R;
    const dt = Math.min(delta, 33) / 1000;

    // --- watch the target, springing the pupils toward it ---
    const t = this.getTarget ? this.getTarget() : { x: worldX, y: worldY };
    const dx = t.x - worldX;
    const dy = t.y - worldY;
    const a = Math.atan2(dy, dx);
    const k = Math.min(Math.hypot(dx, dy) / 200, 1);
    const rx = (1 - this.pupilR * 1.6) * R * 0.32 * spec.pupil * k;
    const ry = (1 - this.pupilR * 1.6) * R * 0.32 * spec.pupil * k;
    const approach = Math.min(1, dt * 8);
    this.px += (Math.cos(a) * rx - this.px) * approach;
    this.py += (Math.sin(a) * ry - this.py) * approach;

    // --- lean toward the target (and droop when sad) ---
    const leanTarget =
      Math.cos(a) * k * spec.lean + (this.mood === "sad" ? -0.12 : 0);
    this.lean += (leanTarget - this.lean) * Math.min(1, dt * 6);

    // --- idle bob (plus a slow whole-creature sway) ---
    const bob = Math.sin((time / spec.speed) * Math.PI * 2) * spec.bob;
    this.artY = bob + spec.droop * R * 0.4;

    // --- blinking, sharing the lid with the sleepy (sad) half-lid ---
    if (this.blinkT < 0 && time >= this.blinkAt) this.blinkT = 0;
    let blinkPr = 0;
    if (this.blinkT >= 0) {
      this.blinkT += delta;
      blinkPr =
        this.blinkT < 70 ? this.blinkT / 70 : 1 - (this.blinkT - 70) / 100;
      if (this.blinkT >= 170) {
        blinkPr = 0;
        this.blinkT = -1;
        this.blinkAt = time + 2400 + Math.random() * 3600;
      }
    }
    this.lidAlpha = Math.max(blinkPr, spec.lid);
  }

  /**
   * The four layers (body, eye whites, pupils, lids) with local transforms,
   * relative to the `art` container. As with the eyes, the caller applies the
   * outer container transform plus the art container's bob/lean.
   */
  layers(): Stage2DLayer[] {
    return [
      {
        commands: this.body.commands,
        x: 0,
        y: 0,
        scale: 1,
        rotation: 0,
        alpha: 1,
      },
      {
        commands: this.eyeLayer.commands,
        x: 0,
        y: 0,
        scale: 1,
        rotation: 0,
        alpha: 1,
      },
      {
        commands: this.pupil.commands,
        x: this.px,
        y: this.py,
        scale: 1,
        rotation: 0,
        alpha: 1,
      },
      {
        commands: this.lid.commands,
        x: 0,
        y: 0,
        scale: 1,
        rotation: 0,
        alpha: this.lidAlpha,
      },
    ];
  }

  /** Inner `art` container transform: vertical bob + lean. */
  artTransform(): { y: number; rotation: number } {
    return { y: this.artY, rotation: this.lean };
  }

  /** Paint the companion with its centre at `x, y`, scaled by `scale`. */
  draw(ctx: CanvasRenderingContext2D, x: number, y: number, scale = 1): void {
    ctx.save();
    ctx.translate(x, y);
    if (scale !== 1) ctx.scale(scale, scale);
    ctx.translate(0, this.artY);
    if (this.lean) ctx.rotate(this.lean);

    for (const layer of this.layers()) paintPen(ctx, layer.commands, layer);

    ctx.restore();
  }
}

/** Create a themed companion. */
export function createFamiliar(o: CreateFamiliarOptions = {}): Familiar2D {
  const palette = getActivePalette();
  const color = o.color ?? palette.primary;
  const accent = o.accent ?? mix(color, 0xffffff, 0.45);
  return new Familiar2D(
    o.species ?? "wisp",
    color,
    accent,
    o.radius ?? 26,
    o.lidColor ?? 0x151a2b,
    o.mood ?? "idle",
    o.target,
  );
}
