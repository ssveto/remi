// server/src/db/streak.test.ts
//
// The daily-visit rule. Two properties matter most:
//
//  - Same day is idempotent. Loading the page repeatedly, from two tabs or two
//    devices, must not inflate the streak.
//  - Consecutive days are detected on the *calendar label*, so a DST transition
//    (a 23- or 25-hour day) cannot turn an unbroken run into a gap.
import { dayKey, daysBetween, nextStreakState } from "./streak";

const state = (lastSeenDay: string | null, streak = 0, longestStreak = 0) => ({
  lastSeenDay,
  streak,
  longestStreak,
});

describe("dayKey", () => {
  it("formats the local calendar day in the given timezone", () => {
    // 23:30 UTC on the 20th is already the 21st in Berlin (UTC+2 in summer).
    const at = new Date("2026-07-20T23:30:00.000Z");

    expect(dayKey(at, "Europe/Berlin")).toBe("2026-07-21");
    expect(dayKey(at, "UTC")).toBe("2026-07-20");
  });

  it("handles the winter offset too", () => {
    // 23:30 UTC on 20 January is 00:30 on the 21st in Berlin (UTC+1).
    const at = new Date("2026-01-20T23:30:00.000Z");

    expect(dayKey(at, "Europe/Berlin")).toBe("2026-01-21");
    expect(dayKey(at, "UTC")).toBe("2026-01-20");
  });

  it("puts the day boundary at local midnight, not UTC midnight", () => {
    // 22:00 UTC is midnight in Berlin in summer — the exact reset moment.
    const before = new Date("2026-07-20T21:59:00.000Z");
    const after = new Date("2026-07-20T22:00:00.000Z");

    expect(dayKey(before, "Europe/Berlin")).toBe("2026-07-20");
    expect(dayKey(after, "Europe/Berlin")).toBe("2026-07-21");
  });

  it("zero-pads month and day", () => {
    expect(dayKey(new Date("2026-01-05T12:00:00.000Z"), "UTC")).toBe(
      "2026-01-05",
    );
  });
});

describe("daysBetween", () => {
  it("counts calendar days", () => {
    expect(daysBetween("2026-10-20", "2026-10-21")).toBe(1);
    expect(daysBetween("2026-10-21", "2026-10-21")).toBe(0);
    expect(daysBetween("2026-10-21", "2026-10-20")).toBe(-1);
  });

  it("crosses month and year boundaries", () => {
    expect(daysBetween("2026-10-31", "2026-11-01")).toBe(1);
    expect(daysBetween("2026-12-31", "2027-01-01")).toBe(1);
  });

  it("is unaffected by a DST transition between the two days", () => {
    // EU clocks go back on 2026-10-25; that day is 25 hours long.
    expect(daysBetween("2026-10-24", "2026-10-25")).toBe(1);
    expect(daysBetween("2026-10-25", "2026-10-26")).toBe(1);
    // And forward in spring: 2026-03-29 is 23 hours long.
    expect(daysBetween("2026-03-28", "2026-03-29")).toBe(1);
    expect(daysBetween("2026-03-29", "2026-03-30")).toBe(1);
  });
});

describe("nextStreakState", () => {
  it("starts at 1 for a brand-new player", () => {
    expect(nextStreakState(state(null), "2026-10-21")).toEqual({
      streak: 1,
      longestStreak: 1,
      lastSeenDay: "2026-10-21",
      isNewDay: true,
    });
  });

  it("is idempotent on the same day", () => {
    const already = state("2026-10-21", 5, 9);

    expect(nextStreakState(already, "2026-10-21")).toEqual({
      streak: 5,
      longestStreak: 9,
      lastSeenDay: "2026-10-21",
      isNewDay: false,
    });
  });

  it("stays idempotent when called repeatedly", () => {
    // A refresh, a second tab, a second device — all the same day.
    let current = state(null);
    for (let i = 0; i < 5; i++) {
      const result = nextStreakState(current, "2026-10-21");
      current = {
        streak: result.streak,
        longestStreak: result.longestStreak,
        lastSeenDay: result.lastSeenDay,
      };
    }

    expect(current.streak).toBe(1);
  });

  it("adds one for the next day", () => {
    const result = nextStreakState(state("2026-10-20", 4, 7), "2026-10-21");

    expect(result.streak).toBe(5);
    expect(result.isNewDay).toBe(true);
    expect(result.lastSeenDay).toBe("2026-10-21");
  });

  it("keeps the best run when the current one is below it", () => {
    const result = nextStreakState(state("2026-10-20", 2, 11), "2026-10-21");

    expect(result.streak).toBe(3);
    expect(result.longestStreak).toBe(11);
  });

  it("raises the best run when the current one overtakes it", () => {
    const result = nextStreakState(state("2026-10-20", 11, 11), "2026-10-21");

    expect(result.streak).toBe(12);
    expect(result.longestStreak).toBe(12);
  });

  it("resets to 1 after a missed day, keeping the best run", () => {
    const result = nextStreakState(state("2026-10-19", 6, 6), "2026-10-21");

    expect(result.streak).toBe(1);
    expect(result.longestStreak).toBe(6);
    expect(result.isNewDay).toBe(true);
  });

  it("resets after a long gap", () => {
    const result = nextStreakState(state("2025-01-01", 40, 40), "2026-10-21");

    expect(result.streak).toBe(1);
    expect(result.longestStreak).toBe(40);
  });

  it("counts across a DST change without breaking the run", () => {
    // Clocks go back on 2026-10-25, making that day 25 hours long.
    const result = nextStreakState(state("2026-10-24", 3, 3), "2026-10-25");

    expect(result.streak).toBe(4);
  });

  it("counts across a month boundary", () => {
    expect(
      nextStreakState(state("2026-10-31", 2, 2), "2026-11-01").streak,
    ).toBe(3);
  });

  it("leaves the streak alone when the stored day is in the future", () => {
    // A timezone config change can move "today" backwards. Resetting on that
    // would punish players for an operator decision.
    const result = nextStreakState(state("2026-10-22", 6, 8), "2026-10-21");

    expect(result.streak).toBe(6);
    expect(result.isNewDay).toBe(false);
  });

  it("treats a corrupted negative streak as zero", () => {
    const result = nextStreakState(state("2026-10-20", -3, -3), "2026-10-21");

    expect(result.streak).toBe(1);
    expect(result.longestStreak).toBe(1);
  });
});
