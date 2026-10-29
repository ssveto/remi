// client/lib/visitor-spec.ts
//
// The rules behind the table visitors: which insect spawns, when, where it
// enters, and the path it crawls. Everything here is pure so the geometry and
// the spawn odds can be tested without Phaser.
//
// Design constraints that shaped this:
//
//  - **Spawn off the visible edge, not the canvas edge.** The scene is a fixed
//    1920x1080 design space under `Scale.ENVELOP`, cropped to fit the viewport,
//    so design-space (0,0) can be far off-screen on a phone. Callers pass the
//    visible area, not the canvas.
//  - **Stay under the cards.** Depth is handled by the caller; here it only
//    matters that a visitor never needs to interact with gameplay.
//  - **Small and slow.** A visitor is decoration: it wanders a band of felt,
//    pauses to look around, and leaves. It is not a target and never competes
//    with a card for a tap.

/** The three insects. Weights are relative, not percentages. */
export type InsectId = "ladybug" | "leaf-beetle" | "lucky-bug";

export interface InsectType {
  id: InsectId;
  /** Shell colour. */
  body: number;
  /** Spot/head colour. */
  accent: number;
  /** Relative spawn weight. */
  weight: number;
  /** Shown briefly where the insect was tapped. */
  tappedLabel: string;
}

/**
 * Spawn table.
 *
 * The golden bug is the rare one (10%), which is what makes it feel worth
 * tapping. Kept as weights rather than a hardcoded 10% so adding a fourth
 * insect does not require rebalancing by hand.
 */
export const INSECT_TYPES: readonly InsectType[] = [
  {
    id: "ladybug",
    body: 0xd8402f,
    accent: 0x1b1b1b,
    weight: 45,
    tappedLabel: "Pobjegla!",
  },
  {
    id: "leaf-beetle",
    body: 0x2f9e5f,
    accent: 0x12341f,
    weight: 45,
    tappedLabel: "Pobjegla!",
  },
  {
    id: "lucky-bug",
    body: 0xe8b73a,
    accent: 0x6b4a12,
    weight: 10,
    tappedLabel: "+1 sreće!",
  },
];

/** How long between visitors, in ms. */
export const SPAWN_DELAY_MS = { min: 40_000, max: 90_000 } as const;

/** How long a visitor pauses mid-crawl to look around, in ms. */
export const PAUSE_MS = { min: 2_000, max: 4_000 } as const;

/** Where along the path the pause happens (0..1). */
export const PAUSE_AT = 0.45;

/** How far outside the visible edge a visitor starts, in design px. */
export const EDGE_MARGIN = 26;

/** Crawl duration bounds, in ms. Roughly 40-60 px/s of travel. */
export const CRAWL_MS = { min: 9_000, max: 16_000 } as const;

/**
 * Pick an insect from a 0..1 roll.
 *
 * Deterministic for a given roll, which is what lets the odds be tested.
 */
export function pickInsectType(roll: number): InsectType {
  const total = INSECT_TYPES.reduce((sum, t) => sum + t.weight, 0);
  let remaining = clamp01(roll) * total;

  for (const type of INSECT_TYPES) {
    if (remaining < type.weight) return type;
    remaining -= type.weight;
  }
  // `roll === 1` lands here; the last entry is the correct answer.
  return INSECT_TYPES[INSECT_TYPES.length - 1];
}

/** A delay between visitors, from a 0..1 roll. */
export function nextSpawnDelay(roll: number): number {
  return lerp(SPAWN_DELAY_MS.min, SPAWN_DELAY_MS.max, clamp01(roll));
}

/** How long the mid-path pause lasts, from a 0..1 roll. */
export function pauseDuration(roll: number): number {
  return lerp(PAUSE_MS.min, PAUSE_MS.max, clamp01(roll));
}

/** Crawl duration for a path of `length` design px, from a 0..1 roll. */
export function crawlDuration(length: number, roll: number): number {
  const base = lerp(CRAWL_MS.min, CRAWL_MS.max, clamp01(roll));
  // A shorter crossing should not take the same time as a full one, or a bug
  // entering near a corner would crawl absurdly slowly.
  const scale = Math.min(1, Math.max(0.4, length / 1400));
  return Math.round(base * scale);
}

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface SpawnPlan {
  /** Where the visitor starts, just outside the visible area. */
  from: Point;
  /** Where it is heading, just past the opposite edge. */
  to: Point;
}

/**
 * Choose an entry edge from a 0..1 roll and build a start/end pair.
 *
 * The visitor always enters off-screen and leaves off the far side, so it never
 * pops into existence in front of the player.
 */
export function chooseSpawn(area: Rect, roll: number): SpawnPlan {
  const r = clamp01(roll);
  const { left, top, right, bottom, width, height } = area;
  const m = EDGE_MARGIN;

  // Cross the *shorter* axis for horizontal/vertical entries so the walk stays
  // in view for a sensible amount of time on a wide table.
  if (r < 0.4) {
    // Left -> right, at a random height.
    const y = top + height * (0.25 + 0.5 * fract(r * 7.31));
    return { from: { x: left - m, y }, to: { x: right + m, y } };
  }
  if (r < 0.8) {
    // Right -> left.
    const y = top + height * (0.25 + 0.5 * fract(r * 5.77));
    return { from: { x: right + m, y }, to: { x: left - m, y } };
  }
  if (r < 0.9) {
    // Bottom -> top, entering under the hand.
    const x = left + width * (0.15 + 0.3 * fract(r * 3.17));
    return { from: { x, y: bottom + m }, to: { x, y: top - m } };
  }
  // Top -> bottom.
  const x = left + width * (0.15 + 0.3 * fract(r * 9.13));
  return { from: { x, y: top - m }, to: { x, y: bottom + m } };
}

/**
 * Build the crawl path between two points.
 *
 * A straight line reads as a sliding sprite; a shallow sine offset along the
 * perpendicular reads as something wandering. `amplitude` is the maximum
 * sideways deviation in design px, so the caller keeps it inside the felt it
 * wants the visitor to stay on.
 */
export function buildCrawlPath(
  from: Point,
  to: Point,
  amplitude: number,
  steps = 24,
  waves = 1.6,
): Point[] {
  const count = Math.max(2, Math.round(steps));
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy) || 1;

  // Perpendicular unit vector, to offset sideways.
  const px = -dy / len;
  const py = dx / len;

  const points: Point[] = [];
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    // The envelope `sin(t*PI)` is zero at both ends, which forces the path to
    // start and end exactly on the line between the points. Without it the
    // wobble's own sine only vanishes at the ends for whole-number `waves`, so
    // a fractional wave count would move the entry/exit points off the edge the
    // caller chose.
    const envelope = Math.sin(t * Math.PI);
    const wobble = Math.sin(t * Math.PI * waves) * envelope * amplitude;
    points.push({
      x: from.x + dx * t + px * wobble,
      y: from.y + dy * t + py * wobble,
    });
  }
  return points;
}

/**
 * Position along a polyline for a progress value in 0..1.
 *
 * Also returns the heading, so the sprite can face the way it is walking
 * instead of always pointing right.
 */
export function pointAtProgress(
  points: readonly Point[],
  progress: number,
): { point: Point; angle: number } {
  if (points.length === 0) return { point: { x: 0, y: 0 }, angle: 0 };
  if (points.length === 1) return { point: { ...points[0] }, angle: 0 };

  const p = clamp01(progress) * (points.length - 1);
  const index = Math.min(points.length - 2, Math.floor(p));
  const local = p - index;

  const a = points[index];
  const b = points[index + 1];
  return {
    point: {
      x: a.x + (b.x - a.x) * local,
      y: a.y + (b.y - a.y) * local,
    },
    angle: Math.atan2(b.y - a.y, b.x - a.x),
  };
}

/** Total length of a polyline, in design px. */
export function pathLength(points: readonly Point[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += Math.hypot(
      points[i].x - points[i - 1].x,
      points[i].y - points[i - 1].y,
    );
  }
  return total;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function lerp(min: number, max: number, t: number): number {
  return Math.round(min + (max - min) * t);
}

/** Fractional part, used to derive a second independent value from one roll. */
function fract(value: number): number {
  return value - Math.floor(value);
}
