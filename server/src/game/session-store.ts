// server/src/game/session-store.ts
//
// Guest reconnection sessions. A guest gets a fresh opaque token when it joins
// a room and must present it (with the matching room id) to rejoin. Sessions
// expire after SESSION_TTL_MS and are swept by a background interval.
//
// Extracted from game-server.ts to keep the token lifecycle and TTL rules in
// one place — and unit-testable without a socket.io server.
import { v4 as uuidv4 } from "uuid";

export const SESSION_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
export const SESSION_CLEANUP_INTERVAL_MS = 60 * 60 * 1000; // hourly sweep

export interface GameSession {
  sessionToken: string;
  roomId: string;
  issuedAt: number;
}

export class SessionStore {
  private readonly sessions = new Map<string, GameSession>();
  private cleanupTimer?: NodeJS.Timeout;

  /** Create (or replace) the session for a player, minting a token if none given. */
  issue(
    playerId: string,
    roomId: string,
    sessionToken?: string,
    now: number = Date.now(),
  ): GameSession {
    const session: GameSession = {
      sessionToken: sessionToken ?? uuidv4(),
      roomId,
      issuedAt: now,
    };
    this.sessions.set(playerId, session);
    return session;
  }

  get(playerId: string): GameSession | undefined {
    return this.sessions.get(playerId);
  }

  /**
   * Guest rejoin validation: the token must match, belong to the same room and
   * still be within the TTL window.
   */
  isValid(
    playerId: string,
    sessionToken: string | undefined,
    roomId: string,
    now: number = Date.now(),
  ): boolean {
    const session = this.sessions.get(playerId);
    return (
      !!session &&
      !!sessionToken &&
      session.sessionToken === sessionToken &&
      session.roomId === roomId &&
      now - session.issuedAt <= SESSION_TTL_MS
    );
  }

  delete(playerId: string): void {
    this.sessions.delete(playerId);
  }

  /** Drop every session that belongs to a room (used when the room is deleted). */
  deleteByRoom(roomId: string): void {
    for (const [playerId, session] of this.sessions) {
      if (session.roomId === roomId) {
        this.sessions.delete(playerId);
      }
    }
  }

  /** Remove expired sessions; returns how many were pruned. */
  pruneExpired(now: number = Date.now()): number {
    let removed = 0;
    for (const [playerId, session] of this.sessions) {
      if (now - session.issuedAt > SESSION_TTL_MS) {
        this.sessions.delete(playerId);
        removed++;
      }
    }
    return removed;
  }

  clear(): void {
    this.sessions.clear();
  }

  get size(): number {
    return this.sessions.size;
  }

  /** Start the periodic expiry sweep (idempotent). */
  startCleanup(intervalMs: number = SESSION_CLEANUP_INTERVAL_MS): void {
    if (this.cleanupTimer) return;
    this.cleanupTimer = setInterval(() => this.pruneExpired(), intervalMs);
  }

  dispose(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = undefined;
    }
  }
}
