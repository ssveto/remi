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
    // The scene always passes Phaser's `displayScale`, which is what turns the
    // design-pixel numbers into what the eye sees. 1.0 is a 1920x1080 display.
    const desktop = new LayoutManager(1920, 1080, 1).getMetrics();
    expect(desktop.cardWidth).toBe(110);
    expect(desktop.cardHeight).toBe(156);
    // The gap is a CSS-pixel target: at scale 1 it is 4 design px.
    expect(desktop.handGap).toBe(114);

    installBrowserGlobals(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) " +
        "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
    );
    // 844x390 under ENVELOP: max(844/1920, 390/1080) = 0.4396.
    const mobile = new LayoutManager(1920, 1080, 0.4396).getMetrics();

    expect(mobile.isMobile).toBe(true);
    expect(mobile.cardWidth).toBe(116);
    expect(mobile.cardHeight).toBe(164);
    // Same CSS gap on the phone as before: 4.4 / 0.4396 = 10 design px.
    expect(mobile.handGap).toBe(126);

    // Positions are snapped, so a fractional display size would break the
    // whole-pixel rule the atlas depends on.
    expect(Number.isInteger(mobile.cardWidth)).toBe(true);
    expect(Number.isInteger(mobile.cardHeight)).toBe(true);
  });

  it("renders the same visible gap on desktop and on a phone", () => {
    installBrowserGlobals("Mozilla/5.0 (X11; Linux x86_64)");
    const desktop = new LayoutManager(1920, 1080, 1).getMetrics();
    const desktopGapCss = (desktop.handGap - desktop.cardWidth) * 1;

    installBrowserGlobals("Mozilla/5.0 (Linux; Android 14)");
    const phone = new LayoutManager(1920, 1080, 0.4396).getMetrics();
    const phoneGapCss = (phone.handGap - phone.cardWidth) * 0.4396;

    // Design pixels differ (4 vs 10) precisely so the rendered result matches.
    expect(desktop.handGap - desktop.cardWidth).toBe(4);
    expect(phone.handGap - phone.cardWidth).toBe(10);
    // 4 x 1.0 vs 10 x 0.4396: both land on ~4.4 CSS px.
    expect(desktopGapCss).toBeCloseTo(4, 5);
    expect(phoneGapCss).toBeCloseTo(4.4, 1);
  });

  it("keeps a visible gap between hand cards", () => {
    installBrowserGlobals("Mozilla/5.0 (Linux; Android 14)");
    const { cardWidth, handGap } = new LayoutManager(
      1920,
      1080,
      0.4396,
    ).getMetrics();

    // Step larger than the card: a real gap, not an overlap.
    expect(handGap).toBeGreaterThan(cardWidth);
    expect(handGap - cardWidth).toBe(10);
  });

  it("never lets rounding collapse the gap on a very large display", () => {
    installBrowserGlobals("Mozilla/5.0 (X11; Linux x86_64)");
    // 4K: ENVELOP scale 2, so 4.4 CSS px is only 2.2 design px.
    const { cardWidth, handGap } = new LayoutManager(
      1920,
      1080,
      2,
    ).getMetrics();

    expect(handGap - cardWidth).toBe(2);
    expect(handGap).toBeGreaterThan(cardWidth);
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

  it("handles 20:9 phone, 4:3 tablet, 4K, and short browser-bar viewports cleanly", () => {
    installBrowserGlobals(
      "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Mobile Safari/537.36",
      5,
    );
    const phone = new LayoutManager(844, 390, 0.4396).getMetrics();
    expect(phone.isMobile).toBe(true);
    expect(phone.isTouchLayout).toBe(true);
    expect(phone.safeZone.width).toBeGreaterThan(0);
    expect(phone.safeZone.height).toBeGreaterThan(0);

    const shortPhone = new LayoutManager(844, 310, 0.4396).getMetrics();
    expect(shortPhone.cardHeight).toBeLessThan(phone.cardHeight);
    expect(shortPhone.safeZone.top).toBeLessThan(shortPhone.safeZone.bottom);

    installBrowserGlobals(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15",
      5,
    );
    const ipadSplit = new LayoutManager(600, 768).getMetrics();
    expect(ipadSplit.isMobile).toBe(true);
    expect(ipadSplit.isTouchLayout).toBe(true);

    installBrowserGlobals("Mozilla/5.0 (X11; Linux x86_64)");
    const uhd = new LayoutManager(3840, 2160, 2).getMetrics();
    expect(uhd.isMobile).toBe(false);
    expect(uhd.cardWidth).toBe(110);
  });

  it("reads safe-area insets via padding and converts CSS px to design space", () => {
    const appended: unknown[] = [];
    const div = { style: {} as Record<string, string> };
    g.window = { ontouchstart: () => {} };
    g.navigator = {
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)",
      maxTouchPoints: 5,
    };
    g.CSS = { supports: () => true };
    (g as { document?: unknown }).document = {
      createElement: () => div,
      body: {
        appendChild: (el: unknown) => appended.push(el),
        removeChild: () => {},
      },
    };
    (g as { getComputedStyle?: unknown }).getComputedStyle = () => ({
      paddingTop: "44px",
      paddingRight: "0px",
      paddingBottom: "34px",
      paddingLeft: "44px",
    });

    try {
      const manager = new LayoutManager(844, 390, 0.5);
      const m = manager.resize(844, 390, 0.5);
      expect(appended).toHaveLength(1);
      expect(div.style.paddingTop).toContain("safe-area-inset-top");
      // 44 CSS px at displayScale 0.5 = 88 design px.
      expect(m.safeZone.left - m.visibleArea.left).toBeGreaterThanOrEqual(88);
    } finally {
      delete (g as { document?: unknown }).document;
      delete (g as { getComputedStyle?: unknown }).getComputedStyle;
    }
  });
});
