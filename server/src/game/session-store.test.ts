// server/src/game/session-store.test.ts
//
// Unit coverage for the extracted guest-session store: token issuance, rejoin
// validation (token + room + TTL) and expiry sweeping.
import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { SessionStore, SESSION_TTL_MS } from "./session-store";

describe("SessionStore", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it("issues a fresh opaque token per player", () => {
    const store = new SessionStore();
    const session = store.issue("p1", "ROOM1");

    expect(session.roomId).toBe("ROOM1");
    expect(typeof session.sessionToken).toBe("string");
    expect(session.sessionToken.length).toBeGreaterThan(0);
    expect(store.size).toBe(1);
    expect(store.get("p1")).toEqual(session);
  });

  it("uses a provided token when one is given", () => {
    const store = new SessionStore();
    const session = store.issue("p1", "ROOM1", "fixed-token", 1000);

    expect(session.sessionToken).toBe("fixed-token");
    expect(session.issuedAt).toBe(1000);
  });

  it("validates token + room within the TTL window", () => {
    const store = new SessionStore();
    store.issue("p1", "ROOM1", "tok", 1000);

    expect(store.isValid("p1", "tok", "ROOM1", 1000)).toBe(true);
    expect(store.isValid("p1", "tok", "ROOM1", 1000 + SESSION_TTL_MS)).toBe(
      true,
    );
    expect(store.isValid("p1", "tok", "ROOM1", 1000 + SESSION_TTL_MS + 1)).toBe(
      false,
    );
  });

  it("rejects the wrong token, wrong room or unknown player", () => {
    const store = new SessionStore();
    store.issue("p1", "ROOM1", "tok", 1000);

    expect(store.isValid("p1", "other", "ROOM1", 1000)).toBe(false);
    expect(store.isValid("p1", "tok", "ROOM2", 1000)).toBe(false);
    expect(store.isValid("p2", "tok", "ROOM1", 1000)).toBe(false);
    expect(store.isValid("p1", undefined, "ROOM1", 1000)).toBe(false);
  });

  it("deletes one session and every session for a room", () => {
    const store = new SessionStore();
    store.issue("p1", "ROOM1", "a");
    store.issue("p2", "ROOM1", "b");
    store.issue("p3", "ROOM2", "c");

    store.delete("p3");
    expect(store.get("p3")).toBeUndefined();

    store.deleteByRoom("ROOM1");
    expect(store.size).toBe(0);
  });

  it("prunes only expired sessions", () => {
    const store = new SessionStore();
    store.issue("old", "R", "t", 1_000);
    store.issue("fresh", "R", "t", 1_000 + SESSION_TTL_MS);

    const now = 1_000 + SESSION_TTL_MS + 1;
    expect(store.pruneExpired(now)).toBe(1);
    expect(store.get("old")).toBeUndefined();
    expect(store.get("fresh")).toBeDefined();
  });

  it("starts the cleanup interval once and disposes it", () => {
    jest.useFakeTimers();
    const store = new SessionStore();
    store.issue("p1", "R", "t", 0);

    store.startCleanup(1_000);
    const first = jest.getTimerCount();
    store.startCleanup(1_000); // idempotent
    expect(jest.getTimerCount()).toBe(first);

    jest.advanceTimersByTime(SESSION_TTL_MS + 2_000);
    // The sweep ran and pruned the stale session.
    expect(store.get("p1")).toBeUndefined();

    store.dispose();
    expect(jest.getTimerCount()).toBe(0);
  });
});
