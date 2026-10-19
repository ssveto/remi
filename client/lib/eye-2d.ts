// client/lib/eye-2d.ts
//
// Canvas 2D runtime for the eye styles in `eyes.ts`.
//
// This is a direct port of the Phaser `Eye` container that used to live in
// `eyes.ts`. The spring constants, blink timings, clipping and layer order are
// copied verbatim so the face looks the same; only the drawing surface changed.
// Porting it is what lets the menu animate the face before the engine loads.
import {
  between,
  createPen,
  degToRad,
  paintPen,
  type Command,
  type Pt,
  type RecordingPen,
} from "./pen";
import {
  EYE_STYLES,
  clip,
  outline,
  pickRandomStyle,
  strokeShape,
  type EyeStyle,
} from "./eyes";

const TAU = Math.PI * 2;

/**
 * One recorded layer plus its local transform. The container transform
 * (position + uiScale) is applied by the caller, matching how Phaser groups
 * these Graphics objects inside the eye's Container.
 */
export interface Stage2DLayer {
  commands: readonly Command[];
  x: number;
  y: number;
  scale: number;
  rotation: number;
  alpha: number;
}

export interface CreateEyesOptions {
  /** Style object or id; omit for random (the menu picks a new one per load). */
  style?: EyeStyle | string;
  /** Base eye radius in px (default 43). */
  radius?: number;
  /** Eyelid / blink colour, matching the canvas default. */
  lidColor?: number;
  /** What to look at, in canvas px. Defaults to the last known pointer. */
  target?: () => Pt;
}

/**
 * One eye. Owns five recorded layers, exactly like the Phaser version owned
 * five `Graphics` objects: socket, pupil, brow, lid and rim.
 */
export class Eye2D {
  readonly st: EyeStyle;
  /** Horizontal offset from the face centre, in design px. */
  readonly offsetX: number;
  /** Vertical half-extent of the art, used to position the face. */
  readonly halfHeight: number;

  private readonly R: number;
  private readonly outl: Pt[];
  private readonly bg: RecordingPen;
  private readonly pupilPen: RecordingPen;
  private readonly brow: RecordingPen;
  private readonly lid: RecordingPen;
  private readonly rim: RecordingPen;
  private readonly lidColor: number;
  private readonly getTarget?: () => Pt;

  private px = 0;
  private py = 0;
  private vx = 0;
  private vy = 0;
  private pupilRotation = 0;
  private pupilScale = 1;
  private pupilAlpha = 1;

  private blinkT = -1;
  private blinkAt: number;

  constructor(
    st: EyeStyle,
    radius: number,
    mirror: boolean,
    offsetX: number,
    lidColor: number,
    getTarget?: () => Pt,
  ) {
    this.st = st;
    this.offsetX = offsetX;
    this.lidColor = lidColor;
    this.getTarget = getTarget;

    const R = (this.R = radius * (st.scale ?? 1));
    this.halfHeight = R;
    this.outl = outline(st, R);

    this.bg = createPen();
    this.pupilPen = createPen();
    this.brow = createPen();
    this.lid = createPen();
    this.rim = createPen();

    st.socket(this.bg, R, st);
    st.pupil(this.pupilPen, R);

    if (st.lid) {
      const lp =
        st.lid === "angry"
          ? (() => {
              const a = degToRad(mirror ? -22 : 22);
              return clip(this.outl, -Math.sin(a), Math.cos(a), -0.15 * R);
            })()
          : clip(this.outl, 0, 1, 0.04 * R);
      this.brow.fillStyle(lidColor);
      this.brow.fillPoints(lp, true);
    }

    if (st.rim) {
      const w = 3 * (R / 43);
      if (st.rim.glow) {
        for (const i of [3, 2, 1]) {
          this.rim.lineStyle(w + i * 3, st.rim.color, 0.1);
          strokeShape(this.rim, st, R - w / 2);
        }
      }
      this.rim.lineStyle(w, st.rim.color, 1);
      strokeShape(this.rim, st, R - w / 2);
    }

    this.blinkAt = between(800, 4000);
  }

  /**
   * Advance the simulation. `worldX/worldY` is the eye's centre in canvas px,
   * which stands in for Phaser's `getWorldTransformMatrix()`.
   */
  tick(time: number, delta: number, worldX: number, worldY: number): void {
    const st = this.st;
    const R = this.R;
    const dt = Math.min(delta, 33) / 1000;

    const t = this.getTarget ? this.getTarget() : { x: worldX, y: worldY };
    const dx = t.x - worldX;
    const dy = t.y - worldY;
    const a = Math.atan2(dy, dx);
    const k = Math.min(Math.hypot(dx, dy) / (160 * (R / 43)), 1);
    const room = st.room ?? 0.85;
    const rx = Math.max(0.001, (R - st.pw * R) * room);
    const ry = Math.max(0.001, (R - (st.ph ?? st.pw) * R) * room);

    const K = st.bounce ? 450 : 1100;
    const C = st.bounce ? 13 : 66;
    this.vx += ((Math.cos(a) * k * rx - this.px) * K - this.vx * C) * dt;
    this.vy += ((Math.sin(a) * k * ry - this.py) * K - this.vy * C) * dt;
    this.px += this.vx * dt;
    this.py += this.vy * dt;
    const n = (this.px / rx) ** 2 + (this.py / ry) ** 2;
    if (n > 1) {
      const s = 1 / Math.sqrt(n);
      this.px *= s;
      this.py *= s;
      this.vx *= 0.5;
      this.vy *= 0.5;
    }

    // Transform-only animation: rotate / breathe the pupil layer. No redraw.
    if (st.spin) {
      this.pupilRotation = (this.pupilRotation + degToRad(st.spin * dt)) % TAU;
    }
    if (st.pulse) {
      const w = Math.sin((time / 1000) * Math.PI * 2 * (st.pulse.speed ?? 1));
      this.pupilScale = 1 + w * (st.pulse.scale ?? 0);
      if (st.pulse.alpha !== undefined) {
        this.pupilAlpha = 1 - (1 - st.pulse.alpha) * (0.5 - 0.5 * w);
      }
    }

    // Blinking: the lid layer is cleared and rebuilt, as Phaser did.
    if (this.blinkT < 0 && time >= this.blinkAt) this.blinkT = 0;
    if (this.blinkT >= 0) {
      this.blinkT += delta;
      let pr =
        this.blinkT < 70 ? this.blinkT / 70 : 1 - (this.blinkT - 70) / 100;
      if (this.blinkT >= 170) {
        pr = 0;
        this.blinkT = -1;
        this.blinkAt = time + between(2200, 5500);
      }
      this.lid.clear();
      if (pr > 0) {
        const pts = clip(this.outl, 0, 1, -R + 2 * R * pr);
        if (pts.length > 2) {
          this.lid.fillStyle(this.lidColor);
          this.lid.fillPoints(pts, true);
        }
      }
    }
  }

  /**
   * The five layers in paint order, with their local transforms.
   *
   * Exposed so a different renderer can replay the exact same commands — the
   * comparison harness uses this to diff Phaser against Canvas 2D.
   */
  layers(): Stage2DLayer[] {
    return [
      {
        commands: this.bg.commands,
        x: 0,
        y: 0,
        scale: 1,
        rotation: 0,
        alpha: 1,
      },
      {
        commands: this.pupilPen.commands,
        x: this.px,
        y: this.py,
        scale: this.pupilScale,
        rotation: this.pupilRotation,
        alpha: this.pupilAlpha,
      },
      {
        commands: this.brow.commands,
        x: 0,
        y: 0,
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
        alpha: 1,
      },
      {
        commands: this.rim.commands,
        x: 0,
        y: 0,
        scale: 1,
        rotation: 0,
        alpha: 1,
      },
    ];
  }

  /** Paint the eye with its centre at `x, y`, scaled by `scale`. */
  draw(ctx: CanvasRenderingContext2D, x: number, y: number, scale = 1): void {
    ctx.save();
    ctx.translate(x, y);
    if (scale !== 1) ctx.scale(scale, scale);

    for (const layer of this.layers()) paintPen(ctx, layer.commands, layer);

    ctx.restore();
  }
}

/**
 * Build a face. The pair is spaced with the same `(2R + 1.4r) / 2` rule the
 * Phaser factory used, so the two eyes sit exactly where they did.
 */
export function createEyes(o: CreateEyesOptions = {}): Eye2D[] {
  const st =
    typeof o.style === "string"
      ? (EYE_STYLES.find((s) => s.id === o.style) ?? pickRandomStyle())
      : (o.style ?? pickRandomStyle());
  const r = o.radius ?? 43;
  const R = r * (st.scale ?? 1);
  const lc = o.lidColor ?? 0x151a2b;

  if (st.pair === false) {
    return [new Eye2D(st, r, false, 0, lc, o.target)];
  }

  const half = (2 * R + 1.4 * r) / 2;
  return [
    new Eye2D(st, r, false, -half, lc, o.target),
    new Eye2D(st, r, true, half, lc, o.target),
  ];
}

/** Largest vertical half-extent across the pair (the cyclops is much bigger). */
export function eyesHalfHeight(eyes: Eye2D[], radius = 43): number {
  const st = eyes[0]?.st;
  if (!st) return radius;
  return Math.max(radius, radius * (st.scale ?? 1));
}
