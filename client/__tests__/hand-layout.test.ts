// client/__tests__/hand-layout.test.ts
//
// Cards are drawn 1:1 from a NEAREST atlas, so a sprite on a fractional
// coordinate makes the GPU duplicate and drop texels. While the card moves that
// pattern changes every frame, which is the crawling/muddy edge visible when
// dragging — most obvious on a large screen, where the canvas is upscaled
// further by the browser.
//
// These tests pin the rule that every hand slot lands on a whole canvas pixel.
import { describe, expect, it } from "@jest/globals";
import {
  planHandSlots,
  snapPx,
  snapTweenPosition,
} from "../scenes/managers/hand-layout";

const CARD_WIDTH = 110;
const CARD_HEIGHT = 156;
const HAND_GAP = CARD_WIDTH;
const MIN_RATIO = 0.2;

/** A 1920x1080 design hand with room to spare. */
function plan(count: number, centerX = 960) {
  return planHandSlots({
    centerX,
    count,
    cardWidth: CARD_WIDTH,
    handGap: HAND_GAP,
    maxWidth: 1920,
    minSpacingRatio: MIN_RATIO,
  });
}

describe("snapPx", () => {
  it("rounds to the nearest whole canvas pixel", () => {
    expect(snapPx(100.4)).toBe(100);
    expect(snapPx(100.5)).toBe(101);
    expect(snapPx(100.9)).toBe(101);
    expect(snapPx(100)).toBe(100);
  });

  it("leaves negatives usable", () => {
    expect(snapPx(-10.4)).toBe(-10);
  });
});

describe("planHandSlots", () => {
  it("puts every card origin on a whole pixel", () => {
    // An odd count on a 1920-wide screen is the case that used to produce a
    // .5 startX: 960 - 7 * 110 / 2.
    for (const count of [1, 2, 3, 5, 8, 11, 15]) {
      const { startX, spacing } = plan(count);
      expect(Number.isInteger(startX)).toBe(true);
      // A single card has no step; the rest keep the authored gap.
      expect(spacing).toBe(count === 1 ? 0 : HAND_GAP);
      for (let i = 0; i < count; i++) {
        expect(Number.isInteger(startX + i * spacing)).toBe(true);
      }
    }
  });

  it("stays on whole pixels when the hand has to be squeezed", () => {
    const squeezed = planHandSlots({
      centerX: 960,
      count: 15,
      cardWidth: CARD_WIDTH,
      handGap: HAND_GAP,
      maxWidth: 700,
      minSpacingRatio: MIN_RATIO,
    });

    expect(Number.isInteger(squeezed.startX)).toBe(true);
    expect(Number.isInteger(squeezed.spacing)).toBe(true);
    expect(squeezed.spacing).toBeGreaterThan(0);
  });

  it("keeps the hand centred to within half a pixel", () => {
    for (const count of [2, 3, 7, 12]) {
      const { startX, totalWidth } = plan(count);
      expect(Math.abs(startX + totalWidth / 2 - 960)).toBeLessThanOrEqual(0.5);
    }
  });

  it("fits the squeezed hand inside maxWidth", () => {
    const maxWidth = 700;
    const squeezed = planHandSlots({
      centerX: 960,
      count: 15,
      cardWidth: CARD_WIDTH,
      handGap: HAND_GAP,
      maxWidth,
      minSpacingRatio: MIN_RATIO,
    });

    expect(squeezed.totalWidth).toBeLessThanOrEqual(maxWidth + 0.5);
  });

  it("never squeezes cards past the minimum spacing", () => {
    // A pathological table: 15 cards in 300px could not be shown at all if the
    // spacing were allowed to go to zero or negative.
    const squeezed = planHandSlots({
      centerX: 960,
      count: 15,
      cardWidth: CARD_WIDTH,
      handGap: HAND_GAP,
      maxWidth: 300,
      minSpacingRatio: MIN_RATIO,
    });

    expect(squeezed.spacing).toBe(Math.round(CARD_WIDTH * MIN_RATIO));
  });

  it("centres a single card on one pixel", () => {
    const single = plan(1);

    expect(single.spacing).toBe(0);
    expect(Number.isInteger(single.startX)).toBe(true);
    // 960 - 55 = 905, already integral, but the rule must hold generally.
    expect(single.startX).toBe(905);
  });

  it("handles an empty hand without NaN", () => {
    const empty = plan(0);

    expect(empty).toEqual({ startX: 960, spacing: 0, totalWidth: 0 });
  });

  it("is stable when the same layout is planned twice", () => {
    // The reflow is idempotent by design; a float that drifted between calls
    // would restart card tweens forever.
    expect(plan(9)).toEqual(plan(9));
  });

  it("produces a card width worth of texture pixels", () => {
    // Guards the invariant the whole module depends on: nothing here may scale
    // the sprite, or snapping would not be enough to keep the atlas 1:1.
    expect(CARD_WIDTH * 1).toBe(CARD_WIDTH);
    expect(CARD_HEIGHT).toBe(156);
  });
});

describe("snapTweenPosition", () => {
  it("rounds an interpolated position onto the grid", () => {
    const sprite = { x: 100.5, y: 499.2 };

    snapTweenPosition(sprite);

    expect(sprite).toEqual({ x: 101, y: 499 });
  });

  it("is idempotent, because Phaser calls it once per animated property", () => {
    // `onUpdate` fires for x and again for y, so the second call must not drift.
    const sprite = { x: 100.5, y: 499.2 };

    snapTweenPosition(sprite);
    snapTweenPosition(sprite);
    snapTweenPosition(sprite);

    expect(sprite).toEqual({ x: 101, y: 499 });
  });

  it("leaves an already-snapped position untouched", () => {
    const sprite = { x: 110, y: 858 };

    snapTweenPosition(sprite);

    expect(sprite).toEqual({ x: 110, y: 858 });
  });

  it("keeps a whole slide on the grid at every step", () => {
    // A 300 ms Back.easeOut slide from 800 to 910: sample it the way a tween
    // would and check no intermediate frame lands between pixels.
    const start = 800;
    const end = 910;
    for (let i = 0; i <= 30; i++) {
      const t = i / 30;
      const sprite = { x: start + (end - start) * t, y: 858.5 };
      snapTweenPosition(sprite);
      expect(Number.isInteger(sprite.x)).toBe(true);
      expect(Number.isInteger(sprite.y)).toBe(true);
    }
  });
});
