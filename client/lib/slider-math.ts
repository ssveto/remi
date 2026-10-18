// client/lib/slider-math.ts
//
// The value-mapping half of the UI slider, kept pure (no Phaser) so it can be
// unit-tested directly. `UIHelpers.createSlider` resolves the pointer into the
// track's local space (via the container's world transform) and then asks this
// helper what value that position represents.

/**
 * Map an x position within a slider track to its value.
 *
 * @param localX Pointer x in track-local space, `0` at the centre and spanning
 *               `[-width/2, width/2]` across the track.
 * @param width  Track width (px).
 * @param min    Value at the left end.
 * @param max    Value at the right end.
 * @param step   Quantisation step (`0` = continuous).
 */
export function sliderValueFromLocalX(
  localX: number,
  width: number,
  min: number,
  max: number,
  step = 0,
): number {
  if (width <= 0) return min;
  const clamped = Math.min(width / 2, Math.max(-width / 2, localX));
  let next = min + ((clamped + width / 2) / width) * (max - min);
  if (step > 0) next = Math.round(next / step) * step;
  return Math.min(max, Math.max(min, next));
}
