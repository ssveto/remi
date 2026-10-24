// client/__tests__/layout-manager.test.ts
//
// Pure layout math (safe-zone/UI scaling). LayoutManager reads a few browser
// globals, so we install minimal stubs rather than pull in jsdom.
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { LayoutManager } from "../lib/layout-manager";
import { planHandSlots } from "../scenes/managers/hand-layout";

/** Mirrors `HAND_LAYOUT.MIN_SPACING_RATIO` (importing it pulls in Phaser). */
const MIN_SPACING_RATIO = 0.2;

const g = globalThis as unknown as {
  window?: unknown;
  navigator?: unknown;
  CSS?: unknown;
};
const original = {
  window: g.window,
  navigator: g.navigator,
  CSS: g.CSS,
};

function installBrowserGlobals(userAgent: string, touchPoints = 0): void {
  // A real touch device has an `ontouchstart` property; desktops do not.
  g.window = touchPoints > 0 ? { ontouchstart: () => {} } : {};
  g.navigator = { userAgent, maxTouchPoints: touchPoints };
  // Report "no safe-area support" so no DOM reads are attempted.
  g.CSS = { supports: () => false };
}

describe("LayoutManager", () => {
  beforeEach(() => {
    installBrowserGlobals("Mozilla/5.0 (X11; Linux x86_64)");
  });

  afterEach(() => {
    g.window = original.window;
    g.navigator = original.navigator;
    g.CSS = original.CSS;
  });

  it("computes a desktop layout with the smaller UI scale", () => {
    const metrics = new LayoutManager(1920, 1080).getMetrics();

    expect(metrics.isMobile).toBe(false);
    expect(metrics.uiScale).toBe(0.9);
    expect(metrics.cardWidth).toBeGreaterThan(0);
    expect(metrics.safeZone.width).toBeLessThan(metrics.visibleArea.width);
    expect(metrics.safeZone.height).toBeLessThan(metrics.visibleArea.height);
  });

  it("treats narrow viewports as mobile", () => {
    const metrics = new LayoutManager(800, 600).getMetrics();

    expect(metrics.isMobile).toBe(true);
    expect(metrics.uiScale).toBe(1);
  });

  it("recomputes metrics on resize", () => {
    const manager = new LayoutManager(1920, 1080);
    expect(manager.getMetrics().isMobile).toBe(false);

    const resized = manager.resize(800, 600);

    expect(resized.isMobile).toBe(true);
    expect(manager.getMetrics()).toBe(resized);
  });

  it("honours the touch-point fallback for tablets", () => {
    installBrowserGlobals("Mozilla/5.0 (X11; Linux x86_64)", 5);
    const metrics = new LayoutManager(1200, 900).getMetrics();

    // Touch + width >= 1024 -> tablet -> scale 1 even though the width is not
    // narrow enough to be flagged as a phone.
    expect(metrics.uiScale).toBe(1);
  });

  it("draws every card larger on touch devices only", () => {
    const desktop = new LayoutManager(1920, 1080).getMetrics();
    expect(desktop.cardWidth).toBe(110);
    expect(desktop.cardHeight).toBe(156);
    // Cards never sit edge-to-edge: the step is the card width plus a gap.
    expect(desktop.handGap).toBe(120);

    installBrowserGlobals(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) " +
        "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
    );
    const mobile = new LayoutManager(1920, 1080).getMetrics();

    expect(mobile.isMobile).toBe(true);
    expect(mobile.cardWidth).toBe(116);
    expect(mobile.cardHeight).toBe(164);
    // The hand uses the same card size as the melds, piles and finishing card.
    expect(mobile.handGap).toBe(126);

    // Positions are snapped, so a fractional display size would break the
    // whole-pixel rule the atlas depends on.
    expect(Number.isInteger(mobile.cardWidth)).toBe(true);
    expect(Number.isInteger(mobile.cardHeight)).toBe(true);
  });

  it("keeps a visible gap between hand cards", () => {
    installBrowserGlobals("Mozilla/5.0 (Linux; Android 14)");
    const { cardWidth, handGap } = new LayoutManager(1920, 1080).getMetrics();

    // Step larger than the card: a real gap, not an overlap.
    expect(handGap).toBeGreaterThan(cardWidth);
    expect(handGap - cardWidth).toBe(10);
  });

  it("keeps the enlarged hand inside the safe zone", () => {
    installBrowserGlobals("Mozilla/5.0 (Linux; Android 14)");
    const { safeZone, cardHeight } = new LayoutManager(1920, 1080).getMetrics();

    // `getHandY` bottom-anchors the hand, so it grows upward and never leaves
    // the safe zone, however large the card gets.
    const handTop = Math.round(safeZone.bottom - cardHeight);
    expect(handTop).toBeGreaterThan(safeZone.top);
    expect(handTop + cardHeight).toBeLessThanOrEqual(safeZone.bottom);
  });

  it("keeps the hand clear of the meld button", () => {
    installBrowserGlobals("Mozilla/5.0 (Linux; Android 14)");
    const { safeZone, cardHeight, button } = new LayoutManager(
      1920,
      1080,
    ).getMetrics();

    const handTop = Math.round(safeZone.bottom - cardHeight);
    // Mirrors `game-scene.ts`: the button is centred at 0.27 of the safe height
    // above the safe-zone bottom.
    const buttonBottom =
      safeZone.bottom - safeZone.height * 0.27 + button.height / 2;

    expect(handTop).toBeGreaterThan(buttonBottom);
    // A selected card lifts 10px (`HandManager.updateHandDisplay`).
    expect(handTop - 10).toBeGreaterThan(buttonBottom);
  });

  it("keeps a full 15-card hand on screen at 15 cards", () => {
    installBrowserGlobals("Mozilla/5.0 (Linux; Android 14)");
    const { safeZone, cardWidth, handGap } = new LayoutManager(
      1920,
      1080,
    ).getMetrics();

    const slots = planHandSlots({
      centerX: safeZone.centerX,
      count: 15,
      cardWidth,
      handGap,
      maxWidth: safeZone.width,
      minSpacingRatio: MIN_SPACING_RATIO,
    });

    // 15 cards no longer fit at the full step, so the planner squeezes it — but
    // never below the card width, so the gap survives the squeeze.
    expect(slots.totalWidth).toBeLessThanOrEqual(safeZone.width + 6);
    expect(slots.spacing).toBeGreaterThanOrEqual(cardWidth);
  });

  it("fits a 14-card hand at the full step without squeezing", () => {
    installBrowserGlobals("Mozilla/5.0 (Linux; Android 14)");
    const { safeZone, cardWidth, handGap } = new LayoutManager(
      1920,
      1080,
    ).getMetrics();

    const slots = planHandSlots({
      centerX: safeZone.centerX,
      count: 14,
      cardWidth,
      handGap,
      maxWidth: safeZone.width,
      minSpacingRatio: MIN_SPACING_RATIO,
    });

    expect(slots.spacing).toBe(handGap);
    expect(slots.totalWidth).toBe(cardWidth + 13 * handGap);
    expect(slots.totalWidth).toBeLessThanOrEqual(safeZone.width);
  });
});
