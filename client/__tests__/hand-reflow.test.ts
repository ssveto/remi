// client/__tests__/hand-reflow.test.ts
//
// Guards the retargeting decision behind `HandManager.updateHandDisplay`.
//
// One user action produces several reflows (optimistic drop, drag end, server
// ack). Restarting a card's tween for a later reflow that wants the same spot
// resets its easing curve mid-flight, which reads as a stutter. These tests pin
// the rule that a card already heading for its destination is left alone.
import { describe, expect, it } from "@jest/globals";
import {
  REFLOW_TIMING,
  decideHandReflow,
  reflowDuration,
  tweenEndsAt,
  type TweenDataLike,
} from "../scenes/managers/hand-reflow";

const tweenXY = (x: number, y: number): TweenDataLike[] => [
  { key: "x", end: x },
  { key: "y", end: y },
];

describe("decideHandReflow", () => {
  it("leaves a card that is already in its slot completely alone", () => {
    expect(
      decideHandReflow({ x: 100, y: 500 }, { x: 100, y: 500 }, false),
    ).toBe("skip");
  });

  it("skips even when something claims the card is heading there", () => {
    // Position wins: there is nothing to animate.
    expect(decideHandReflow({ x: 100, y: 500 }, { x: 100, y: 500 }, true)).toBe(
      "skip",
    );
  });

  it("keeps an in-flight tween that already ends at the same spot", () => {
    // The regression: the server ack reflow used to kill and recreate this
    // tween, making the card decelerate and then lurch back into motion.
    expect(decideHandReflow({ x: 140, y: 500 }, { x: 300, y: 500 }, true)).toBe(
      "keep",
    );
  });

  it("retargets when the destination actually changed", () => {
    expect(
      decideHandReflow({ x: 140, y: 500 }, { x: 300, y: 500 }, false),
    ).toBe("retarget");
  });

  it("treats sub-pixel drift as settled", () => {
    expect(
      decideHandReflow({ x: 100.4, y: 499.7 }, { x: 100, y: 500 }, false),
    ).toBe("skip");
  });
});

describe("reflowDuration", () => {
  it("keeps a one-slot nudge short", () => {
    // ~110px is one card width at the measured hand spacing. 300ms on that
    // distance spent its last third creeping, which read as lag rather than
    // motion.
    expect(reflowDuration(110)).toBe(167);
    expect(reflowDuration(110)).toBeLessThan(REFLOW_TIMING.maxMs);
  });

  it("gives long slides the full duration", () => {
    expect(reflowDuration(REFLOW_TIMING.fullDistance)).toBe(
      REFLOW_TIMING.maxMs,
    );
    // Never longer, however far the card travels.
    expect(reflowDuration(2000)).toBe(REFLOW_TIMING.maxMs);
  });

  it("grows monotonically with distance", () => {
    const durations = [0, 50, 110, 220, 330, 420].map((d) => reflowDuration(d));
    for (let i = 1; i < durations.length; i++) {
      expect(durations[i]).toBeGreaterThanOrEqual(durations[i - 1]);
    }
  });

  it("falls back to the minimum for a zero or invalid distance", () => {
    expect(reflowDuration(0)).toBe(REFLOW_TIMING.minMs);
    expect(reflowDuration(-40)).toBe(REFLOW_TIMING.minMs);
    expect(reflowDuration(Number.NaN)).toBe(REFLOW_TIMING.minMs);
  });

  it("accepts custom timing", () => {
    expect(
      reflowDuration(100, { minMs: 50, maxMs: 100, fullDistance: 100 }),
    ).toBe(100);
  });
});

describe("tweenEndsAt", () => {
  it("matches a tween that ends on both axes", () => {
    expect(tweenEndsAt(tweenXY(300, 500), { x: 300, y: 500 })).toBe(true);
  });

  it("does not match when either axis ends elsewhere", () => {
    expect(tweenEndsAt(tweenXY(299, 500), { x: 300, y: 500 })).toBe(false);
    expect(tweenEndsAt(tweenXY(300, 460), { x: 300, y: 500 })).toBe(false);
  });

  it("does not match a single-axis tween (the selection lift)", () => {
    // `selectCard` tweens only `y`; that must not look like a full reflow.
    expect(tweenEndsAt([{ key: "y", end: 500 }], { x: 300, y: 500 })).toBe(
      false,
    );
  });

  it("rejects missing or non-numeric end values", () => {
    expect(tweenEndsAt(undefined, { x: 0, y: 0 })).toBe(false);
    expect(tweenEndsAt([], { x: 0, y: 0 })).toBe(false);
    expect(
      tweenEndsAt(
        [
          { key: "x", end: "300" as unknown as number },
          { key: "y", end: 500 },
        ],
        { x: 300, y: 500 },
      ),
    ).toBe(false);
  });
});
