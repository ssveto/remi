// client/__tests__/turn-countdown.test.ts
//
// The server enforces a turn deadline and force-discards when it passes. The
// client has to show the same clock — briefly, and correctly even on a device
// whose own clock is wrong, or a forced move looks like a bug.
import { describe, expect, it } from "@jest/globals";
import {
  URGENT_SECONDS,
  VISIBLE_SECONDS,
  clockOffset,
  describeTurnCountdown,
} from "../lib/turn-countdown";

describe("clockOffset", () => {
  it("is zero without a server time", () => {
    expect(clockOffset(undefined, 1000)).toBe(0);
    expect(clockOffset(Number.NaN, 1000)).toBe(0);
  });

  it("is the server clock minus the device clock", () => {
    // Device is a minute behind the server.
    expect(clockOffset(70_000, 10_000)).toBe(60_000);
  });
});

describe("describeTurnCountdown", () => {
  const now = 1_000_000;

  it("is hidden when there is no deadline", () => {
    expect(describeTurnCountdown(null, now, 0)).toEqual({
      visible: false,
      label: "",
      urgent: false,
    });
    expect(describeTurnCountdown(undefined, now, 0).visible).toBe(false);
  });

  it("is hidden once the game is over", () => {
    expect(
      describeTurnCountdown(now + 10_000, now, 0, { gameOver: true }).visible,
    ).toBe(false);
  });

  it("stays hidden for most of the turn", () => {
    // A fresh 60s turn should not show a clock at all.
    expect(describeTurnCountdown(now + 60_000, now, 0).visible).toBe(false);
    expect(
      describeTurnCountdown(now + (VISIBLE_SECONDS + 1) * 1000, now, 0).visible,
    ).toBe(false);
  });

  it("appears with 15 seconds left", () => {
    const view = describeTurnCountdown(now + VISIBLE_SECONDS * 1000, now, 0);
    expect(view).toEqual({ visible: true, label: "15s", urgent: false });
  });

  it("rounds up, so the last partial second still shows 1s", () => {
    expect(describeTurnCountdown(now + 200, now, 0).label).toBe("1s");
  });

  it("clamps at zero instead of going negative", () => {
    const view = describeTurnCountdown(now - 5_000, now, 0);
    expect(view.label).toBe("0s");
    // A passed deadline is still on screen until the forced move lands.
    expect(view.visible).toBe(true);
    expect(view.urgent).toBe(true);
  });

  it("applies the clock offset", () => {
    // Server is a minute ahead of this device.
    const offset = clockOffset(now + 60_000, now);
    expect(
      describeTurnCountdown(now + 60_000 + 10_000, now, offset).label,
    ).toBe("10s");
  });

  it("is urgent only in the last seconds", () => {
    expect(
      describeTurnCountdown(now + (URGENT_SECONDS + 1) * 1000, now, 0).urgent,
    ).toBe(false);
    expect(
      describeTurnCountdown(now + URGENT_SECONDS * 1000, now, 0).urgent,
    ).toBe(true);
  });

  it("accepts a custom visibility window", () => {
    const view = describeTurnCountdown(now + 30_000, now, 0, {
      visibleSeconds: 30,
    });
    expect(view.visible).toBe(true);
    expect(view.label).toBe("30s");
  });
});
