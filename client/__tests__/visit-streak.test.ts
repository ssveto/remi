// client/__tests__/visit-streak.test.ts
//
// The visit badge is decorative: every failure has to look exactly like the
// menu did before the feature existed. These tests pin that, plus the boundary
// cases the server can legitimately return (0 for a fresh row, a huge number,
// a fractional one).
import { describe, expect, it } from "@jest/globals";
import { streakBadge } from "../lib/visit-streak";

describe("streakBadge", () => {
  it("shows the count for a real streak", () => {
    expect(streakBadge(5)).toEqual({
      visible: true,
      text: "🔥5",
      title: "5 dana zaredom",
    });
  });

  it("treats the first day as a streak, not as nothing", () => {
    // 1 is meaningful: it is what tells a new player the feature exists.
    expect(streakBadge(1)).toEqual({
      visible: true,
      text: "🔥1",
      title: "Prvi dan zaredom",
    });
  });

  it("hides for 0, which means the row has never been counted", () => {
    expect(streakBadge(0).visible).toBe(false);
  });

  it("hides when the request failed or the player is a guest", () => {
    expect(streakBadge(null).visible).toBe(false);
    expect(streakBadge(undefined).visible).toBe(false);
  });

  it("hides for values that cannot be a day count", () => {
    expect(streakBadge(Number.NaN).visible).toBe(false);
    expect(streakBadge(Number.POSITIVE_INFINITY).visible).toBe(false);
  });

  it("hides for a negative value rather than rendering nonsense", () => {
    expect(streakBadge(-3).visible).toBe(false);
  });

  it("floors a fractional value instead of printing it", () => {
    // Guards against a future server change returning a float.
    expect(streakBadge(4.7).text).toBe("🔥4");
  });

  it("keeps a large streak readable", () => {
    expect(streakBadge(365).text).toBe("🔥365");
  });

  it("returns empty strings when hidden", () => {
    const hidden = streakBadge(null);

    expect(hidden.text).toBe("");
    expect(hidden.title).toBe("");
  });
});
