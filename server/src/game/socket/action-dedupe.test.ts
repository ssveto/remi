// server/src/game/socket/action-dedupe.test.ts
//
// Replay protection. The client retries an intent that was in flight when the
// socket dropped; without this, a retried discard would remove a second card.
import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { ActionDedupe } from "./action-dedupe";

describe("ActionDedupe", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it("recalls a remembered outcome", () => {
    const dedupe = new ActionDedupe();
    dedupe.remember("p1", "req-1", { ok: true, version: 7 });

    expect(dedupe.recall("p1", "req-1")).toMatchObject({
      result: { ok: true, version: 7 },
    });
  });

  it("does not recall across players", () => {
    const dedupe = new ActionDedupe();
    dedupe.remember("p1", "req-1", { ok: true });

    // The retry is keyed by the player, not the socket, but must still not leak
    // one player's ids to another.
    expect(dedupe.recall("p2", "req-1")).toBeNull();
  });

  it("ignores an empty request id, so clients without ids keep working", () => {
    const dedupe = new ActionDedupe();
    dedupe.remember("p1", "", { ok: true });
    expect(dedupe.recall("p1", "")).toBeNull();
    expect(dedupe.size()).toBe(0);
  });

  it("expires after the TTL", () => {
    jest.useFakeTimers();
    const dedupe = new ActionDedupe(1000);
    dedupe.remember("p1", "req-1", { ok: true });

    jest.advanceTimersByTime(900);
    expect(dedupe.recall("p1", "req-1")).not.toBeNull();

    jest.advanceTimersByTime(200);
    expect(dedupe.recall("p1", "req-1")).toBeNull();
  });

  it("caps the number of remembered ids per player, dropping the oldest", () => {
    const dedupe = new ActionDedupe(60_000, 3);

    for (let i = 1; i <= 5; i++) {
      dedupe.remember("p1", `req-${i}`, { ok: true, version: i });
    }

    expect(dedupe.size()).toBe(3);
    expect(dedupe.recall("p1", "req-1")).toBeNull();
    expect(dedupe.recall("p1", "req-2")).toBeNull();
    expect(dedupe.recall("p1", "req-5")).not.toBeNull();
  });

  it("re-recording an id refreshes its recency", () => {
    const dedupe = new ActionDedupe(60_000, 2);
    dedupe.remember("p1", "req-1", { ok: true });
    dedupe.remember("p1", "req-2", { ok: true });
    dedupe.remember("p1", "req-1", { ok: true }); // refresh
    dedupe.remember("p1", "req-3", { ok: true }); // evicts req-2

    expect(dedupe.recall("p1", "req-1")).not.toBeNull();
    expect(dedupe.recall("p1", "req-2")).toBeNull();
  });

  it("forgets a player and prunes expired entries", () => {
    jest.useFakeTimers();
    const dedupe = new ActionDedupe(1000);

    dedupe.remember("p1", "req-1", { ok: true });
    dedupe.remember("p2", "req-1", { ok: true });
    expect(dedupe.size()).toBe(2);

    dedupe.forget("p1");
    expect(dedupe.size()).toBe(1);

    jest.advanceTimersByTime(1500);
    dedupe.prune();
    expect(dedupe.size()).toBe(0);
  });
});
