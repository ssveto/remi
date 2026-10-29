// client/lib/minigame/chip-core.ts
//
// Chip Toss: a power-meter game. A meter sweeps up and down; tapping locks the
// current power and throws a chip at the cup. Land it in the cup and the cup
// moves somewhere else; miss three times and the round is over.
//
// The mechanic is deliberately a judgement call rather than a reflex test: the
// cup's distance is fixed for the whole attempt, so the player has to read it
// and stop the meter at the right power. That also means the game is fully
// deterministic given taps, which is what makes it testable.

export interface ChipConfig {
  width: number;
  height: number;
  /** Where chips land and where the cup sits. */
  groundY: number;
  /** Launch point. */
  launchX: number;
  /** Height of the launch point above the ground. */
  launchHeight: number;
  gravity: number;
  /** Launch speed at power 0 and at power 1. */
  minSpeed: number;
  maxSpeed: number;
  /** Fixed launch angle, in degrees. */
  angleDeg: number;
  /** Cup opening width; the chip must land within half of it. */
  cupWidth: number;
  /**
   * How far the cup sits from the launch point, horizontally — not from the
   * left edge of the canvas. The chip starts at `launchX`, so a cup measured in
   * absolute coordinates would be short by exactly that offset.
   */
  cupDistanceMin: number;
  cupDistanceMax: number;
  /** How long the meter takes to sweep from 0 to 1 and back. */
  meterMs: number;
  lives: number;
  /** How long the hit/miss is shown before the next attempt. */
  resultMs: number;
}

export const CHIP_CONFIG: ChipConfig = {
  width: 480,
  height: 300,
  groundY: 262,
  launchX: 54,
  launchHeight: 26,
  gravity: 900,
  minSpeed: 330,
  maxSpeed: 660,
  angleDeg: 45,
  cupWidth: 54,
  cupDistanceMin: 150,
  cupDistanceMax: 380,
  meterMs: 1400,
  lives: 3,
  resultMs: 750,
};

export type ChipPhase = "aim" | "fly" | "result" | "dead";

export interface ChipState {
  phase: ChipPhase;
  /** Current meter value, 0..1. */
  power: number;
  /** Elapsed time in the current meter sweep. */
  meterElapsed: number;
  /** Where the cup sits, in game units from the left edge. */
  cupX: number;
  chipX: number;
  chipY: number;
  vx: number;
  vy: number;
  hits: number;
  lives: number;
  /** Remaining time on the hit/miss display. */
  resultRemainingMs: number;
  /** Whether the last throw landed in the cup. */
  lastHit: boolean;
}

/** Longest simulated step, so a slow frame cannot skip the landing point. */
const MAX_STEP_SECONDS = 0.05;
/** Flight is integrated in slices this long, for accurate landing. */
const SLICE_SECONDS = 0.008;

export function createState(
  config: ChipConfig = CHIP_CONFIG,
  random: () => number = Math.random,
): ChipState {
  return {
    phase: "aim",
    power: 0,
    meterElapsed: 0,
    cupX: randomCupX(config, random),
    chipX: config.launchX,
    chipY: config.groundY - config.launchHeight,
    vx: 0,
    vy: 0,
    hits: 0,
    lives: config.lives,
    resultRemainingMs: 0,
    lastHit: false,
  };
}

/**
 * Stop the meter and throw.
 *
 * Ignored outside the aiming phase, so a stray tap mid-flight cannot double up.
 */
export function toss(state: ChipState, config: ChipConfig = CHIP_CONFIG): void {
  if (state.phase !== "aim") return;

  const speed =
    config.minSpeed + state.power * (config.maxSpeed - config.minSpeed);
  const angle = (config.angleDeg * Math.PI) / 180;

  state.vx = Math.cos(angle) * speed;
  state.vy = -Math.sin(angle) * speed;
  state.chipX = config.launchX;
  state.chipY = config.groundY - config.launchHeight;
  state.phase = "fly";
}

export interface ChipEvents {
  /** 1 when a throw landed in the cup. */
  scored: number;
  /** True on the frame the last life was lost. */
  died: boolean;
}

export function step(
  state: ChipState,
  dtMs: number,
  config: ChipConfig = CHIP_CONFIG,
  random: () => number = Math.random,
): ChipEvents {
  const events: ChipEvents = { scored: 0, died: false };
  const dt = Math.min(MAX_STEP_SECONDS, Math.max(0, dtMs / 1000));
  if (dt === 0) return events;

  if (state.phase === "aim") {
    state.meterElapsed += dt * 1000;
    // Ping-pong: 0 -> 1 -> 0 over one period, so the meter is never stuck at an
    // end and the player can always afford to wait for the right moment.
    const phase = (state.meterElapsed % config.meterMs) / config.meterMs;
    state.power = 0.5 - 0.5 * Math.cos(phase * Math.PI * 2);
    return events;
  }

  if (state.phase === "result") {
    state.resultRemainingMs -= dt * 1000;
    if (state.resultRemainingMs <= 0) {
      state.phase = "aim";
      state.meterElapsed = 0;
      state.power = 0;
      state.chipX = config.launchX;
      state.chipY = config.groundY - config.launchHeight;
      state.vx = 0;
      state.vy = 0;
    }
    return events;
  }

  if (state.phase === "dead") return events;

  // --- flight, in small slices so the landing point is accurate -----------
  let remaining = dt;
  while (remaining > 0 && state.phase === "fly") {
    const slice = Math.min(remaining, SLICE_SECONDS);
    remaining -= slice;

    state.vy += config.gravity * slice;
    state.chipX += state.vx * slice;
    state.chipY += state.vy * slice;

    if (state.chipY >= config.groundY) {
      state.chipY = config.groundY;
      land(state, config, random, events);
    }
  }

  return events;
}

/** Resolve the throw: score it, spend a life, and move the cup. */
function land(
  state: ChipState,
  config: ChipConfig,
  random: () => number,
  events: ChipEvents,
): void {
  const hit = Math.abs(state.chipX - state.cupX) <= config.cupWidth / 2;
  state.lastHit = hit;

  if (hit) {
    state.hits += 1;
    events.scored += 1;
    state.cupX = randomCupX(config, random);
  } else {
    state.lives -= 1;
  }

  if (state.lives <= 0) {
    state.phase = "dead";
    events.died = true;
    return;
  }

  state.phase = "result";
  state.resultRemainingMs = config.resultMs;
}

/** Absolute cup position for a roll, measured from the launch point. */
export function randomCupX(
  config: ChipConfig = CHIP_CONFIG,
  random: () => number = Math.random,
): number {
  const span = config.cupDistanceMax - config.cupDistanceMin;
  const roll = Math.min(1, Math.max(0, random()));
  return config.launchX + config.cupDistanceMin + span * roll;
}

/**
 * Horizontal distance travelled by a throw at `speed`.
 *
 * Launching from a height `h` above the ground, with the ground as zero:
 *
 *   y(t) = h + (v sin a)t - (g/2)t^2 ,  landing at y = 0
 *   t    = (v sin a + sqrt(v^2 sin^2 a + 2gh)) / g
 *   x    = (v cos a) * t
 *
 * The `2gh` term is why the ground-level formula `R = v^2 sin(2a)/g` is *not*
 * accurate here: it understates the range, so a throw aimed with it overshoots
 * every cup by about 20px.
 */
export function rangeForSpeed(
  speed: number,
  config: ChipConfig = CHIP_CONFIG,
): number {
  const angle = (config.angleDeg * Math.PI) / 180;
  const vy = speed * Math.sin(angle);
  const vx = speed * Math.cos(angle);
  const landmark = Math.sqrt(
    vy * vy + 2 * config.gravity * config.launchHeight,
  );
  const flight = (vy + landmark) / config.gravity;
  return vx * flight;
}

/**
 * Speed needed to reach `distance` — from the launch point — at the configured
 * angle.
 *
 * Solved by bisection on `rangeForSpeed`, which is monotonically increasing in
 * speed, so the answer is exact to within a fraction of a pixel. Exposed because
 * it is the relationship the player is learning, and pinning it in a test is how
 * we know every cup the game can place is actually reachable.
 */
export function speedForDistance(
  distance: number,
  config: ChipConfig = CHIP_CONFIG,
): number {
  let low = 0;
  let high = 4000;

  for (let i = 0; i < 48; i++) {
    const mid = (low + high) / 2;
    if (rangeForSpeed(mid, config) < distance) low = mid;
    else high = mid;
  }

  return (low + high) / 2;
}
