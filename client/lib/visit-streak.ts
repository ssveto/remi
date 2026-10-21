// client/lib/visit-streak.ts
//
// The daily-visit badge, split out so the decision can be tested without a DOM
// (the repo has no jsdom; see `lobby-roster.ts` and `turn-countdown.ts` for the
// same approach).
//
// The badge is decorative, so every unknown is treated as "show nothing": a
// failed request, a guest, a signed-out player and a corrupted number must all
// render the menu exactly as it looked before the feature existed.

export interface StreakBadgeView {
  /** Whether the badge should be rendered at all. */
  visible: boolean;
  /** Text inside the badge. Empty when hidden. */
  text: string;
  /** Tooltip/aria label. Empty when hidden. */
  title: string;
}

const HIDDEN: StreakBadgeView = { visible: false, text: "", title: "" };

/**
 * Badge contents for a streak length.
 *
 * 0 and `null` both mean "nothing to show": 0 is a player row that has never
 * been counted, `null` is a failed request or a guest.
 */
export function streakBadge(
  streak: number | null | undefined,
): StreakBadgeView {
  if (typeof streak !== "number" || !Number.isFinite(streak)) return HIDDEN;
  if (streak <= 0) return HIDDEN;

  const days = Math.floor(streak);
  return {
    visible: true,
    text: `🔥${days}`,
    // Croatian keeps "dana" for every count above one, so no plural table.
    title: days === 1 ? "Prvi dan zaredom" : `${days} dana zaredom`,
  };
}
