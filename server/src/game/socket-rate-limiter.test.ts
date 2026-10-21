// server/src/game/socket-rate-limiter.test.ts
//
// Unit coverage for the extracted per-event socket limiter and the throttled
// rejection/error logging that moved out of game-server.ts.
import { afterEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("../utils/logger", () => ({
  __esModule: true,
  default: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

import {
  ClientErrorThrottle,
  DEFAULT_RATE_LIMIT,
  RATE_LIMIT_LOG_INTERVAL_MS,
  SocketRateLimiter,
} from "./socket-rate-limiter";
import logger from "../utils/logger";

function socket(id = "s1", playerId?: string, ip?: string) {
  return { id, data: { playerId, ip } };
}

describe("SocketRateLimiter", () => {
  afterEach(() => {
    jest.clearAllMocks();
    jest.useRealTimers();
  });

  it("allows up to the configured budget, then rejects", async () => {
    const limiter = new SocketRateLimiter({
      ping: { points: 2, duration: 60 },
    });
    const s = socket();

    expect(await limiter.consume("ping", s)).toBe(true);
    expect(await limiter.consume("ping", s)).toBe(true);
    expect(await limiter.consume("ping", s)).toBe(false);
  });

  it("falls back to the default budget for unknown events", async () => {
    const limiter = new SocketRateLimiter({});
    const s = socket();

    for (let i = 0; i < DEFAULT_RATE_LIMIT.points; i++) {
      expect(await limiter.consume("unknown-event", s)).toBe(true);
    }
    expect(await limiter.consume("unknown-event", s)).toBe(false);
  });

  it("keys the budget by player before ip before socket id", async () => {
    const limiter = new SocketRateLimiter({
      ping: { points: 1, duration: 60 },
    });
    // Same player, different sockets -> shared budget.
    expect(await limiter.consume("ping", socket("a", "player-1"))).toBe(true);
    expect(await limiter.consume("ping", socket("b", "player-1"))).toBe(false);
    // Different player -> independent budget.
    expect(await limiter.consume("ping", socket("c", "player-2"))).toBe(true);
  });

  describe("bucket keying", () => {
    it("gives co-located guests separate budgets for gameplay events", () => {
      const limiter = new SocketRateLimiter();
      const a = socket("a", undefined, "203.0.113.5");
      const b = socket("b", undefined, "203.0.113.5");

      // Same NAT, different sockets: they must not share a bucket.
      expect(limiter.keyFor("discardCard", a)).toBe("a");
      expect(limiter.keyFor("discardCard", b)).toBe("b");
    });

    it("still shares one IP bucket for room life-cycle events", () => {
      const limiter = new SocketRateLimiter();
      const a = socket("a", undefined, "203.0.113.5");
      const b = socket("b", undefined, "203.0.113.5");

      // Pre-auth abuse bounding stays per IP.
      expect(limiter.keyFor("createRoom", a)).toBe("203.0.113.5");
      expect(limiter.keyFor("createRoom", b)).toBe("203.0.113.5");
    });

    it("prefers the player id once the socket is seated", () => {
      const limiter = new SocketRateLimiter();
      expect(
        limiter.keyFor("createRoom", socket("a", "player-1", "203.0.113.5")),
      ).toBe("player-1");
      expect(
        limiter.keyFor("drawCard", socket("a", "player-1", "203.0.113.5")),
      ).toBe("player-1");
    });
  });

  it("throttles rejection logging per socket", async () => {
    const limiter = new SocketRateLimiter({
      ping: { points: 0, duration: 60 },
    });
    const s = socket("s1", "player-1");

    await limiter.consume("ping", s);
    await limiter.consume("ping", s);

    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it("re-arms the rejection log after the throttle window", async () => {
    jest.useFakeTimers();
    const limiter = new SocketRateLimiter({
      ping: { points: 0, duration: 60 },
    });
    const s = socket("s1", "player-1");

    await limiter.consume("ping", s);
    jest.advanceTimersByTime(RATE_LIMIT_LOG_INTERVAL_MS + 1);
    await limiter.consume("ping", s);

    expect(logger.warn).toHaveBeenCalledTimes(2);
  });

  it("clears per-socket throttle state on disconnect", async () => {
    const limiter = new SocketRateLimiter({
      ping: { points: 0, duration: 60 },
    });
    const s = socket("s1", "player-1");

    await limiter.consume("ping", s);
    limiter.clearSocket("s1");
    await limiter.consume("ping", s);

    expect(logger.warn).toHaveBeenCalledTimes(2);
  });

  it("reset rebuilds the limiter budgets", async () => {
    const limiter = new SocketRateLimiter({
      ping: { points: 1, duration: 60 },
    });
    const s = socket("s1", "player-1");

    expect(await limiter.consume("ping", s)).toBe(true);
    expect(await limiter.consume("ping", s)).toBe(false);

    limiter.reset();

    expect(await limiter.consume("ping", s)).toBe(true);
  });
});

describe("ClientErrorThrottle", () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it("logs a rejected move once per throttle window per socket", () => {
    const throttle = new ClientErrorThrottle();
    const s = socket("s1", "player-1");
    const error = { code: "INVALID_MOVE", message: "nope" };

    throttle.log(s, error);
    throttle.log(s, error);

    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        socketId: "s1",
        playerId: "player-1",
        errorCode: "INVALID_MOVE",
      }),
      "Client move rejected",
    );
  });

  it("logs again after clearSocket", () => {
    const throttle = new ClientErrorThrottle();
    const s = socket("s1", "player-1");

    throttle.log(s, { code: "X" });
    throttle.clearSocket("s1");
    throttle.log(s, { code: "X" });

    expect(logger.warn).toHaveBeenCalledTimes(2);
  });
});
