// client/__tests__/panel-size.test.ts
//
// Settings panels (match history, rankings) used to be 70% x 60% of the viewport
// at every size. On a phone held sideways that is a short box floating in a wide
// screen, with desktop type sizes making two rows fill it.
import { describe, expect, it } from "@jest/globals";
import {
  MIN_USEFUL_HEIGHT,
  SHORT_LANDSCAPE_MAX_HEIGHT,
  computePanelSize,
  isShortLandscape,
} from "../lib/panel-size";

describe("isShortLandscape", () => {
  it("recognises a phone on its side", () => {
    expect(isShortLandscape(844, 390)).toBe(true);
    expect(isShortLandscape(667, 375)).toBe(true);
  });

  it("does not treat portrait or desktop as short landscape", () => {
    expect(isShortLandscape(390, 844)).toBe(false);
    expect(isShortLandscape(1440, 900)).toBe(false);
    // Square-ish is not "landscape".
    expect(isShortLandscape(400, 400)).toBe(false);
  });

  it("uses the same height bound as the CSS media query", () => {
    expect(SHORT_LANDSCAPE_MAX_HEIGHT).toBe(480);
  });
});

describe("computePanelSize", () => {
  it("keeps the desktop proportions on a large screen", () => {
    const size = computePanelSize({ viewportWidth: 1440, viewportHeight: 900 });

    expect(size.width).toBe(Math.round(1440 * 0.7));
    expect(size.height).toBe(Math.round(900 * 0.6));
  });

  it("uses nearly the full width in landscape, where width is plentiful", () => {
    const size = computePanelSize({
      viewportWidth: 844,
      viewportHeight: 390,
      headerBottom: 60,
    });

    // 70% of 844 would be 590; the landscape layout should use far more.
    expect(size.width).toBe(Math.round(844 * 0.94));
    expect(size.width).toBeGreaterThan(Math.round(844 * 0.7));
  });

  it("takes the height the header leaves, not a fixed percentage", () => {
    const size = computePanelSize({
      viewportWidth: 844,
      viewportHeight: 390,
      headerBottom: 60,
      reserve: 20,
      gutter: 16,
    });

    // 390 - 60 - 20 - 16 = 294, which is more than the 82% default of 320.
    expect(size.height).toBeLessThanOrEqual(294);
    expect(size.height).toBeGreaterThan(MIN_USEFUL_HEIGHT);
  });

  it("reserves room for the rankings tabs", () => {
    const withoutReserve = computePanelSize({
      viewportWidth: 844,
      viewportHeight: 390,
      headerBottom: 60,
    });
    const withReserve = computePanelSize({
      viewportWidth: 844,
      viewportHeight: 390,
      headerBottom: 60,
      reserve: 120,
    });

    expect(withReserve.height).toBeLessThan(withoutReserve.height);
  });

  it("never returns a height too small to show a row", () => {
    // A very short viewport would otherwise produce a fractional panel.
    const size = computePanelSize({
      viewportWidth: 700,
      viewportHeight: 260,
      headerBottom: 240,
    });

    expect(size.height).toBe(MIN_USEFUL_HEIGHT);
  });

  it("ignores an unmeasurable header", () => {
    const size = computePanelSize({ viewportWidth: 844, viewportHeight: 390 });

    expect(size.height).toBe(Math.round(390 * 0.82));
  });

  it("does not shrink a tall screen below its percentage", () => {
    // On a desktop the old behaviour must hold: the header cap only applies
    // when there is still plenty of room, so a generous measurement does not
    // make the panel small.
    const size = computePanelSize({
      viewportWidth: 1440,
      viewportHeight: 900,
      headerBottom: 120,
    });

    expect(size.height).toBe(Math.round(900 * 0.6));
  });
});
