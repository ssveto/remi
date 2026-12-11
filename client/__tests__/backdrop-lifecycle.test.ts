// client/__tests__/backdrop-lifecycle.test.ts
//
// Regression: the menu's Canvas 2D backdrop must stop while a match is on.
//
// The match paints its own opaque Phaser backdrop, so the menu layer is
// invisible underneath it. Leaving its rAF loop running meant a full-viewport
// gradient + glow + ~54 star arcs + particles repainted every frame, composited
// beneath a *transparent* WebGL canvas — invisible work competing with the game
// loop on the main thread. That made gameplay feel less smooth than the pre-DOM
// build, which had no second canvas at all.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const g = globalThis as unknown as Record<string, unknown>;

/** Minimal 2D context: every method is a no-op, gradients take colour stops. */
function createContextStub(): CanvasRenderingContext2D {
  const gradient = { addColorStop: () => {} };
  const target: Record<string, unknown> = {
    createLinearGradient: () => gradient,
    createRadialGradient: () => gradient,
  };
  return new Proxy(target, {
    get(obj, prop: string) {
      if (prop in obj) return obj[prop];
      return () => {};
    },
    set(obj, prop: string, value) {
      obj[prop] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

let frames: Array<{ id: number; cb: FrameRequestCallback }>;
let nextId: number;
let cancelled: number[];
let fillCalls: number;

let visibilityHandlers: Array<() => void>;

beforeEach(() => {
  frames = [];
  cancelled = [];
  nextId = 0;
  fillCalls = 0;
  visibilityHandlers = [];

  const ctx = createContextStub();
  const canvas = {
    style: {} as Record<string, string>,
    dataset: {} as Record<string, string>,
    width: 0,
    height: 0,
    setAttribute: () => {},
    getContext: () => ctx,
    remove: () => {},
  };
  // Count the full-viewport base fill: one per painted frame.
  (ctx as unknown as Record<string, unknown>).fillRect = () => {
    fillCalls++;
  };

  g.window = {
    innerWidth: 1280,
    innerHeight: 800,
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: false }),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  g.navigator = {
    userAgent: "Mozilla/5.0 (X11; Linux x86_64)",
    maxTouchPoints: 0,
  };
  g.localStorage = {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
    clear: () => {},
  };
  g.document = {
    createElement: () => canvas,
    addEventListener: (type: string, cb: () => void) => {
      if (type === "visibilitychange") visibilityHandlers.push(cb);
    },
    removeEventListener: () => {},
    hidden: false,
  };
  g.requestAnimationFrame = (cb: FrameRequestCallback) => {
    const id = ++nextId;
    frames.push({ id, cb });
    return id;
  };
  g.cancelAnimationFrame = (id: number) => {
    cancelled.push(id);
  };
});

async function loadBackdrop(): Promise<typeof import("../lib/backdrop-2d")> {
  jest.resetModules();
  return import("../lib/backdrop-2d");
}

describe("Backdrop2D lifecycle", () => {
  it("stops scheduling frames once hidden, and resumes when shown", async () => {
    const { createBackdrop2D } = await loadBackdrop();
    const host = { prepend: () => {} } as unknown as HTMLElement;

    const backdrop = createBackdrop2D(host);
    backdrop.setRunning(true);
    expect(frames.length).toBe(1);

    frames.shift()!.cb(16);
    expect(frames.length).toBe(1);

    // Hiding it must cancel the pending frame and stop the chain.
    backdrop.setVisible(false);
    expect(cancelled.length).toBeGreaterThan(0);
    frames.length = 0;
    // Any queued callback that still fires must not schedule another frame.
    backdrop.setVisible(false);
    expect(frames.length).toBe(0);

    // Showing it again restarts the loop.
    backdrop.setVisible(true);
    expect(frames.length).toBeGreaterThan(0);
  });

  it("paints the first frame immediately when shown again", async () => {
    const { createBackdrop2D } = await loadBackdrop();
    const host = { prepend: () => {} } as unknown as HTMLElement;

    const backdrop = createBackdrop2D(host);
    backdrop.setVisible(false);
    fillCalls = 0;

    // The menu fades back in right after a match; waiting for the next rAF
    // would show one blank frame of the CSS page background.
    backdrop.setVisible(true);
    expect(fillCalls).toBeGreaterThan(0);
  });

  it("does not paint the detached overlay while hidden", async () => {
    const { createBackdrop2D } = await loadBackdrop();
    const host = { prepend: () => {} } as unknown as HTMLElement;

    const paint = jest.fn();
    const backdrop = createBackdrop2D(host, { overlay: { paint } });
    backdrop.setRunning(true);
    frames.shift()!.cb(16);
    expect(paint).toHaveBeenCalled();

    backdrop.setOverlay(null);
    backdrop.setVisible(false);
    paint.mockClear();
    backdrop.setVisible(false);
    frames.shift()?.cb(32);
    expect(paint).not.toHaveBeenCalled();
  });

  it("does not resume the loop on visibilitychange while hidden during a match", async () => {
    const { createBackdrop2D } = await loadBackdrop();
    const host = { prepend: () => {} } as unknown as HTMLElement;

    const backdrop = createBackdrop2D(host);
    backdrop.setRunning(true);
    frames.length = 0;

    backdrop.setVisible(false);
    (g.document as { hidden: boolean }).hidden = true;
    for (const cb of visibilityHandlers) cb();
    (g.document as { hidden: boolean }).hidden = false;
    for (const cb of visibilityHandlers) cb();

    expect(frames).toHaveLength(0);
  });
});

describe("match lifecycle wiring", () => {
  // `main.ts` owns the actual regression: the backdrop module could always stop
  // itself, but nothing told it to. Assert the two call sites that matter.
  const MAIN = readFileSync(
    fileURLToPath(new URL("../main.ts", import.meta.url)),
    "utf8",
  );

  const launchGame = /async function launchGame[\s\S]*?\n\}/.exec(MAIN)?.[0];
  // The DOM work lives in `showMenuScreen`; `showMenu` now only wraps it to pop
  // the match's history entry.
  const showMenu = /function showMenuScreen\(\)[\s\S]*?\n\}/.exec(MAIN)?.[0];

  it("hides the menu backdrop and detaches its overlay when a match starts", () => {
    expect(launchGame).toBeDefined();
    expect(launchGame).toMatch(/setBackdropVisible\(false\)/);
    expect(launchGame).toMatch(/backdrop\?\.setOverlay\(null\)/);
  });

  it("brings the backdrop and creatures back on the menu", () => {
    expect(showMenu).toBeDefined();
    expect(showMenu).toMatch(/setBackdropVisible\(true\)/);
    expect(showMenu).toMatch(/backdrop\?\.setOverlay\(creatures\)/);
  });
});
