// client/__tests__/flappy-core.test.ts
//
// The lounge mini-game's physics, scored at a fixed timestep.
//
// The rules worth pinning are the ones a player would call broken: an obstacle
// that cannot be passed, a death that does not register, a score that counts
// twice, and a huge frame delta (backgrounded tab) that teleports the card
// through a wall.
import { describe, expect, it } from "@jest/globals";
import {
  FLAPPY_CONFIG,
  createState,
  flap,
  hitsAnything,
  step,
  type FlappyConfig,
  type FlappyState,
} from "../lib/minigame/flappy-core";

const CFG: FlappyConfig = FLAPPY_CONFIG;

/** A state that is already playing, with the card centred and stationary. */
function playing(): FlappyState {
  const state = createState(CFG);
  state.phase = "playing";
  return state;
}

/** Advance in 16 ms steps, which is roughly a 60 Hz frame. */
function run(state: FlappyState, ms: number, random = () => 0.5): void {
  const frames = Math.round(ms / 16);
  for (let i = 0; i < frames; i++) step(state, 16, CFG, random);
}

describe("createState", () => {
  it("starts idle and centred", () => {
    const state = createState(CFG);
    expect(state.phase).toBe("ready");
    expect(state.score).toBe(0);
    expect(state.obstacles).toEqual([]);
    expect(state.birdY).toBe(CFG.height / 2);
  });
});

describe("flap", () => {
  it("starts the game from ready, so the first tap is not wasted", () => {
    const state = createState(CFG);
    flap(state, CFG);
    expect(state.phase).toBe("playing");
    expect(state.birdVy).toBe(CFG.flapVelocity);
  });

  it("sets upward velocity while playing", () => {
    const state = playing();
    state.birdVy = 200;
    flap(state, CFG);
    expect(state.birdVy).toBeLessThan(0);
  });

  it("does nothing once dead", () => {
    const state = playing();
    state.phase = "dead";
    const before = state.birdVy;
    flap(state, CFG);
    expect(state.phase).toBe("dead");
    expect(state.birdVy).toBe(before);
  });
});

describe("step", () => {
  it("does not simulate before the first flap", () => {
    const state = createState(CFG);
    run(state, 500);
    expect(state.birdY).toBe(CFG.height / 2);
    expect(state.obstacles).toEqual([]);
  });

  it("applies gravity while playing", () => {
    const state = playing();
    const start = state.birdY;
    run(state, 160);
    expect(state.birdY).toBeGreaterThan(start);
  });

  it("scrolls obstacles leftward", () => {
    const state = playing();
    run(state, 200);
    expect(state.obstacles.length).toBeGreaterThan(0);
    const firstX = state.obstacles[0].x;
    run(state, 200);
    expect(state.obstacles[0].x).toBeLessThan(firstX);
  });

  it("clamps a huge delta instead of tunnelling through obstacles", () => {
    // A backgrounded tab hands rAF a delta of seconds. Simulating all of it
    // would move the card far past an obstacle in one step.
    const state = playing();
    run(state, 300);
    state.obstacles = [{ x: 20, gapTop: 0, passed: false }];
    const before = state.obstacles[0].x;

    step(state, 30_000, CFG);

    const moved = before - state.obstacles[0].x;
    expect(moved).toBeLessThanOrEqual(CFG.speed * 0.05 + 0.001);
  });

  it("ignores a zero or negative delta", () => {
    const state = playing();
    const y = state.birdY;
    step(state, 0, CFG);
    step(state, -50, CFG);
    expect(state.birdY).toBe(y);
  });

  it("retires obstacles once they leave the play area", () => {
    const state = playing();
    state.obstacles = [{ x: -CFG.obstacleWidth - 1, gapTop: 20, passed: true }];
    step(state, 16, CFG);
    // A fresh obstacle may spawn in the same step; what matters is that the
    // off-screen one is gone and nothing off-screen survives.
    expect(state.obstacles.some((o) => o.gapTop === 20)).toBe(false);
    for (const obstacle of state.obstacles) {
      expect(obstacle.x + CFG.obstacleWidth).toBeGreaterThan(0);
    }
  });
});

describe("scoring", () => {
  it("counts an obstacle once, after it passes the card", () => {
    const state = playing();
    const birdLeft = CFG.width * 0.28 - CFG.birdWidth / 2;
    // Just past the card, still fully on screen.
    state.obstacles = [
      { x: birdLeft - CFG.obstacleWidth - 1, gapTop: 0, passed: false },
    ];
    state.birdY = CFG.gapHeight / 2; // inside the gap, so it survives

    const events = step(state, 16, CFG);
    expect(events.scored).toBe(1);
    expect(state.score).toBe(1);

    // Stepping again must not count it a second time.
    const again = step(state, 16, CFG);
    expect(again.scored).toBe(0);
    expect(state.score).toBe(1);
  });

  it("does not score an obstacle the card has not reached", () => {
    const state = playing();
    state.obstacles = [{ x: CFG.width - 10, gapTop: 0, passed: false }];
    const events = step(state, 16, CFG);
    expect(events.scored).toBe(0);
  });
});

describe("collision", () => {
  it("kills the card when it hits the ceiling", () => {
    const state = playing();
    state.birdY = CFG.birdHeight / 2 - 1;
    expect(hitsAnything(state, CFG)).toBe(true);
  });

  it("kills the card when it hits the floor", () => {
    const state = playing();
    state.birdY = CFG.height - CFG.birdHeight / 2 + 1;
    expect(hitsAnything(state, CFG)).toBe(true);
  });

  it("lets the card through a gap", () => {
    const state = playing();
    state.obstacles = [{ x: CFG.width * 0.28, gapTop: 100, passed: false }];
    state.birdY = 100 + CFG.gapHeight / 2;
    expect(hitsAnything(state, CFG)).toBe(false);
  });

  it("kills the card above the gap", () => {
    const state = playing();
    state.obstacles = [{ x: CFG.width * 0.28, gapTop: 100, passed: false }];
    state.birdY = 100 - CFG.birdHeight / 2 - 2;
    expect(hitsAnything(state, CFG)).toBe(true);
  });

  it("kills the card below the gap", () => {
    const state = playing();
    state.obstacles = [{ x: CFG.width * 0.28, gapTop: 100, passed: false }];
    state.birdY = 100 + CFG.gapHeight + CFG.birdHeight / 2 + 2;
    expect(hitsAnything(state, CFG)).toBe(true);
  });

  it("ignores an obstacle the card has not horizontally reached", () => {
    const state = playing();
    state.obstacles = [{ x: CFG.width - 5, gapTop: 0, passed: false }];
    state.birdY = CFG.height / 2;
    expect(hitsAnything(state, CFG)).toBe(false);
  });

  it("reports death exactly once", () => {
    const state = playing();
    state.birdY = 1;
    const events = step(state, 16, CFG);
    expect(events.died).toBe(true);
    expect(state.phase).toBe("dead");

    const after = step(state, 16, CFG);
    expect(after.died).toBe(false);
  });

  it("never spawns an unpassable gap", () => {
    // The gap is inset from both edges: with a zero roll it must still be
    // reachable, and with a roll of 1 it must not hang off the floor.
    for (const roll of [0, 0.5, 1]) {
      const state = playing();
      run(state, 300, () => roll);
      for (const obstacle of state.obstacles) {
        expect(obstacle.gapTop).toBeGreaterThanOrEqual(0);
        expect(obstacle.gapTop + CFG.gapHeight).toBeLessThanOrEqual(CFG.height);
      }
    }
  });
});
