// client/lib/minigame/dino-core.ts
//
// Dino Run, in cards: a single card hops over stacks that slide in from the
// right. One collision ends the round, and the scroll speeds up as the score
// climbs so a good run eventually outpaces anyone.
//
// Jump physics are tuned against the tallest obstacle rather than by feel, and
// a test asserts the relationship — otherwise a later tweak to gravity could
// quietly make the game impossible.

export interface DinoConfig {
  width: number;
  height: number;
  /** The line the player runs along. */
  groundY: number;
  /** Fixed horizontal position of the player. */
  playerX: number;
  playerWidth: number;
  playerHeight: number;
  gravity: number;
  /** Negative: upward. */
  jumpVelocity: number;
  /** Scroll speed at score 0. */
  speed: number;
  /** Extra speed per point, capped so it never becomes unplayable. */
  speedGainPerPoint: number;
  maxSpeed: number;
  /** Horizontal distance between obstacles. */
  spacing: number;
  obstacleWidth: number;
  obstacleHeightMin: number;
  obstacleHeightMax: number;
}

export const DINO_CONFIG: DinoConfig = {
  width: 480,
  height: 300,
  groundY: 258,
  playerX: 80,
  playerWidth: 26,
  playerHeight: 34,
  gravity: 1500,
  jumpVelocity: -520,
  speed: 210,
  speedGainPerPoint: 4,
  maxSpeed: 340,
  spacing: 250,
  obstacleWidth: 34,
  obstacleHeightMin: 34,
  obstacleHeightMax: 62,
};

export type DinoPhase = "ready" | "playing" | "dead";

export interface DinoObstacle {
  x: number;
  height: number;
  passed: boolean;
}

export interface DinoState {
  phase: DinoPhase;
  /** Vertical centre of the player. */
  playerY: number;
  vy: number;
  grounded: boolean;
  obstacles: DinoObstacle[];
  score: number;
}

const MAX_STEP_SECONDS = 0.05;

/** Vertical centre of the player when standing on the ground. */
export function restingY(config: DinoConfig = DINO_CONFIG): number {
  return config.groundY - config.playerHeight / 2;
}

export function createState(config: DinoConfig = DINO_CONFIG): DinoState {
  return {
    phase: "ready",
    playerY: restingY(config),
    vy: 0,
    grounded: true,
    obstacles: [],
    score: 0,
  };
}

/** Jump. From `ready` this also starts the round, so the first tap is the jump. */
export function jump(state: DinoState, config: DinoConfig = DINO_CONFIG): void {
  if (state.phase === "dead") return;
  if (state.phase === "ready") state.phase = "playing";
  // Ignored mid-air: no double jumps, so the timing stays the skill.
  if (!state.grounded) return;

  state.vy = config.jumpVelocity;
  state.grounded = false;
}

export interface DinoEvents {
  scored: number;
  died: boolean;
}

/** Current scroll speed, which rises with the score. */
export function currentSpeed(
  state: DinoState,
  config: DinoConfig = DINO_CONFIG,
): number {
  return Math.min(
    config.maxSpeed,
    config.speed + state.score * config.speedGainPerPoint,
  );
}

export function step(
  state: DinoState,
  dtMs: number,
  config: DinoConfig = DINO_CONFIG,
  random: () => number = Math.random,
): DinoEvents {
  const events: DinoEvents = { scored: 0, died: false };
  if (state.phase !== "playing") return events;

  const dt = Math.min(MAX_STEP_SECONDS, Math.max(0, dtMs / 1000));
  if (dt === 0) return events;

  const speed = currentSpeed(state, config);
  const rest = restingY(config);

  // --- vertical motion ----------------------------------------------------
  state.vy += config.gravity * dt;
  state.playerY += state.vy * dt;

  if (state.playerY >= rest) {
    state.playerY = rest;
    state.vy = 0;
    state.grounded = true;
  }

  // --- scroll and spawn ---------------------------------------------------
  for (const obstacle of state.obstacles) obstacle.x -= speed * dt;
  state.obstacles = state.obstacles.filter(
    (o) => o.x + config.obstacleWidth > 0,
  );

  const last = state.obstacles[state.obstacles.length - 1];
  if (!last || last.x <= config.width - config.spacing) {
    const span = config.obstacleHeightMax - config.obstacleHeightMin;
    state.obstacles.push({
      x: config.width,
      height:
        config.obstacleHeightMin + span * Math.min(1, Math.max(0, random())),
      passed: false,
    });
  }

  // --- scoring ------------------------------------------------------------
  const playerLeft = config.playerX - config.playerWidth / 2;
  for (const obstacle of state.obstacles) {
    if (!obstacle.passed && obstacle.x + config.obstacleWidth < playerLeft) {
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

export function hitsAnything(
  state: DinoState,
  config: DinoConfig = DINO_CONFIG,
): boolean {
  const halfW = config.playerWidth / 2;
  const halfH = config.playerHeight / 2;

  const playerLeft = config.playerX - halfW;
  const playerRight = config.playerX + halfW;
  const playerTop = state.playerY - halfH;
  const playerBottom = state.playerY + halfH;

  for (const obstacle of state.obstacles) {
    const oLeft = obstacle.x;
    const oRight = obstacle.x + config.obstacleWidth;
    const oTop = config.groundY - obstacle.height;
    const oBottom = config.groundY;

    if (
      playerRight > oLeft &&
      playerLeft < oRight &&
      playerBottom > oTop &&
      playerTop < oBottom
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Peak height above the ground for a jump.
 *
 * `v^2 / 2g`. Kept as a function because the tallest obstacle has to stay below
 * it, and that is asserted in the tests rather than left to a comment.
 */
export function jumpHeight(config: DinoConfig = DINO_CONFIG): number {
  return (config.jumpVelocity * config.jumpVelocity) / (2 * config.gravity);
}
