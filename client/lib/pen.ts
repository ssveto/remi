// client/lib/pen.ts
//
// The drawing surface shared by the Phaser and Canvas 2D renderers.
//
// `eyes.ts`, `familiar.ts` and `crest.ts` describe their art only in terms of
// this interface, so the same style definitions can be painted either by a
// Phaser `Graphics` object or by a `<canvas>` 2D context. That is what lets the
// menu draw its face and companion before the engine loads.
//
// The surface is deliberately small: the art code uses exactly these calls and
// nothing else (no gradients, masks, blend modes or shaders). Keeping it small
// is what makes the two renderers comparable pixel for pixel.
//
// The implementation is a recording pen: commands are stored once and replayed
// every frame with the layer transform, which is exactly how
// `Phaser.GameObjects.Graphics` works. So recording here is not a compromise —
// it mirrors the engine's own model.

export interface Pt {
  x: number;
  y: number;
}

/** Degrees to radians, matching `Phaser.Math.DegToRad`. */
export const degToRad = (degrees: number): number => degrees * (Math.PI / 180);

/** Inclusive integer range, matching `Phaser.Math.Between`. */
export const between = (min: number, max: number): number =>
  Math.floor(Math.random() * (max - min + 1)) + min;

/** Corner radii accepted by `fillRoundedRect`, matching Phaser's signature. */
export type CornerRadius =
  number | { tl: number; tr: number; bl: number; br: number };

export interface Pen {
  fillStyle(color: number, alpha?: number): void;
  lineStyle(width: number, color: number, alpha?: number): void;
  fillCircle(x: number, y: number, radius: number): void;
  strokeCircle(x: number, y: number, radius: number): void;
  fillEllipse(x: number, y: number, width: number, height: number): void;
  fillRect(x: number, y: number, width: number, height: number): void;
  fillRoundedRect(
    x: number,
    y: number,
    width: number,
    height: number,
    radius: CornerRadius,
  ): void;
  fillTriangle(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    x3: number,
    y3: number,
  ): void;
  fillPoints(
    points: Pt[],
    closeShape?: boolean,
    closePath?: boolean,
    endIndex?: number,
  ): void;
  strokePoints(
    points: Pt[],
    closeShape?: boolean,
    closePath?: boolean,
    endIndex?: number,
  ): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  strokePath(): void;
  /** Phaser's `Graphics#clear` — wipes every recorded command. */
  clear(): void;
}

export type Command =
  | { op: "fillStyle"; color: number; alpha: number }
  | { op: "lineStyle"; width: number; color: number; alpha: number }
  | { op: "circle"; x: number; y: number; r: number; mode: "fill" | "stroke" }
  | { op: "ellipse"; x: number; y: number; w: number; h: number; mode: "fill" }
  | { op: "rect"; x: number; y: number; w: number; h: number }
  | {
      op: "rrect";
      x: number;
      y: number;
      w: number;
      h: number;
      radius: CornerRadius;
    }
  | {
      op: "triangle";
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      x3: number;
      y3: number;
    }
  | { op: "points"; pts: Pt[]; close: boolean; mode: "fill" | "stroke" }
  | { op: "begin" }
  | { op: "move"; x: number; y: number }
  | { op: "line"; x: number; y: number }
  | { op: "strokePath" };

export interface RecordingPen extends Pen {
  /** Commands in call order, replayed by `paintPen`. */
  readonly commands: Command[];
}

export function createPen(): RecordingPen {
  const commands: Command[] = [];
  /**
   * Commands emitted while a path is open. They are held back so a style change
   * made between `beginPath` and `strokePath` still lands in call order — the
   * art code sets `lineStyle` before opening a path, but ordering it here makes
   * that a guarantee rather than a convention.
   */
  let pending: Command[] = [];

  const emit = (cmd: Command): void => {
    if (pending.length > 0) pending.push(cmd);
    else commands.push(cmd);
  };

  return {
    commands,

    fillStyle(color: number, alpha = 1): void {
      emit({ op: "fillStyle", color: color & 0xffffff, alpha });
    },

    lineStyle(width: number, color: number, alpha = 1): void {
      emit({ op: "lineStyle", width, color: color & 0xffffff, alpha });
    },

    fillCircle(x: number, y: number, r: number): void {
      emit({ op: "circle", x, y, r, mode: "fill" });
    },

    strokeCircle(x: number, y: number, r: number): void {
      emit({ op: "circle", x, y, r, mode: "stroke" });
    },

    fillEllipse(x: number, y: number, w: number, h: number): void {
      emit({ op: "ellipse", x, y, w, h, mode: "fill" });
    },

    fillRect(x: number, y: number, w: number, h: number): void {
      emit({ op: "rect", x, y, w, h });
    },

    fillRoundedRect(
      x: number,
      y: number,
      w: number,
      h: number,
      radius: CornerRadius,
    ): void {
      emit({ op: "rrect", x, y, w, h, radius });
    },

    fillTriangle(x1, y1, x2, y2, x3, y3): void {
      emit({ op: "triangle", x1, y1, x2, y2, x3, y3 });
    },

    // Phaser's fillPoints/strokePoints begin their own path, so they commit
    // immediately instead of joining an open one.
    fillPoints(points, closeShape = false): void {
      pending = [];
      commands.push({
        op: "points",
        pts: points,
        close: closeShape,
        mode: "fill",
      });
    },

    strokePoints(points, closeShape = false): void {
      pending = [];
      commands.push({
        op: "points",
        pts: points,
        close: closeShape,
        mode: "stroke",
      });
    },

    beginPath(): void {
      pending = [{ op: "begin" }];
    },

    moveTo(x, y): void {
      pending.push({ op: "move", x, y });
    },

    lineTo(x, y): void {
      pending.push({ op: "line", x, y });
    },

    strokePath(): void {
      if (pending.length === 0) return;
      commands.push(...pending);
      commands.push({ op: "strokePath" });
      pending = [];
    },

    clear(): void {
      commands.length = 0;
      pending = [];
    },
  };
}

function cssColor(color: number): string {
  return `#${(color & 0xffffff).toString(16).padStart(6, "0")}`;
}

function radiusOf(
  radius: CornerRadius,
  w: number,
  h: number,
): [number, number, number, number] {
  const clamp = (r: number) => Math.max(0, Math.min(r, w / 2, h / 2));
  if (typeof radius === "number") {
    const r = clamp(radius);
    return [r, r, r, r];
  }
  return [
    clamp(radius.tl),
    clamp(radius.tr),
    clamp(radius.br),
    clamp(radius.bl),
  ];
}

function pathRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: CornerRadius,
): void {
  const [tl, tr, br, bl] = radiusOf(radius, w, h);
  ctx.beginPath();
  ctx.moveTo(x + tl, y);
  ctx.arcTo(x + w, y, x + w, y + h, tr);
  ctx.arcTo(x + w, y + h, x, y + h, br);
  ctx.arcTo(x, y + h, x, y, bl);
  ctx.arcTo(x, y, x + w, y, tl);
  ctx.closePath();
}

export interface PaintTransform {
  x?: number;
  y?: number;
  scale?: number;
  rotation?: number;
  alpha?: number;
}

/**
 * How stroked path corners are joined.
 *
 * Phaser's WebGL Graphics renderer does not build true miter joins: it batches
 * one quad per segment and bridges the corners. Canvas 2D's `miter` extends each
 * corner by half the line width, which differs slightly on stroked rectangles
 * (the "pixel" eye style). Measured across every style and species in
 * `bench/harness`, `miter` is the closest of the three in 30 of 31 renders, so
 * it is the default.
 */
let joinMode: CanvasLineJoin = "miter";

/** Override the stroke join; used by the comparison harness. */
export function setPenJoin(join: CanvasLineJoin): void {
  joinMode = join;
}

/**
 * Replay a recorded pen onto a 2D context.
 *
 * Mirrors how Phaser renders a `Graphics` object: the transform is the game
 * object's position/scale/rotation, and `alpha` multiplies every style alpha.
 */
export function paintPen(
  ctx: CanvasRenderingContext2D,
  commands: readonly Command[],
  t: PaintTransform = {},
): void {
  const x = t.x ?? 0;
  const y = t.y ?? 0;
  const scale = t.scale ?? 1;
  const rotation = t.rotation ?? 0;
  const alpha = t.alpha ?? 1;
  if (alpha <= 0) return;

  ctx.save();
  // Inherit any alpha the caller already set, so a group fade (the menu's
  // intro) composites instead of being overwritten by each draw call.
  const inherited = ctx.globalAlpha;
  ctx.translate(x, y);
  if (rotation) ctx.rotate(rotation);
  if (scale !== 1) ctx.scale(scale, scale);

  let fill = "#000000";
  let fillAlpha = 1;
  let stroke = "#000000";
  let strokeAlpha = 1;
  let lineWidth = 1;

  ctx.lineJoin = joinMode;
  ctx.lineCap = "butt";

  for (const c of commands) {
    switch (c.op) {
      case "fillStyle":
        fill = cssColor(c.color);
        fillAlpha = c.alpha;
        break;
      case "lineStyle":
        stroke = cssColor(c.color);
        strokeAlpha = c.alpha;
        lineWidth = c.width;
        break;
      case "circle":
        ctx.beginPath();
        ctx.arc(c.x, c.y, Math.max(0, c.r), 0, Math.PI * 2);
        if (c.mode === "fill") {
          ctx.globalAlpha = inherited * alpha * fillAlpha;
          ctx.fillStyle = fill;
          ctx.fill();
        } else {
          ctx.globalAlpha = inherited * alpha * strokeAlpha;
          ctx.strokeStyle = stroke;
          ctx.lineWidth = lineWidth;
          ctx.stroke();
        }
        break;
      case "ellipse":
        ctx.beginPath();
        ctx.ellipse(
          c.x,
          c.y,
          Math.abs(c.w) / 2,
          Math.abs(c.h) / 2,
          0,
          0,
          Math.PI * 2,
        );
        ctx.globalAlpha = inherited * alpha * fillAlpha;
        ctx.fillStyle = fill;
        ctx.fill();
        break;
      case "rect":
        ctx.globalAlpha = inherited * alpha * fillAlpha;
        ctx.fillStyle = fill;
        ctx.fillRect(c.x, c.y, c.w, c.h);
        break;
      case "rrect":
        pathRoundedRect(ctx, c.x, c.y, c.w, c.h, c.radius);
        ctx.globalAlpha = inherited * alpha * fillAlpha;
        ctx.fillStyle = fill;
        ctx.fill();
        break;
      case "triangle":
        ctx.beginPath();
        ctx.moveTo(c.x1, c.y1);
        ctx.lineTo(c.x2, c.y2);
        ctx.lineTo(c.x3, c.y3);
        ctx.closePath();
        ctx.globalAlpha = inherited * alpha * fillAlpha;
        ctx.fillStyle = fill;
        ctx.fill();
        break;
      case "points":
        ctx.globalAlpha =
          inherited * alpha * (c.mode === "fill" ? fillAlpha : strokeAlpha);
        ctx.beginPath();
        c.pts.forEach((p, i) => {
          if (i === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        });
        if (c.close) ctx.closePath();
        if (c.mode === "fill") {
          ctx.fillStyle = fill;
          ctx.fill();
        } else {
          ctx.strokeStyle = stroke;
          ctx.lineWidth = lineWidth;
          ctx.stroke();
        }
        break;
      case "begin":
        ctx.beginPath();
        break;
      case "move":
        ctx.moveTo(c.x, c.y);
        break;
      case "line":
        ctx.lineTo(c.x, c.y);
        break;
      case "strokePath":
        ctx.globalAlpha = inherited * alpha * strokeAlpha;
        ctx.strokeStyle = stroke;
        ctx.lineWidth = lineWidth;
        ctx.stroke();
        break;
    }
  }

  ctx.restore();
}
