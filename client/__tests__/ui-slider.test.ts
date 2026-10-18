/**
 * Integration test for `UIHelpers.createSlider`'s pointer handling.
 *
 * The regression this guards: the slider must resolve the pointer into its own
 * local track space, even when it lives inside a positioned AND scaled parent
 * (the theme popup). Reading raw `pointer.x` — or Phaser's `pointToContainer`,
 * which drops ancestor transforms for nested containers — silently jams the
 * value to one end.
 *
 * Phaser needs a browser at import time, so it's replaced with a minimal stub
 * that still implements the real world→local inverse (`TransformMatrix`
 * formula). The scene is a hand-rolled fake so we can drive pointer events.
 */
import { describe, expect, it, jest } from "@jest/globals";

jest.unstable_mockModule("phaser", () => {
  class Vector2 {
    x: number;
    y: number;
    constructor(x = 0, y = 0) {
      this.x = x;
      this.y = y;
    }
  }
  return {
    __esModule: true,
    Math: {
      Clamp: (v: number, min: number, max: number) =>
        Math.min(max, Math.max(min, v)),
      Vector2,
    },
    Input: { Events: { POINTER_MOVE: "pointermove", POINTER_UP: "pointerup" } },
    GameObjects: { Events: { DESTROY: "destroy" } },
  };
});

const { UIHelpers } = await import("../lib/ui-helpers");

/** A world transform matrix (a,b,c,d,tx,ty) with Phaser's `applyInverse`. */
function worldMatrix(
  a: number,
  b: number,
  c: number,
  d: number,
  tx: number,
  ty: number,
) {
  return {
    applyInverse(x: number, y: number, out: any = { x: 0, y: 0 }) {
      const id = 1 / (a * d + c * -b);
      out.x = d * id * x + -c * id * y + (ty * c - tx * d) * id;
      out.y = a * id * y + -b * id * x + (-ty * a + tx * b) * id;
      return out;
    },
  };
}

function makeScene() {
  const state: any = { zones: [], world: worldMatrix(1, 0, 0, 1, 0, 0) };
  const scene: any = {
    input: {
      on(ev: string, cb: any) {
        state[ev] = cb;
        return this;
      },
      off() {
        return this;
      },
    },
    add: {
      graphics() {
        const g: any = {};
        for (const m of [
          "clear",
          "fillStyle",
          "fillRoundedRect",
          "lineStyle",
          "strokeRoundedRect",
          "setPosition",
        ])
          g[m] = () => g;
        return g;
      },
      circle() {
        const c: any = {};
        for (const m of [
          "setStrokeStyle",
          "setPosition",
          "setFillStyle",
          "setAlpha",
        ])
          c[m] = () => c;
        return c;
      },
      zone(_x: number, _y: number, w: number, h: number) {
        const z: any = {
          w,
          h,
          handlers: {},
          setInteractive() {
            return z;
          },
          on(ev: string, cb: any) {
            z.handlers[ev] = cb;
            return z;
          },
        };
        state.zones.push(z);
        return z;
      },
      container(x: number, y: number) {
        const c: any = {
          x,
          y,
          add() {
            return c;
          },
          once() {
            return c;
          },
          getWorldTransformMatrix() {
            return state.world;
          },
        };
        return c;
      },
      image() {
        return {
          setDisplaySize() {
            return this;
          },
        };
      },
    },
  };
  return { scene, state };
}

function makeSlider(state: any, changes: number[]) {
  return UIHelpers.createSlider(state.scene, 0, 0, 200, {
    min: 0,
    max: 1,
    value: 0.5,
    trackColor: 0x000000,
    onChange: (v: number) => changes.push(v),
  });
}

describe("UIHelpers.createSlider", () => {
  it("maps a drag correctly inside a scaled + offset parent", () => {
    const { scene, state } = makeScene();
    // Slider sits in a parent scaled 2x, moved to (100, 90): its world matrix
    // is scale 2 → translate (100, 90).
    state.world = worldMatrix(2, 0, 0, 2, 100, 90);
    const changes: number[] = [];
    makeSlider({ scene, state }, changes);

    const worldX = (localX: number) => 100 + 2 * localX; // inverse of the matrix

    state.zones[0].handlers.pointerdown({ worldX: worldX(50), worldY: 90 });
    state.pointermove({ worldX: worldX(-50), worldY: 90 });
    state.pointermove({ worldX: worldX(500), worldY: 90 }); // off the end

    expect(changes).toEqual([0.75, 0.25, 1]);
  });

  it("still works with an identity transform (standalone slider)", () => {
    const { scene, state } = makeScene();
    state.world = worldMatrix(1, 0, 0, 1, 0, 0);
    const changes: number[] = [];
    makeSlider({ scene, state }, changes);

    state.zones[0].handlers.pointerdown({ worldX: 0, worldY: 0 }); // → 0.5 (no change)
    state.pointermove({ worldX: 100, worldY: 0 });
    state.pointermove({ worldX: -100, worldY: 0 });

    expect(changes).toEqual([1, 0]);
  });

  it("accounts for a pure translation (screen-space offset)", () => {
    const { scene, state } = makeScene();
    state.world = worldMatrix(1, 0, 0, 1, 1000, 500);
    const changes: number[] = [];
    makeSlider({ scene, state }, changes);

    // Local x = +50 → world x = 1050.
    state.zones[0].handlers.pointerdown({ worldX: 1050, worldY: 500 });

    expect(changes).toEqual([0.75]);
  });
});
