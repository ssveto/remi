// client/lib/ambience-spec.ts
//
// The ambience recipes (drifting particles) and the numeric constants shared by
// the two backdrop renderers:
//
//   - lib/theme-background.ts  — Phaser, used by the game scenes
//   - lib/backdrop-2d.ts       — Canvas 2D, used by the HTML menu
//
// Keeping them here means the menu's backdrop and the in-game backdrop cannot
// drift apart, and both stay Phaser-free so the menu can paint before the
// engine loads.

import type { Ambience } from "./theme-identity";
import { mix } from "./palette";

/** Which accent role a mood particle's colour is mixed from. */
export type MoodColorRole = "accent" | "white" | "warm" | "cool";

/** How a mood particle is drawn. */
export type MoodShape = "dot" | "ring" | "glyph" | "streak" | "cloud" | "petal";

/** Motion + look of one ambience kind. */
export interface MoodSpec {
  /** Base particle count (reduced on weak devices). */
  count: number;
  /** Dot radius range in design px. */
  radius: [number, number];
  /** Normalized velocity — fractions of the area cycled per second. */
  vx: [number, number];
  vy: [number, number];
  /** Horizontal / vertical sway amplitude (design px) and its frequency range. */
  sway: number;
  swayY: number;
  swaySpeed: [number, number];
  /** Edges the particle wraps across: "y" keeps its column, "xy" is toroidal. */
  wrap: "y" | "xy";
  shape: MoodShape;
  fill: MoodColorRole;
  /** Per-particle alpha range. */
  alpha: [number, number];
  /** Flicker the alpha like a live spark. */
  twinkle: boolean;
}

/**
 * One recipe per ambience. Everything stays transform-only (position / alpha),
 * so the mood layer is cheap next to the star field it shares the backdrop with.
 */
export const MOODS: Record<Ambience, MoodSpec> = {
  embers: {
    count: 46,
    radius: [1.3, 3],
    vx: [-0.012, 0.012],
    vy: [-0.12, -0.05],
    sway: 7,
    swayY: 4,
    swaySpeed: [0.4, 1.1],
    wrap: "y",
    shape: "dot",
    fill: "warm",
    alpha: [0.45, 1],
    twinkle: true,
  },
  snow: {
    count: 60,
    radius: [1.2, 2.6],
    vx: [-0.018, 0.018],
    vy: [0.03, 0.08],
    sway: 16,
    swayY: 3,
    swaySpeed: [0.3, 0.8],
    wrap: "y",
    shape: "dot",
    fill: "white",
    alpha: [0.5, 0.95],
    twinkle: true,
  },
  glyphs: {
    count: 40,
    radius: [1.4, 2],
    vx: [0, 0],
    vy: [0.14, 0.32],
    sway: 0,
    swayY: 0,
    swaySpeed: [0.6, 0.6],
    wrap: "y",
    shape: "glyph",
    fill: "accent",
    alpha: [0.3, 0.75],
    twinkle: true,
  },
  fireflies: {
    count: 26,
    radius: [1.6, 3],
    vx: [-0.02, 0.02],
    vy: [-0.02, 0.02],
    sway: 12,
    swayY: 10,
    swaySpeed: [0.5, 1.3],
    wrap: "xy",
    shape: "dot",
    fill: "accent",
    alpha: [0.35, 1],
    twinkle: true,
  },
  comets: {
    count: 14,
    radius: [1.6, 2.6],
    vx: [0.06, 0.14],
    vy: [0.03, 0.07],
    sway: 0,
    swayY: 0,
    swaySpeed: [0.6, 0.6],
    wrap: "xy",
    shape: "streak",
    fill: "accent",
    alpha: [0.3, 0.85],
    twinkle: false,
  },
  bubbles: {
    count: 28,
    radius: [2.5, 6.5],
    vx: [-0.008, 0.008],
    vy: [-0.05, -0.02],
    sway: 10,
    swayY: 2,
    swaySpeed: [0.4, 1],
    wrap: "y",
    shape: "ring",
    fill: "cool",
    alpha: [0.22, 0.55],
    twinkle: false,
  },
  clouds: {
    count: 16,
    radius: [10, 22],
    vx: [0.008, 0.022],
    vy: [-0.002, 0.002],
    sway: 10,
    swayY: 5,
    swaySpeed: [0.15, 0.4],
    wrap: "xy",
    shape: "cloud",
    fill: "white",
    alpha: [0.08, 0.2],
    twinkle: false,
  },
  petals: {
    count: 34,
    radius: [2.2, 4],
    vx: [-0.03, 0.03],
    vy: [0.04, 0.1],
    sway: 22,
    swayY: 6,
    swaySpeed: [0.4, 1],
    wrap: "y",
    shape: "petal",
    fill: "warm",
    alpha: [0.4, 0.85],
    twinkle: false,
  },
};

/** Resolve a mood particle's colour from the live theme accent. */
export function moodColor(role: MoodColorRole, accent: number): number {
  switch (role) {
    case "white":
      return mix(0xffffff, accent, 0.22);
    case "warm":
      return mix(0xff9a3c, accent, 0.35);
    case "cool":
      return mix(0x9fe8ff, accent, 0.4);
    default:
      return accent;
  }
}

/** Parallax budget for each layer, in design px at full pointer deflection. */
export const BACKDROP_MOTION = {
  /** Nearest star layer. */
  starParallax: 26,
  /** Mood particles. */
  moodParallax: 18,
  /** Floors, so a reduced field never looks broken. */
  starCountMin: 18,
  moodCountMin: 8,
  /** Glow pulse range and full out-and-back cycle. */
  glowAlphaMin: 0.5,
  glowAlphaMax: 0.85,
  glowCycleMs: 8400,
} as const;
