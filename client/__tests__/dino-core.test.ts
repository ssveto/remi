// client/__tests__/dino-core.test.ts
//
// Dino Run rules: jumping, scoring, collision and the difficulty ramp.
//
// The jump is the whole game, so the physics are pinned against the tallest
// obstacle rather than left to feel: a gravity tweak that made the tall stack
// unclearable would otherwise only show up as players mysteriously dying.
import { describe, expect, it } from "@jest/globals";
import {
  DINO_CONFIG,
  createState,
  currentSpeed,
  hitsAnything,
  jump,
  jumpHeight,
  restingY,
  step,
  type DinoConfig,
  type DinoState,
} from "../lib/minigame/dino-core";

const CFG: DinoConfig = DINO_CONFIG;
const fixed = (value: number) => () => value;

function playing(): DinoState {
  const state = createState(CFG);
  state.phase = "playing";
  return state;
}

function run(state: DinoState, ms: number, random = fixed(0.5)): void {
  const frames = Math.round(ms / 16);
  for (let i = 0; i < frames; i++) step(state, 16, CFG, random);
}

describe("createState", () => {
  it("starts on the ground, idle", () => {
    const state = createState(CFG);
    expect(state.phase).toBe("ready");
    expect(state.grounded).toBe(true);
    expect(state.playerY).toBe(restingY(CFG));
    expect(state.score).toBe(0);
  });
});

describe("jumping", () => {
  it("starts the round and leaves the ground", () => {
    const state = createState(CFG);
    jump(state, CFG);
    expect(state.phase).toBe("playing");
    expect(state.grounded).toBe(false);
    expect(state.vy).toBeLessThan(0);
  });

  it("refuses a second jump mid-air", () => {
    const state = playing();
    jump(state, CFG);
    const vy = state.vy;
    jump(state, CFG);
    expect(state.vy).toBe(vy);
  });

  it("cannot jump once dead", () => {
    const state = playing();
    state.phase = "dead";
    jump(state, CFG);
    expect(state.phase).toBe("dead");
  });

  it("comes back down and lands", () => {
    const state = playing();
    jump(state, CFG);
    run(state, 2000);
    expect(state.grounded).toBe(true);
    expect(state.playerY).toBe(restingY(CFG));
  });

  it("clears the tallest obstacle", () => {
    // The jump peak has to exceed the tallest stack, or the game is unwinnable
    // as the difficulty rises.
    expect(jumpHeight(CFG)).toBeGreaterThan(CFG.obstacleHeightMax);
  });
});

describe("scrolling and spawning", () => {
  it("spawns obstacles and scrolls them left", () => {
    const state = playing();
    run(state, 100);
    expect(state.obstacles.length).toBeGreaterThan(0);
    const first = state.obstacles[0].x;
    run(state, 200);
    expect(state.obstacles[0].x).toBeLessThan(first);
  });

  it("keeps obstacles within the height band", () => {
    for (const roll of [0, 0.5, 1]) {
      const state = playing();
      run(state, 300, fixed(roll));
      for (const obstacle of state.obstacles) {
        expect(obstacle.height).toBeGreaterThanOrEqual(CFG.obstacleHeightMin);
        expect(obstacle.height).toBeLessThanOrEqual(CFG.obstacleHeightMax);
      }
    }
  });

  it("retires obstacles that leave the screen", () => {
    const state = playing();
    state.obstacles = [{ x: -CFG.obstacleWidth - 1, height: 40, passed: true }];
    step(state, 16, CFG);
    for (const obstacle of state.obstacles) {
      expect(obstacle.x + CFG.obstacleWidth).toBeGreaterThan(0);
    }
  });
});

describe("scoring", () => {
  it("scores each obstacle once, after it passes", () => {
    const state = playing();
    state.obstacles = [
      {
        x: CFG.playerX - CFG.playerWidth / 2 - CFG.obstacleWidth - 1,
        height: 20, // low enough to run past, since the player is grounded
        passed: false,
      },
    ];
    const events = step(state, 16, CFG);
    expect(events.scored).toBe(1);
    expect(state.score).toBe(1);

    const again = step(state, 16, CFG);
    expect(again.scored).toBe(0);
  });
});

describe("collision", () => {
  it("hits a stack that overlaps the player", () => {
    const state = playing();
    state.obstacles = [{ x: CFG.playerX - 10, height: 50, passed: false }];
    expect(hitsAnything(state, CFG)).toBe(true);
  });

  it("collides with a short stack too, so every stack must be jumped", () => {
    // Stacks sit on the ground and so does the player: there is no such thing
    // as a stack low enough to run through.
    const state = playing();
    state.obstacles = [{ x: CFG.playerX - 10, height: 1, passed: false }];
    expect(hitsAnything(state, CFG)).toBe(true);
  });

  it("clears a stack while airborne above it", () => {
    const state = playing();
    state.obstacles = [{ x: CFG.playerX - 10, height: 40, passed: false }];
    // High enough that the card's bottom is above the stack's top.
    state.playerY = CFG.groundY - 40 - CFG.playerHeight / 2 - 4;
    expect(hitsAnything(state, CFG)).toBe(false);
  });

  it("ignores obstacles behind the player", () => {
    const state = playing();
    state.obstacles = [{ x: CFG.playerX - 200, height: 60, passed: true }];
    expect(hitsAnything(state, CFG)).toBe(false);
  });

  it("reports death exactly once", () => {
    const state = playing();
    state.obstacles = [{ x: CFG.playerX - 10, height: 60, passed: false }];
    const events = step(state, 16, CFG);
    expect(events.died).toBe(true);
    expect(state.phase).toBe("dead");

    expect(step(state, 16, CFG).died).toBe(false);
  });
});

describe("difficulty ramp", () => {
  it("speeds up with the score, up to a cap", () => {
    const state = playing();
    const base = currentSpeed(state, CFG);
    state.score = 10;
    const faster = currentSpeed(state, CFG);
    expect(faster).toBeGreaterThan(base);

    state.score = 10_000;
    expect(currentSpeed(state, CFG)).toBe(CFG.maxSpeed);
  });
});

describe("robustness", () => {
  it("clamps a huge delta instead of skipping obstacles", () => {
    const state = playing();
    run(state, 200);
    const before = state.obstacles[0]?.x ?? 0;
    step(state, 30_000, CFG);
    const after = state.obstacles[0]?.x ?? 0;
    // At most one clamped step of travel; no tunnelling through the stack.
    expect(Math.abs(after - before)).toBeLessThanOrEqual(
      CFG.maxSpeed * 0.05 + 2,
    );
  });

  it("does not simulate before the first tap", () => {
    const state = createState(CFG);
    run(state, 500);
    expect(state.obstacles).toEqual([]);
    expect(state.playerY).toBe(restingY(CFG));
  });
});
