// client/lib/minigame/flappy-core.ts
//
// The Flappy Card game loop, with no canvas and no DOM.
//
// Split out so the physics, scoring and collision can be tested at a fixed
// timestep instead of only by playing it. The renderer draws whatever state
// this produces; it owns nothing.
//
// Coordinates are in game units (the canvas' logical size), not device pixels,
// so a resized canvas does not change how the game plays.

export interface FlappyConfig {
  /** Logical play area. */
  width: number;
  height: number;
  /** Downward acceleration, units per second squared. */
  gravity: number;
  /** Upward impulse applied per flap, units per second. */
  flapVelocity: number;
  /** Vertical size of the gap the card must fly through. */
  gapHeight: number;
  /** Horizontal size of an obstacle. */
  obstacleWidth: number;
  /** Horizontal scroll speed, units per second. */
  speed: number;
  /** Distance between consecutive obstacles. */
  spacing: number;
  /** Card size, used for collision. */
  birdWidth: number;
  birdHeight: number;
}

export const FLAPPY_CONFIG: FlappyConfig = {
  width: 480,
  height: 300,
  gravity: 900,
  flapVelocity: -280,
  gapHeight: 110,
  obstacleWidth: 46,
  speed: 130,
  spacing: 220,
  birdWidth: 26,
  birdHeight: 34,
};

export type FlappyPhase = "ready" | "playing" | "dead";

export interface Obstacle {
  /** Left edge, in game units. */
  x: number;
  /** Top of the gap. */
  gapTop: number;
  /** Scored already, so it cannot count twice. */
  passed: boolean;
}

export interface FlappyState {
  phase: FlappyPhase;
  /** Vertical centre of the card. */
  birdY: number;
  /** Vertical velocity, units per second. */
  birdVy: number;
  obstacles: Obstacle[];
  score: number;
  /** Horizontal distance travelled, used to space obstacles. */
  distance: number;
  /** Rotation hint for the renderer, in radians. Clamped so it never spins. */
  tilt: number;
}

/** Largest step the simulation will take. */
const MAX_STEP_SECONDS = 0.05;

export function createState(config: FlappyConfig = FLAPPY_CONFIG): FlappyState {
  return {
    phase: "ready",
    birdY: config.height / 2,
    birdVy: 0,
    obstacles: [],
    score: 0,
    distance: 0,
    tilt: 0,
  };
}

/**
 * Apply a flap.
 *
 * From `ready` this starts the game, which is what lets one tap both begin and
 * control it — the first tap should not be a wasted jump.
 */
export function flap(
  state: FlappyState,
  config: FlappyConfig = FLAPPY_CONFIG,
): void {
  if (state.phase === "dead") return;
  if (state.phase === "ready") state.phase = "playing";
  state.birdVy = config.flapVelocity;
}

export interface StepEvents {
  /** Points scored this step. */
  scored: number;
  /** True on the step the card first hits something. */
  died: boolean;
}

/**
 * Advance the simulation by `dtMs`.
 *
 * Deliberately tolerant of a large delta (a backgrounded tab, a long frame):
 * the step is clamped rather than sub-stepped, because sub-stepping a 30-second
 * pause would fast-forward the player through several obstacles.
 */
export function step(
  state: FlappyState,
  dtMs: number,
  config: FlappyConfig = FLAPPY_CONFIG,
  random: () => number = Math.random,
): StepEvents {
  const events: StepEvents = { scored: 0, died: false };
  if (state.phase !== "playing") return events;

  const dt = Math.min(MAX_STEP_SECONDS, Math.max(0, dtMs / 1000));
  if (dt === 0) return events;

  // --- vertical motion ----------------------------------------------------
  state.birdVy += config.gravity * dt;
  state.birdY += state.birdVy * dt;

  // Nose down while falling, nose up while rising, so the card reads as flying.
  state.tilt = Math.max(-0.5, Math.min(1.1, state.birdVy / 700));

  // --- horizontal scroll --------------------------------------------------
  state.distance += config.speed * dt;
  for (const obstacle of state.obstacles) obstacle.x -= config.speed * dt;

  // Retire obstacles that have left the play area.
  state.obstacles = state.obstacles.filter(
    (o) => o.x + config.obstacleWidth > 0,
  );

  // --- spawn --------------------------------------------------------------
  const last = state.obstacles[state.obstacles.length - 1];
  // The gap is kept away from both edges so every obstacle is passable.
  const margin = config.gapHeight / 2 + 12;
  const maxGapTop = config.height - margin - config.gapHeight;

  if (!last || last.x <= config.width - config.spacing) {
    const gapTop = margin + random() * Math.max(1, maxGapTop - margin);
    state.obstacles.push({ x: config.width, gapTop, passed: false });
  }

  // --- scoring ------------------------------------------------------------
  const birdLeft = config.width * 0.28 - config.birdWidth / 2;
  for (const obstacle of state.obstacles) {
    if (!obstacle.passed && obstacle.x + config.obstacleWidth < birdLeft) {
      obstacle.passed = true;
      state.score += 1;
      events.scored += 1;
    }
  }

  // --- collision ----------------------------------------------------------
  if (hitsAnything(state, config)) {
    state.phase = "dead";
    events.died = true;
  }

  return events;
}

/** Floors, ceiling and obstacles, in one place. */
export function hitsAnything(
  state: FlappyState,
  config: FlappyConfig = FLAPPY_CONFIG,
): boolean {
  const half = config.birdHeight / 2;
  if (state.birdY - half <= 0) return true;
  if (state.birdY + half >= config.height) return true;

  const birdLeft = config.width * 0.28 - config.birdWidth / 2;
  const birdRight = birdLeft + config.birdWidth;

  for (const obstacle of state.obstacles) {
    const oLeft = obstacle.x;
    const oRight = obstacle.x + config.obstacleWidth;
    // No horizontal overlap: the card is between obstacles.
    if (birdRight < oLeft || birdLeft > oRight) continue;

    const gapBottom = obstacle.gapTop + config.gapHeight;
    // The card is safe only when it fits *entirely* inside the gap. Every
    // other case — clipped by the top stack, by the bottom stack, or square in
    // the middle of one — is a hit.
    const insideGap =
      state.birdY - half >= obstacle.gapTop && state.birdY + half <= gapBottom;
    if (!insideGap) return true;
  }

  return false;
}
