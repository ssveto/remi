/**
 * Pure value-mapping used by the UI slider. Guards the linear map, clamping,
 * and step quantisation independently of Phaser.
 */
import { describe, expect, it } from "@jest/globals";
import { sliderValueFromLocalX } from "../lib/slider-math";

describe("sliderValueFromLocalX", () => {
  it("maps the track ends and centre", () => {
    expect(sliderValueFromLocalX(-100, 200, 0, 1)).toBe(0);
    expect(sliderValueFromLocalX(100, 200, 0, 1)).toBe(1);
    expect(sliderValueFromLocalX(0, 200, 0, 1)).toBe(0.5);
  });

  it("maps intermediate positions linearly", () => {
    expect(sliderValueFromLocalX(50, 200, 0, 1)).toBe(0.75);
    expect(sliderValueFromLocalX(-50, 200, 0, 1)).toBe(0.25);
  });

  it("clamps positions beyond the track", () => {
    expect(sliderValueFromLocalX(-999, 200, 0, 1)).toBe(0);
    expect(sliderValueFromLocalX(999, 200, 0, 1)).toBe(1);
  });

  it("honours an arbitrary min/max range", () => {
    expect(sliderValueFromLocalX(0, 100, 10, 20)).toBe(15);
    expect(sliderValueFromLocalX(-50, 100, 10, 20)).toBe(10);
    expect(sliderValueFromLocalX(50, 100, 10, 20)).toBe(20);
  });

  it("quantises to the step", () => {
    // 40/100 → 0.9 → nearest 0.25 step is 1.0
    expect(sliderValueFromLocalX(40, 100, 0, 1, 0.25)).toBe(1);
    // 30/100 → 0.8 → 0.75
    expect(sliderValueFromLocalX(30, 100, 0, 1, 0.25)).toBe(0.75);
    // 10/100 → 0.6 → 0.5
    expect(sliderValueFromLocalX(10, 100, 0, 1, 0.25)).toBe(0.5);
  });

  it("falls back to min when the track has no width", () => {
    expect(sliderValueFromLocalX(0, 0, 7, 9)).toBe(7);
  });
});
