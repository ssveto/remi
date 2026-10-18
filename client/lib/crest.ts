// client/lib/crest.ts
//
// The theme's emblem: a small vector sigil drawn with Graphics only (like
// `eyes.ts`, no textures). Each curated palette maps to one crest id via
// `theme-identity.ts`; this module turns that id into shapes.
//
//   const g = scene.add.graphics();
//   drawCrest(g, "bolt", 40, { primary: p.primary, gold: p.gold });
//
// All shapes are authored in a normalised [-1, 1] box and scaled to `size`, so
// the same recipe reads at 24px (a button) or 480px (a watermark).
import * as Phaser from "phaser";
import type { Crest } from "./theme-identity";

export interface CrestColors {
  /** Main body colour (usually the palette primary). */
  primary: number;
  /** Accent / highlight colour (usually the palette gold). */
  gold: number;
}

/** Scale a normalised outline into a Graphics path at `s` half-extent. */
function poly(
  g: Phaser.GameObjects.Graphics,
  pts: number[][],
  s: number,
  color: number,
  alpha = 1,
): void {
  g.fillStyle(color, alpha);
  g.fillPoints(
    pts.map(([x, y]) => ({ x: x * s, y: y * s })),
    true,
  );
}

function stroke(
  g: Phaser.GameObjects.Graphics,
  pts: number[][],
  s: number,
  color: number,
  width: number,
  alpha = 1,
): void {
  g.lineStyle(width, color, alpha);
  g.strokePoints(
    pts.map(([x, y]) => ({ x: x * s, y: y * s })),
    true,
    true,
  );
}

const STAR = [
  [0, -1],
  [0.22, -0.31],
  [0.95, -0.31],
  [0.36, 0.12],
  [0.59, 0.81],
  [0, 0.38],
  [-0.59, 0.81],
  [-0.36, 0.12],
  [-0.95, -0.31],
  [-0.22, -0.31],
];

const LEAF = [
  [0, -1],
  [0.5, -0.5],
  [0.66, 0.08],
  [0.34, 0.68],
  [0, 1],
  [-0.34, 0.68],
  [-0.66, 0.08],
  [-0.5, -0.5],
];

const BOLT = [
  [0.2, -1],
  [-0.48, 0.12],
  [-0.06, 0.12],
  [-0.22, 1],
  [0.5, -0.12],
  [0.06, -0.12],
];

const FLAME = [
  [0, -1],
  [0.34, -0.36],
  [0.56, 0.06],
  [0.48, 0.58],
  [0, 1],
  [-0.48, 0.58],
  [-0.56, 0.06],
  [-0.34, -0.36],
];

const CRYSTAL = [
  [0, -1],
  [0.62, -0.48],
  [0.76, 0.18],
  [0, 1],
  [-0.76, 0.18],
  [-0.62, -0.48],
];

/** Draw one crest centred on the Graphics' origin, filling a `size` box. */
function drawShape(
  g: Phaser.GameObjects.Graphics,
  id: Crest,
  size: number,
  c: CrestColors,
): void {
  const s = size / 2;
  const w = Math.max(1.5, size * 0.06);
  switch (id) {
    case "leaf":
      poly(g, LEAF, s, c.primary);
      g.lineStyle(w, c.gold, 0.9);
      g.beginPath();
      g.moveTo(0, -s * 0.86);
      g.lineTo(0, s * 0.86);
      g.strokePath();
      break;
    case "star":
      poly(g, STAR, s, c.primary);
      poly(g, STAR, s * 0.55, c.gold, 0.85);
      break;
    case "bolt":
      poly(g, BOLT, s, c.primary);
      break;
    case "flame":
      poly(g, FLAME, s, c.primary);
      poly(g, FLAME, s * 0.5, c.gold, 0.85);
      break;
    case "wave": {
      g.lineStyle(w, c.primary, 1);
      for (let row = -1; row <= 1; row++) {
        const off = row * s * 0.5;
        const amp = s * 0.22;
        g.beginPath();
        for (let i = 0; i <= 24; i++) {
          const x = (i / 24) * 2 - 1;
          const y = off / s - Math.sin(x * Math.PI * 1.5) * (amp / s);
          if (i === 0) g.moveTo(x * s, y * s);
          else g.lineTo(x * s, y * s);
        }
        g.strokePath();
      }
      break;
    }
    case "sun": {
      const r = s * 0.52;
      const ray = Math.max(1.5, size * 0.05);
      g.lineStyle(ray, c.gold, 0.95);
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2;
        g.beginPath();
        g.moveTo(Math.cos(a) * r * 1.15, Math.sin(a) * r * 1.15);
        g.lineTo(Math.cos(a) * r * 1.7, Math.sin(a) * r * 1.7);
        g.strokePath();
      }
      g.fillStyle(c.primary, 1);
      g.fillCircle(0, 0, r);
      g.fillStyle(c.gold, 0.85);
      g.fillCircle(0, 0, r * 0.55);
      break;
    }
    case "crystal":
    default:
      poly(g, CRYSTAL, s, c.primary);
      stroke(g, CRYSTAL, s, c.gold, w, 0.9);
      g.lineStyle(w * 0.8, c.gold, 0.7);
      g.beginPath();
      g.moveTo(0, -s);
      g.lineTo(0, s);
      g.moveTo(-s * 0.62, -s * 0.48);
      g.lineTo(s * 0.62, -s * 0.48);
      g.strokePath();
      break;
  }
}

/**
 * Draw a crest onto an existing Graphics object, centred on its origin. The
 * caller owns positioning, alpha, and depth (so it can be a button glyph, a
 * header motif, or a faint watermark).
 */
export function drawCrest(
  g: Phaser.GameObjects.Graphics,
  id: Crest,
  size: number,
  colors: CrestColors,
): void {
  g.clear();
  drawShape(g, id, size, colors);
}

/** Convenience: a new crest Graphics at (x, y), ready to add to a container. */
export function createCrest(
  scene: Phaser.Scene,
  x: number,
  y: number,
  id: Crest,
  size: number,
  colors: CrestColors,
  depth?: number,
): Phaser.GameObjects.Graphics {
  const g = scene.add.graphics({ x, y });
  if (depth !== undefined) g.setDepth(depth);
  drawCrest(g, id, size, colors);
  return g;
}
