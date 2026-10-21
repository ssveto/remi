// client/lib/turn-countdown.ts
//
// The server enforces a turn deadline and force-discards when it passes, so the
// client has to show the same clock. Three details make that non-trivial:
//
//  - the device clock may be wrong (a minute off is common), so the countdown
//    is computed against the server's clock using an offset taken from each
//    snapshot;
//  - a full 60-second clock on every turn is noise, so it only appears once the
//    turn is nearly over;
//  - the display must never show a negative time, and must be urgent only in the
//    final seconds, where it is the player's only warning.

export const URGENT_SECONDS = 10;

/**
 * The countdown stays hidden until this many seconds remain.
 *
 * Showing the clock for the whole turn competes with the board for attention and
 * only matters once the server is about to play a move for you.
 */
export const VISIBLE_SECONDS = 15;

export interface TurnCountdown {
  visible: boolean;
  /** e.g. `"42s"`. Empty when not visible. */
  label: string;
  /** True in the last {@link URGENT_SECONDS}, when the label should be red. */
  urgent: boolean;
}

/**
 * `serverTime - clientNow` at the moment a snapshot was received.
 *
 * Add this to `Date.now()` to get the server's current time.
 */
export function clockOffset(
  serverTime: number | undefined,
  now: number,
): number {
  if (typeof serverTime !== "number" || !Number.isFinite(serverTime)) return 0;
  return serverTime - now;
}

/**
 * What the countdown should show.
 *
 * @param deadline  server epoch ms for the end of the turn, or null for none.
 * @param now       client `Date.now()`.
 * @param offsetMs  from {@link clockOffset}; corrects for device clock skew.
 */
export function describeTurnCountdown(
  deadline: number | null | undefined,
  now: number,
  offsetMs: number,
  options: {
    gameOver?: boolean;
    urgentSeconds?: number;
    visibleSeconds?: number;
  } = {},
): TurnCountdown {
  if (options.gameOver || typeof deadline !== "number") {
    return { visible: false, label: "", urgent: false };
  }

  const remainingMs = deadline - (now + offsetMs);
  const seconds = Math.max(0, Math.ceil(remainingMs / 1000));
  const urgentSeconds = options.urgentSeconds ?? URGENT_SECONDS;
  const visibleSeconds = options.visibleSeconds ?? VISIBLE_SECONDS;

  return {
    // Hidden for most of the turn — and, once shown, kept on screen at "0s"
    // until the server's forced move lands, which is a useful signal rather
    // than a blank.
    visible: seconds <= visibleSeconds,
    label: `${seconds}s`,
    urgent: seconds <= urgentSeconds,
  };
}
