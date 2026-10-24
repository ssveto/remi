// client/__tests__/icon-layout.test.ts
//
// The player-icon column is anchored to the right edge and must stay clear of
// the hand, which is bottom-anchored. These pin that the scale is derived from
// the available room, so a crowded table keeps the old size instead of
// overlapping the hand, and desktop is untouched.
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { LayoutManager } from "../lib/layout-manager";
import {
  computeGameLayout,
  MAX_REACHABLE_MELDS,
  meldRowWidth,
} from "../scenes/managers/game-layout";
import {
  computeIconColumn,
  computeIconScale,
  iconRightEdge,
  ICON_GEOMETRY,
} from "../scenes/managers/icon-layout";

const g = globalThis as unknown as {
  window?: unknown;
  navigator?: unknown;
  CSS?: unknown;
};
const original = { window: g.window, navigator: g.navigator, CSS: g.CSS };

function installBrowserGlobals(userAgent: string, touchPoints = 0): void {
  g.window = touchPoints > 0 ? { ontouchstart: () => {} } : {};
  g.navigator = { userAgent, maxTouchPoints: touchPoints };
  g.CSS = { supports: () => false };
}

const DESKTOP = "Mozilla/5.0 (X11; Linux x86_64)";
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) " +
  "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

/** The scene always lays out in this fixed design space. */
function columnFor(userAgent: string, totalPlayers: number) {
  installBrowserGlobals(userAgent);
  const metrics = new LayoutManager(1920, 1080).getMetrics();
  const layout = computeGameLayout(metrics);
  return {
    metrics,
    layout,
    column: computeIconColumn(metrics, layout.hand.top, totalPlayers),
  };
}

describe("computeIconScale", () => {
  it("leaves desktop at the authored uiScale", () => {
    const scale = computeIconScale({
      uiScale: 0.9,
      isTouchLayout: false,
      count: 2,
      anchorY: 250,
      handTop: 780,
    });
    expect(scale).toBe(0.9);
  });

  it("grows toward the cap when there is room", () => {
    const scale = computeIconScale({
      uiScale: 1,
      isTouchLayout: true,
      count: 4,
      anchorY: 250,
      handTop: 780,
    });
    expect(scale).toBe(ICON_GEOMETRY.MAX_SCALE);
  });

  it("is limited by the space above the hand, not just the cap", () => {
    const scale = computeIconScale({
      uiScale: 1,
      isTouchLayout: true,
      count: 6,
      anchorY: 250,
      handTop: 780,
    });
    // 6 icons nearly fill the column, so the fit (not MAX_SCALE) wins.
    expect(scale).toBeLessThan(ICON_GEOMETRY.MAX_SCALE);
    expect(scale).toBeGreaterThan(1);
  });

  it("falls back to the authored scale when there is no room at all", () => {
    const scale = computeIconScale({
      uiScale: 1,
      isTouchLayout: true,
      count: 6,
      anchorY: 400,
      handTop: 300,
    });
    expect(scale).toBe(1);
  });
});

describe("computeIconColumn", () => {
  beforeEach(() => installBrowserGlobals(DESKTOP));

  afterEach(() => {
    g.window = original.window;
    g.navigator = original.navigator;
    g.CSS = original.CSS;
  });

  it("keeps the lowest icon clear of the hand for every table size", () => {
    for (const players of [2, 3, 4, 5, 6, 7, 8, 9, 10]) {
      const { layout, column } = columnFor(IPHONE, players);
      const perColumn = Math.min(players, ICON_GEOMETRY.ICONS_PER_COLUMN);
      const lowestBottom =
        column.anchorY +
        (perColumn - 1) * ICON_GEOMETRY.SPACING * column.scale +
        ICON_GEOMETRY.RADIUS * column.scale;

      expect(lowestBottom).toBeLessThanOrEqual(layout.hand.top);
    }
  });

  it("makes small tables noticeably larger than before", () => {
    const { column } = columnFor(IPHONE, 4);
    // Was 1.0 (uiScale) everywhere; a 4-seat table has room for the cap.
    expect(column.scale).toBe(ICON_GEOMETRY.MAX_SCALE);
    expect(column.scale).toBeGreaterThan(1);
  });

  it("starts a second column at the sixth seat", () => {
    // At most five per column; the sixth begins a new one.
    expect(columnFor(IPHONE, 5).column.twoColumn).toBe(false);
    expect(columnFor(IPHONE, 6).column.twoColumn).toBe(true);
    expect(columnFor(IPHONE, 6).column.iconsPerColumn).toBe(5);
    expect(columnFor(IPHONE, 10).column.iconsPerColumn).toBe(5);
  });

  it("gives every table size the full icon scale", () => {
    // Five per column is what makes this true: a six-icon column would no
    // longer fit at the cap, so crowded tables would shrink again.
    for (const players of [2, 4, 5, 6, 8, 10]) {
      const { column } = columnFor(IPHONE, players);
      expect(column.scale).toBe(ICON_GEOMETRY.MAX_SCALE);
    }
  });

  it("keeps the second column clear of the meld row", () => {
    const { layout, column } = columnFor(IPHONE, 10);
    const leftColumnLeft =
      column.anchorX - column.columnWidth - ICON_GEOMETRY.RADIUS * column.scale;

    // Even a worst-case row of the most melds a player can hold, at five cards
    // each, must stop before the icons begin.
    const meldRowRight =
      layout.myMelds.baseX -
      layout.card.width / 2 +
      meldRowWidth(layout.myMelds, MAX_REACHABLE_MELDS, 5, layout.card.width);

    expect(meldRowRight).toBeLessThan(leftColumnLeft);
  });

  it("uses one scale for both columns", () => {
    // A full right column decides the size, so the sparse left column is not
    // drawn larger than its neighbour.
    const { column } = columnFor(IPHONE, 10);
    expect(column.iconsPerColumn).toBe(ICON_GEOMETRY.ICONS_PER_COLUMN);
    expect(column.columnWidth).toBe(ICON_GEOMETRY.COLUMN_WIDTH * column.scale);
  });

  it("keeps the icons inside the canvas at every table size", () => {
    // They overhang `safeZone.right` by design (the column is centred on it),
    // so the canvas edge is the limit that must not be crossed.
    for (const players of [2, 4, 6, 7, 10]) {
      const { column } = columnFor(IPHONE, players);
      expect(iconRightEdge(column)).toBeLessThanOrEqual(1920);
    }
  });

  it("leaves desktop icons where they were", () => {
    const { metrics, column } = columnFor(DESKTOP, 4);
    expect(column.scale).toBe(metrics.uiScale);
    expect(column.scale).toBe(0.9);
  });
});
