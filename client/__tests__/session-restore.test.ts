// client/__tests__/session-restore.test.ts
//
// Restoring a saved session on lobby open is speculative: the room is usually
// either live (jump back in) or gone (clear and start fresh). Getting the second
// case wrong is what made the lobby sit on "Vraćam tvoju sesiju..." for seconds
// before the player could create a room.
import { describe, expect, it } from "@jest/globals";
import {
  RESTORE_TIMEOUT_MS,
  STALE_SESSION_ERROR_CODES,
  shouldClearSavedSession,
} from "../lib/session-restore";

describe("shouldClearSavedSession", () => {
  it("clears when the room is gone", () => {
    expect(shouldClearSavedSession("ROOM_NOT_FOUND", true)).toBe(true);
    expect(shouldClearSavedSession("ROOM_CLOSED", false)).toBe(true);
  });

  it("clears when the room survived but the seat did not", () => {
    // The bot-table case: the room keeps running after the reconnection grace
    // period removed the human, so rejoin answers PLAYER_NOT_FOUND. This used to
    // be ignored, leaving the lobby to wait out its timeout.
    expect(shouldClearSavedSession("PLAYER_NOT_FOUND", true)).toBe(true);
    expect(shouldClearSavedSession("RECONNECT_FAILED", true)).toBe(true);
  });

  it("clears when the seat's credentials are no longer valid", () => {
    expect(shouldClearSavedSession("UNAUTHORIZED", true)).toBe(true);
    expect(shouldClearSavedSession("SESSION_EXPIRED", true)).toBe(true);
  });

  it("clears on any answer at all while restoring", () => {
    // If the rejoin was answered with an error, the session is not coming back.
    // Waiting on a lock that can only expire is the bug; the exact code is
    // secondary.
    expect(shouldClearSavedSession("SOMETHING_NEW", true)).toBe(true);
  });

  it("does not clear a healthy session over a transient rejection", () => {
    // Dropping a valid session because of a rate limit would be worse than the
    // delay it was meant to fix.
    expect(shouldClearSavedSession("RATE_LIMIT_EXCEEDED", true)).toBe(false);
  });

  it("keeps the session for unrelated errors when not restoring", () => {
    // e.g. a failed create-room in the lobby: nothing to do with the saved
    // session, so it must survive.
    expect(shouldClearSavedSession("INVALID_INPUT", false)).toBe(false);
    expect(shouldClearSavedSession("SOMETHING_NEW", false)).toBe(false);
  });

  it("ignores a missing code", () => {
    expect(shouldClearSavedSession(undefined, true)).toBe(false);
  });

  it("treats every listed code as terminal regardless of the restore flag", () => {
    for (const code of STALE_SESSION_ERROR_CODES) {
      expect(shouldClearSavedSession(code, false)).toBe(true);
    }
  });
});

describe("RESTORE_TIMEOUT_MS", () => {
  it("is a lost-response net, not a routine deadline", () => {
    // The server answers a rejoin in one synchronous pass, so anything longer
    // is pure waiting for the player. Keep it short but above a slow-network
    // round trip.
    expect(RESTORE_TIMEOUT_MS).toBeGreaterThanOrEqual(1500);
    expect(RESTORE_TIMEOUT_MS).toBeLessThanOrEqual(3000);
  });
});
