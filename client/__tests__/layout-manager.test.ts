// client/__tests__/layout-manager.test.ts
//
// Pure layout math (safe-zone/UI scaling). LayoutManager reads a few browser
// globals, so we install minimal stubs rather than pull in jsdom.
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { LayoutManager } from "../lib/layout-manager";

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
});
