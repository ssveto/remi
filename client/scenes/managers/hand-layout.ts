// client/scenes/managers/hand-layout.ts
//
// Pixel-grid placement for card sprites, split out so it can be tested without
// Phaser.
//
// Every card is drawn from the active deck's atlas frame at a whole-pixel
// origin, so each texel maps to exactly one canvas pixel (the shipped vector
// deck draws it 1:1 on desktop and enlarges it slightly on touch layouts; see
// `CardRenderProfile` in lib/card-decks.ts). At a fractional x the GPU has
// to choose between neighbouring texels for each screen pixel, so it duplicates
// some and drops others. While the sprite moves, that pattern changes every
// frame and reads as a crawling, muddy edge — much more obvious on a large
// screen, where the canvas is upscaled further by the browser.
//
// Every position that ends up on a card has to be snapped, and there are three
// kinds: resting slots (`planHandSlots`, the pile and meld positions), the
// pointer during a drag (`snapPx` in `DragDropManager`), and the positions a
// tween passes through on the way (`snapTweenPosition`). Snapping only the
// endpoints leaves the crawl for the duration of every animation.

/** Whole canvas pixels: a NEAREST-sampled sprite must sit on one. */
export function snapPx(value: number): number {
  return Math.round(value);
}

/**
 * Keep a tweened sprite on the pixel grid.
 *
 * Snapping the *target* is not enough: a tween interpolates between two integer
 * points, so every frame in between lands on a fraction, and the texel crawl
 * comes back for the duration of the animation. Phaser writes the interpolated
 * value and only then fires `onUpdate`, so writing the rounded value back here
 * quantises that frame without fighting the tween — the next frame is computed
 * from the tween's own start/end, not from the sprite's current position.
 *
 * The callback runs once per animated property, so this is applied twice per
 * frame; rounding an integer is a no-op, so that is harmless.
 */
export function snapTweenPosition(target: { x: number; y: number }): void {
  target.x = snapPx(target.x);
  target.y = snapPx(target.y);
}

export interface HandSlotPlan {
  /** Left edge of the first card, snapped to a whole pixel. */
  startX: number;
  /** Step between card origins, snapped to whole pixels. */
  spacing: number;
  /** Width the hand actually occupies after snapping. */
  totalWidth: number;
}

/**
 * Lay out `count` cards centred on `centerX`.
 *
 * Spacing is the authored `handGap` unless the hand would overflow `maxWidth`,
 * in which case it is squeezed — but never below `minSpacingRatio` of a card
 * width, so cards stay individually distinguishable.
 */
export function planHandSlots(input: {
  centerX: number;
  count: number;
  cardWidth: number;
  handGap: number;
  maxWidth: number;
  minSpacingRatio: number;
}): HandSlotPlan {
  const { centerX, count, cardWidth, handGap, maxWidth, minSpacingRatio } =
    input;

  if (count <= 0) {
    return { startX: snapPx(centerX), spacing: 0, totalWidth: 0 };
  }

  if (count === 1) {
    return {
      startX: snapPx(centerX - cardWidth / 2),
      spacing: 0,
      totalWidth: cardWidth,
    };
  }

  let spacing = handGap;
  if (cardWidth + (count - 1) * spacing > maxWidth) {
    spacing = (maxWidth - cardWidth) / (count - 1);
    spacing = Math.max(spacing, cardWidth * minSpacingRatio);
  }

  // Snap the step first, then centre with it: rounding both independently
  // would shift the hand off-centre by up to a pixel.
  const snappedSpacing = Math.max(1, snapPx(spacing));
  const totalWidth = cardWidth + (count - 1) * snappedSpacing;

  return {
    startX: snapPx(centerX - totalWidth / 2),
    spacing: snappedSpacing,
    totalWidth,
  };
}
