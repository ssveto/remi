// client/__tests__/menu-creatures-gaze.test.ts
//
// Regression: the face must look at the pointer while it is moving.
//
// `Backdrop2D` hands the overlay its *live* `pointerCss` object every frame.
// The menu creatures used to keep a reference to it, so the "did the pointer
// move?" comparison read the same object twice — always unchanged. The gaze
// therefore never left the drifting wisp, and the eyes ignored both the mouse
// and touch input.
import {
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import type { Pt } from "../lib/pen";

/** What `createEyes` was handed, so the test can evaluate its gaze target. */
let gazeTarget: (() => Pt) | undefined;

jest.unstable_mockModule("../lib/eye-2d", () => ({
  createEyes: (options: { target?: () => Pt }) => {
    gazeTarget = options.target;
    return [];
  },
  eyesHalfHeight: () => 43,
}));

let createMenuCreatures: typeof import("../lib/menu-creatures-2d").createMenuCreatures;

const g = globalThis as unknown as {
  window?: unknown;
  navigator?: unknown;
  CSS?: unknown;
  localStorage?: unknown;
};

beforeAll(async () => {
  ({ createMenuCreatures } = await import("../lib/menu-creatures-2d"));
});

beforeEach(() => {
  const store = new Map<string, string>();
  // Only the face: no companion or crest to build.
  store.set("remi.themeModules", "eyes");
  g.window = {
    innerWidth: 1280,
    innerHeight: 800,
    matchMedia: () => ({ matches: false }),
  };
  g.navigator = {
    userAgent: "Mozilla/5.0 (X11; Linux x86_64)",
    maxTouchPoints: 0,
  };
  // Report "no safe-area support" so LayoutManager skips its DOM probe.
  g.CSS = { supports: () => false };
  g.localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
  };
  gazeTarget = undefined;
  jest.useFakeTimers();
});

describe("menu face gaze", () => {
  it("looks at the pointer once it moves, instead of staying on the wisp", () => {
    const creatures = createMenuCreatures();
    expect(gazeTarget).toBeDefined();

    // The backdrop's pointer object, reused across frames.
    const pointer = { x: 100, y: 100 };
    creatures.update(0, 16, pointer);

    // Two seconds later the player moves the mouse; `pointerCss` is mutated in
    // place rather than replaced.
    jest.advanceTimersByTime(2000);
    pointer.x = 500;
    pointer.y = 300;
    creatures.update(2000, 16, pointer);

    // The eyes' target must be the pointer, not the idle wisp.
    expect(gazeTarget!()).toEqual({ x: 500, y: 300 });
  });

  it("falls back to the wisp after the pointer has been still", () => {
    const creatures = createMenuCreatures();
    const pointer = { x: 100, y: 100 };
    creatures.update(0, 16, pointer);

    jest.advanceTimersByTime(5000);
    creatures.update(5000, 16, pointer);

    // The wisp drifts near the face, not at the pointer's (100, 100).
    const target = gazeTarget!();
    expect(target).not.toEqual({ x: 100, y: 100 });
  });
});
