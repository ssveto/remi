// server/src/db/streak.repository.ts
//
// Persists the daily-visit streak. The rule itself lives in `streak.ts`; this
// only has to apply it atomically.
//
// Atomicity matters more here than it looks. "Open the page" can fire several
// times at once — a refresh, a second tab, a phone and a laptop — and a
// read-modify-write would let two of them both see yesterday and both add one.
// A `SELECT … FOR UPDATE` inside a transaction serialises them, so the second
// caller finds `lastSeenDay === today` and changes nothing.
import { eq } from "drizzle-orm";
import { db } from "../db";
import { players } from "./schema";
import {
  dayKey,
  nextStreakState,
  type StreakResult,
  type StreakState,
} from "./streak";
import { ENV } from "../config/env";

/** Current day label in the configured app timezone. */
export function todayKey(now: Date = new Date()): string {
  return dayKey(now, ENV.DAILY_RESET_TIMEZONE);
}

/**
 * Count today's visit for `playerId`, if it has not been counted yet.
 *
 * Returns null when the player row is gone (deleted between auth and here).
 */
export async function recordVisit(
  playerId: string,
  today: string = todayKey(),
): Promise<StreakResult | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({
        streak: players.streak,
        longestStreak: players.longestStreak,
        lastSeenDay: players.lastSeenDay,
      })
      .from(players)
      .where(eq(players.id, playerId))
      .for("update");

    if (!row) return null;

    const current: StreakState = {
      streak: row.streak,
      longestStreak: row.longestStreak,
      lastSeenDay: row.lastSeenDay,
    };

    const next = nextStreakState(current, today);
    if (!next.isNewDay) return next;

    await tx
      .update(players)
      .set({
        streak: next.streak,
        longestStreak: next.longestStreak,
        lastSeenDay: next.lastSeenDay,
      })
      .where(eq(players.id, playerId));

    return next;
  });
}
