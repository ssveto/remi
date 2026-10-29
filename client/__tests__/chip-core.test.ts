// client/__tests__/chip-core.test.ts
//
// Chip Toss rules: the meter, the throw, scoring and lives.
//
// The important property is reachability — every cup the game can place must be
// hittable with some power. If a tuning change breaks that, the game silently
// becomes unwinnable, which is exactly the sort of thing that ships unnoticed.
import { describe, expect, it } from "@jest/globals";
import {
  CHIP_CONFIG,
  createState,
  randomCupX,
  speedForDistance,
  step,
  toss,
  type ChipConfig,
  type ChipState,
} from "../lib/minigame/chip-core";

const CFG: ChipConfig = CHIP_CONFIG;

/** A fixed roll, so cup placement is deterministic. */
const fixed = (value: number) => () => value;

/** Run frames until the state settles, without exceeding a generous budget. */
function advance(state: ChipState, ms: number, random = fixed(0.5)): void {
  const frames = Math.round(ms / 16);
  for (let i = 0; i < frames; i++) step(state, 16, CFG, random);
}

describe("createState", () => {
  it("starts aiming with a full set of lives", () => {
    const state = createState(CFG, fixed(0.5));
    expect(state.phase).toBe("aim");
    expect(state.lives).toBe(CFG.lives);
    expect(state.hits).toBe(0);
    expect(state.power).toBe(0);
  });

  it("places the cup within the configured band, measured from the launch point", () => {
    for (const roll of [0, 0.25, 0.5, 0.75, 1]) {
      const x = randomCupX(CFG, fixed(roll));
      expect(x).toBeGreaterThanOrEqual(CFG.launchX + CFG.cupDistanceMin);
      expect(x).toBeLessThanOrEqual(CFG.launchX + CFG.cupDistanceMax);
    }
  });

  it("keeps the far cup on screen", () => {
    const furthest = CFG.launchX + CFG.cupDistanceMax + CFG.cupWidth / 2;
    expect(furthest).toBeLessThanOrEqual(CFG.width);
  });
});

describe("the meter", () => {
  it("sweeps up from zero", () => {
    const state = createState(CFG, fixed(0.5));
    step(state, 16, CFG);
    expect(state.power).toBeGreaterThan(0);
  });

  it("reaches full power at the half period", () => {
    const state = createState(CFG, fixed(0.5));
    state.meterElapsed = CFG.meterMs / 2;
    step(state, 1, CFG);
    expect(state.power).toBeCloseTo(1, 1);
  });

  it("returns to zero at the full period and keeps sweeping", () => {
    const state = createState(CFG, fixed(0.5));
    state.meterElapsed = CFG.meterMs;
    step(state, 1, CFG);
    expect(state.power).toBeLessThan(0.05);

    // Still oscillating, not stuck at an end.
    state.meterElapsed = CFG.meterMs * 1.5;
    step(state, 1, CFG);
    expect(state.power).toBeGreaterThan(0.9);
  });

  it("stays within 0..1 over a full sweep", () => {
    const state = createState(CFG, fixed(0.5));
    for (let i = 0; i < 400; i++) {
      step(state, 16, CFG);
      expect(state.power).toBeGreaterThanOrEqual(0);
      expect(state.power).toBeLessThanOrEqual(1);
    }
  });
});

describe("tossing", () => {
  it("switches to flight and gives the chip velocity", () => {
    const state = createState(CFG, fixed(0.5));
    state.power = 0.5;
    toss(state, CFG);
    expect(state.phase).toBe("fly");
    expect(state.vx).toBeGreaterThan(0);
    expect(state.vy).toBeLessThan(0);
  });

  it("ignores a tap that is not during aiming", () => {
    const state = createState(CFG, fixed(0.5));
    state.power = 0.5;
    toss(state, CFG);
    const vx = state.vx;
    state.power = 1;
    toss(state, CFG);
    expect(state.vx).toBe(vx);
  });

  it("always lands back on the ground", () => {
    const state = createState(CFG, fixed(0.5));
    state.power = 0.6;
    toss(state, CFG);
    advance(state, 3000);
    expect(state.phase).not.toBe("fly");
    expect(state.chipY).toBeLessThanOrEqual(CFG.groundY + 0.001);
  });
});

describe("scoring and lives", () => {
  it("scores a throw that lands in the cup and moves the cup", () => {
    const state = createState(CFG, fixed(0.5));
    const cupBefore = state.cupX;

    // Aim at exactly the speed that reaches the current cup.
    state.power = powerForCup(state.cupX - CFG.launchX, CFG);
    toss(state, CFG);
    advance(state, 3000, fixed(0.9));

    expect(state.hits).toBe(1);
    expect(state.lives).toBe(CFG.lives);
    expect(state.cupX).not.toBe(cupBefore);
  });

  it("spends a life on a miss", () => {
    const state = createState(CFG, fixed(0.5));
    // The cup is at the far end; a minimum-power throw falls short.
    state.cupX = CFG.launchX + CFG.cupDistanceMax;
    state.power = 0;
    toss(state, CFG);
    advance(state, 3000);

    expect(state.hits).toBe(0);
    expect(state.lives).toBe(CFG.lives - 1);
    expect(state.lastHit).toBe(false);
  });

  it("ends the round after the last life", () => {
    const state = createState(CFG, fixed(0.5));
    for (let i = 0; i < CFG.lives; i++) {
      state.phase = "aim";
      state.cupX = CFG.launchX + CFG.cupDistanceMax;
      state.power = 0;
      toss(state, CFG);
      advance(state, 3000);
    }
    expect(state.phase).toBe("dead");
    expect(state.lives).toBe(0);
  });

  it("returns to aiming after a miss that still has lives", () => {
    const state = createState(CFG, fixed(0.5));
    state.cupX = CFG.launchX + CFG.cupDistanceMax;
    state.power = 0;
    toss(state, CFG);
    advance(state, 3000);
    expect(state.phase).toBe("aim");
    // The chip is back in hand, and the meter is sweeping again.
    expect(state.chipX).toBe(CFG.launchX);
  });
});

describe("reachability", () => {
  it("every cup in the band can be reached within the speed range", () => {
    for (const distance of [CFG.cupDistanceMin, 250, 350, CFG.cupDistanceMax]) {
      const needed = speedForDistance(distance, CFG);
      // The launch point is above the ground, which only adds reach, so this
      // bound is conservative: if it fits, a real throw fits too.
      expect(needed).toBeGreaterThanOrEqual(CFG.minSpeed);
      expect(needed).toBeLessThanOrEqual(CFG.maxSpeed);
    }
  });
});

/** The power value whose throw reaches `distance`. */
function powerForCup(distance: number, config: ChipConfig): number {
  const speed = speedForDistance(distance, config);
  const ratio = (speed - config.minSpeed) / (config.maxSpeed - config.minSpeed);
  return Math.min(1, Math.max(0, ratio));
}
