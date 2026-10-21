// client/lib/session-restore.ts
//
// Opening the lobby with a saved room id kicks off a "restore my session" flow:
// the client asks the server to rejoin the room it remembers. Usually that is
// either a live room (jump straight back in) or gone (clear and start fresh).
//
// The clearing half used to be incomplete: only ROOM_NOT_FOUND, INVALID_ROOM and
// UNAUTHORIZED cleared the saved session. The most common failure — a room that
// outlived the player's seat, which is exactly what happens with a table full of
// bots after the reconnection grace period — answers PLAYER_NOT_FOUND, so the
// lobby ignored it and sat on "Vraćam tvoju sesiju..." until a six-second safety
// timer fired. That is the delay players saw before they could create a room.

/**
 * Error codes that mean "the session you saved no longer exists".
 *
 * A stale session is not a transient failure: retrying the same room id can
 * never succeed, so the client must drop it and show the normal lobby.
 */
export const STALE_SESSION_ERROR_CODES: ReadonlySet<string> = new Set([
  // The room itself is gone (server restart, idle cleanup, game over).
  "ROOM_NOT_FOUND",
  "INVALID_ROOM",
  "ROOM_CLOSED",
  "NOT_IN_ROOM",
  // The room survived but the seat did not — the common bot-table case, where
  // the room keeps running after the reconnection grace period removed the
  // human.
  "PLAYER_NOT_FOUND",
  "RECONNECT_FAILED",
  // The credentials for that seat are no longer valid.
  "UNAUTHORIZED",
  "INVALID_SESSION",
  "SESSION_EXPIRED",
  // The seat cannot be re-entered under this name.
  "DUPLICATE_PLAYER_NAME",
  "INVALID_PLAYER_NAME",
]);

/**
 * How long to wait for the rejoin answer.
 *
 * The server replies in one round trip (every check in the rejoin handler is
 * synchronous), so this is a lost-response safety net rather than a normal
 * deadline. It is deliberately short: a stale session costs the player that
 * whole window before the lobby becomes usable, and the worst case of expiring
 * early is landing in the lobby instead of back in a room whose seat is still
 * held server-side.
 */
export const RESTORE_TIMEOUT_MS = 3000;

/**
 * Should this server error drop the saved session?
 *
 * @param code      the error code from the server
 * @param restoring true when the lobby is currently trying to restore a session
 */
export function shouldClearSavedSession(
  code: string | undefined,
  restoring: boolean,
): boolean {
  if (!code) return false;
  if (STALE_SESSION_ERROR_CODES.has(code)) return true;
  // Anything else that arrives while we are restoring is still the answer to
  // our rejoin: the session did not come back, so do not keep the player
  // waiting on a lock that will only expire. A rate-limit rejection is the one
  // exception — that is transient, and dropping a valid session over it would
  // be wrong.
  if (restoring && code !== "RATE_LIMIT_EXCEEDED") return true;
  return false;
}
