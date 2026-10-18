/**
 * Guards the adaptive background brightness. Dragging the theme slider from
 * warm-dark toward light must keep the foreground readable by flipping it to
 * dark ink, instead of leaving white text on a washing-out backdrop.
 *
 * `palette.ts` is Phaser-free on purpose, so it imports cleanly under the plain
 * node test environment.
 */
import { beforeEach, describe, expect, it } from "@jest/globals";
import {
  BACKGROUND_LIGHTEN_DEFAULT,
  PALETTES,
  getActivePalette,
  setActivePalette,
  setBackgroundLighten,
} from "../lib/palette";

/** Perceptual luminance (0..255) of a 0xRRGGBB colour. */
const lum = (c: number): number =>
  ((c >> 16) & 255) * 0.299 + ((c >> 8) & 255) * 0.587 + (c & 255) * 0.114;

describe("adaptive background brightness", () => {
  beforeEach(() => {
    setBackgroundLighten(BACKGROUND_LIGHTEN_DEFAULT);
  });

  it("keeps light text on a dark base at the default brightness", () => {
    for (const palette of PALETTES) {
      setActivePalette(palette.id);
      const p = getActivePalette();
      expect(lum(p.text)).toBeGreaterThan(lum(p.base));
      expect(lum(p.base)).toBeLessThan(90);
    }
  });

  it("flips the foreground to dark ink at full brightness", () => {
    setActivePalette("sunny");
    setBackgroundLighten(1);
    const p = getActivePalette();
    expect(lum(p.base)).toBeGreaterThan(200);
    expect(lum(p.text)).toBeLessThan(lum(p.base));
    expect(lum(p.text)).toBeLessThan(80);
  });

  it("darkens the text monotonically as the background lifts", () => {
    setActivePalette("meadow");
    let prev = Infinity;
    for (const t of [0, 0.3, 0.6, 0.85, 1]) {
      setBackgroundLighten(t);
      const l = lum(getActivePalette().text);
      expect(l).toBeLessThanOrEqual(prev);
      prev = l;
    }
  });
});
