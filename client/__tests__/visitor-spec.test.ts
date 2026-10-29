// client/__tests__/visitor-spec.test.ts
//
// The table visitors are decoration, but their geometry still has to be right:
// a visitor that spawns on-screen pops into existence, one that crawls off the
// visible area is never seen, and one that can overlap a card competes with the
// game. These pin the rules, plus the spawn odds (the golden bug is the point).
import { describe, expect, it } from "@jest/globals";
import {
  CRAWL_MS,
  EDGE_MARGIN,
  INSECT_TYPES,
  PAUSE_AT,
  PAUSE_MS,
  SPAWN_DELAY_MS,
  buildCrawlPath,
  chooseSpawn,
  crawlDuration,
  nextSpawnDelay,
  pathLength,
  pauseDuration,
  pickInsectType,
  pointAtProgress,
  type Rect,
} from "../lib/visitor-spec";

/** The design-space visible area of a 1920x1080 scene. */
const AREA: Rect = {
  left: 0,
  top: 0,
  right: 1920,
  bottom: 1080,
  width: 1920,
  height: 1080,
};

describe("insect types", () => {
  it("ships the three specified varieties", () => {
    expect(INSECT_TYPES.map((t) => t.id)).toEqual([
      "ladybug",
      "leaf-beetle",
      "lucky-bug",
    ]);
  });

  it("makes the golden bug rare", () => {
    // The rarity is what makes it feel worth tapping, so it is asserted as a
    // share of spawns rather than as a magic weight.
    const samples = 10_000;
    let golden = 0;
    for (let i = 0; i < samples; i++) {
      if (pickInsectType(i / samples).id === "lucky-bug") golden++;
    }
    const share = golden / samples;
    expect(share).toBeGreaterThan(0.08);
    expect(share).toBeLessThan(0.12);
  });

  it("covers the whole 0..1 roll with no gaps", () => {
    for (const roll of [0, 0.25, 0.5, 0.75, 0.99, 1]) {
      expect(INSECT_TYPES).toContain(pickInsectType(roll));
    }
  });

  it("clamps rolls outside 0..1 instead of returning undefined", () => {
    expect(pickInsectType(-5)).toBe(INSECT_TYPES[0]);
    expect(pickInsectType(5)).toBe(INSECT_TYPES[INSECT_TYPES.length - 1]);
    expect(pickInsectType(Number.NaN)).toBe(INSECT_TYPES[0]);
  });

  it("gives the golden bug its own label", () => {
    const golden = INSECT_TYPES.find((t) => t.id === "lucky-bug")!;
    const plain = INSECT_TYPES.find((t) => t.id === "ladybug")!;
    expect(golden.tappedLabel).toContain("sreće");
    expect(plain.tappedLabel).not.toBe(golden.tappedLabel);
  });
});

describe("timing", () => {
  it("spawns every 40-90 seconds", () => {
    expect(nextSpawnDelay(0)).toBe(SPAWN_DELAY_MS.min);
    expect(nextSpawnDelay(1)).toBe(SPAWN_DELAY_MS.max);
    for (const roll of [0.1, 0.5, 0.9]) {
      const delay = nextSpawnDelay(roll);
      expect(delay).toBeGreaterThanOrEqual(SPAWN_DELAY_MS.min);
      expect(delay).toBeLessThanOrEqual(SPAWN_DELAY_MS.max);
    }
  });

  it("pauses 2-4 seconds mid-path", () => {
    expect(pauseDuration(0)).toBe(PAUSE_MS.min);
    expect(pauseDuration(1)).toBe(PAUSE_MS.max);
    expect(PAUSE_AT).toBeGreaterThan(0);
    expect(PAUSE_AT).toBeLessThan(1);
  });

  it("scales the crawl with the distance travelled", () => {
    // A short crossing must not take as long as a full-width one, or a visitor
    // entering near a corner would crawl absurdly slowly.
    const short = crawlDuration(200, 0.5);
    const long = crawlDuration(1900, 0.5);
    expect(short).toBeLessThan(long);
    expect(short).toBeGreaterThanOrEqual(Math.round(CRAWL_MS.min * 0.4));
  });
});

describe("chooseSpawn", () => {
  it("always starts off the visible area and ends off the far side", () => {
    for (let i = 0; i < 100; i++) {
      const { from, to } = chooseSpawn(AREA, i / 100);
      const outside = (p: { x: number; y: number }) =>
        p.x < AREA.left - 1 ||
        p.x > AREA.right + 1 ||
        p.y < AREA.top - 1 ||
        p.y > AREA.bottom + 1;

      // Neither endpoint is on screen: the visitor never pops into view.
      expect(outside(from)).toBe(true);
      expect(outside(to)).toBe(true);
    }
  });

  it("enters and leaves from opposite sides", () => {
    const { from, to } = chooseSpawn(AREA, 0.1);
    expect(from.x).toBeLessThan(AREA.left);
    expect(to.x).toBeGreaterThan(AREA.right);
  });

  it("keeps vertical entries inside the horizontal span", () => {
    // A bottom-to-top walk in the middle of the table crosses the hand, so it
    // is steered into the side thirds where the felt is empty.
    for (const roll of [0.85, 0.95]) {
      const { from } = chooseSpawn(AREA, roll);
      expect(from.x).toBeGreaterThan(AREA.left);
      expect(from.x).toBeLessThan(AREA.left + AREA.width * 0.5);
    }
  });

  it("respects a cropped visible area", () => {
    // Phone view under ENVELOP: the canvas is wider than what the player sees,
    // so spawning at design x=0 would be invisible.
    const visible: Rect = {
      left: 500,
      top: 100,
      right: 1420,
      bottom: 900,
      width: 920,
      height: 800,
    };
    const { from } = chooseSpawn(visible, 0.1);
    expect(from.x).toBeLessThan(visible.left);
    expect(from.x).toBeGreaterThan(visible.left - EDGE_MARGIN - 1);
  });
});

describe("buildCrawlPath", () => {
  const from = { x: 0, y: 500 };
  const to = { x: 1000, y: 500 };

  it("starts and ends exactly on the two points", () => {
    // sin() is zero at both ends, so the wobble never shifts the endpoints and
    // the visitor enters and leaves where chooseSpawn said it would.
    const path = buildCrawlPath(from, to, 20);
    expect(path[0]).toEqual(from);
    expect(path[path.length - 1]).toEqual(to);
  });

  it("wanders sideways in between", () => {
    const path = buildCrawlPath(from, to, 20);
    const maxDeviation = Math.max(...path.map((p) => Math.abs(p.y - 500)));
    expect(maxDeviation).toBeGreaterThan(1);
    expect(maxDeviation).toBeLessThanOrEqual(20.001);
  });

  it("collapses to a straight line when the wobble is zero", () => {
    // This is the `prefers-reduced-motion` path.
    const path = buildCrawlPath(from, to, 0);
    for (const p of path) expect(p.y).toBeCloseTo(500, 6);
  });

  it("handles a degenerate path without dividing by zero", () => {
    const path = buildCrawlPath({ x: 5, y: 5 }, { x: 5, y: 5 }, 10);
    expect(path).toHaveLength(24);
    for (const p of path) {
      expect(Number.isFinite(p.x)).toBe(true);
      expect(Number.isFinite(p.y)).toBe(true);
    }
  });
});

describe("pointAtProgress", () => {
  const path = buildCrawlPath({ x: 0, y: 0 }, { x: 100, y: 0 }, 0);

  it("interpolates along the path", () => {
    expect(pointAtProgress(path, 0).point).toEqual({ x: 0, y: 0 });
    const mid = pointAtProgress(path, 0.5).point;
    expect(mid.x).toBeCloseTo(50, 0);
    const end = pointAtProgress(path, 1).point;
    expect(end.x).toBeCloseTo(100, 0);
  });

  it("reports the heading, so the sprite faces where it walks", () => {
    // Walking left to right.
    expect(pointAtProgress(path, 0.5).angle).toBeCloseTo(0, 3);

    const backwards = buildCrawlPath({ x: 100, y: 0 }, { x: 0, y: 0 }, 0);
    const angle = pointAtProgress(backwards, 0.5).angle;
    expect(Math.abs(angle)).toBeCloseTo(Math.PI, 3);
  });

  it("clamps progress outside 0..1", () => {
    expect(pointAtProgress(path, -1).point).toEqual({ x: 0, y: 0 });
    expect(pointAtProgress(path, 2).point.x).toBeCloseTo(100, 0);
  });

  it("survives an empty path", () => {
    expect(pointAtProgress([], 0.5)).toEqual({
      point: { x: 0, y: 0 },
      angle: 0,
    });
  });

  it("survives a single-point path", () => {
    const one = [{ x: 7, y: 9 }];
    expect(pointAtProgress(one, 0.5)).toEqual({
      point: { x: 7, y: 9 },
      angle: 0,
    });
  });
});

describe("pathLength", () => {
  it("measures the polyline", () => {
    expect(
      pathLength([
        { x: 0, y: 0 },
        { x: 3, y: 4 },
      ]),
    ).toBeCloseTo(5, 6);
  });

  it("is zero for fewer than two points", () => {
    expect(pathLength([])).toBe(0);
    expect(pathLength([{ x: 1, y: 1 }])).toBe(0);
  });
});
