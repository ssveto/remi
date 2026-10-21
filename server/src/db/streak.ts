// server/src/db/streak.ts
//
// The daily-visit streak rule, kept pure so it can be tested without a database
// and without depending on the clock.
//
// Two decisions worth stating, because both are easy to get wrong:
//
//  1. A "day" is a calendar label (`YYYY-MM-DD`) in a fixed app timezone, not an
//     instant. Day arithmetic therefore goes through UTC on the *label*, never
//     through local `Date` maths — otherwise DST shifts would make a day 23 or
//     25 hours long and a consecutive visit could look like a gap.
//
//  2. Loading the page repeatedly must be idempotent. Same day is a no-op, the
//     day after is +1, and anything else (first visit, missed days, a day key in
//     the future after a config change) resets to 1.

export interface StreakState {
  /** Current consecutive days, 0 for a player who has never visited. */
  streak: number;
  /** Best run ever reached. */
  longestStreak: number;
  /** `YYYY-MM-DD` of the last counted visit, or null. */
  lastSeenDay: string | null;
}

export interface StreakResult extends StreakState {
  /** True when this visit actually advanced or started the streak. */
  isNewDay: boolean;
}

/** `YYYY-MM-DD` for `date` in `timeZone`. */
export function dayKey(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);

  const value = (type: string): string =>
    parts.find((part) => part.type === type)?.value ?? "";

  // Assembled by hand rather than trusting a locale pattern: `en-CA` happens to
  // produce ISO order, but that is not a guarantee worth depending on.
  return `${value("year")}-${value("month")}-${value("day")}`;
}

/** Whole days from `from` to `to`, computed on the calendar labels. */
export function daysBetween(from: string, to: string): number {
  const parse = (day: string): number => {
    const [year, month, date] = day.split("-").map(Number);
    // UTC so a DST transition cannot make the difference 0.958 or 1.042 days.
    return Date.UTC(year, month - 1, date);
  };
  return Math.round((parse(to) - parse(from)) / 86_400_000);
}

/**
 * Apply one visit on `today` to the stored state.
 *
 * Pure: the caller is responsible for passing the already-computed day key, so
 * the rule can be reasoned about without a clock or a timezone database.
 */
export function nextStreakState(
  state: StreakState,
  today: string,
): StreakResult {
  const { lastSeenDay } = state;
  const streak = Math.max(0, state.streak);
  const longestStreak = Math.max(0, state.longestStreak);

  // Already counted today (a refresh, a second tab, a second device).
  if (lastSeenDay === today) {
    return { streak, longestStreak, lastSeenDay, isNewDay: false };
  }

  // A stored day in the future means the timezone or the clock moved. Leave the
  // streak alone rather than resetting it on a configuration change.
  if (lastSeenDay !== null && daysBetween(lastSeenDay, today) < 0) {
    return { streak, longestStreak, lastSeenDay, isNewDay: false };
  }

  const resumed = lastSeenDay !== null && daysBetween(lastSeenDay, today) === 1;
  const nextStreak = resumed ? streak + 1 : 1;

  return {
    streak: nextStreak,
    longestStreak: Math.max(longestStreak, nextStreak),
    lastSeenDay: today,
    isNewDay: true,
  };
}
