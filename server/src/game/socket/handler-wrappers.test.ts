// Handler wrapper coverage, including the rate-limit/throttle behaviour that
// used to be exercised through GameServer (moved from game-server.rate-limit).
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import { ErrorCode } from "../../../../shared";
import { SocketRateLimiter } from "../socket-rate-limiter";
import logger from "../../utils/logger";
import { createHandlerWrappers } from "./handler-wrappers";

function makeSocket(id = "s1") {
  return { id, data: {}, emit: jest.fn() } as any;
}

describe("createHandlerWrappers", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it("invokes the handler inside the correlation context", async () => {
    const emitError = jest.fn();
    const rateLimiter = new SocketRateLimiter();
    const socket = makeSocket();
    const wrappers = createHandlerWrappers({ rateLimiter, emitError }, socket);
    const handler = jest.fn();

    await wrappers.wrapHandler("EVENT", handler as never)({ a: 1 });

    expect(handler).toHaveBeenCalledWith(socket, { a: 1 });
    expect(emitError).not.toHaveBeenCalled();
  });

  it("rejects with RATE_LIMIT_EXCEEDED and skips the handler", async () => {
    const emitError = jest.fn();
    const rateLimiter = { consume: jest.fn(async () => false) };
    const socket = makeSocket();
    const wrappers = createHandlerWrappers(
      { rateLimiter: rateLimiter as never, emitError },
      socket,
    );
    const handler = jest.fn();

    await wrappers.wrapHandler("EVENT", handler as never)({});

    expect(handler).not.toHaveBeenCalled();
    expect(emitError).toHaveBeenCalledWith(
      socket,
      expect.objectContaining({ code: ErrorCode.RATE_LIMIT_EXCEEDED }),
    );
  });

  it("turns a thrown handler error into INTERNAL_SERVER_ERROR", async () => {
    jest.spyOn(logger, "error").mockImplementation(() => undefined as never);
    const emitError = jest.fn();
    const rateLimiter = { consume: jest.fn(async () => true) };
    const socket = makeSocket();
    const wrappers = createHandlerWrappers(
      { rateLimiter: rateLimiter as never, emitError },
      socket,
    );

    await wrappers.wrapHandler("EVENT", () => {
      throw new Error("boom");
    })({});

    expect(emitError).toHaveBeenCalledWith(
      socket,
      expect.objectContaining({ code: ErrorCode.INTERNAL_SERVER_ERROR }),
    );
  });

  it("answers the callback with an error when rate limited", async () => {
    const emitError = jest.fn();
    const rateLimiter = { consume: jest.fn(async () => false) };
    const socket = makeSocket();
    const wrappers = createHandlerWrappers(
      { rateLimiter: rateLimiter as never, emitError },
      socket,
    );
    const callback = jest.fn();

    await wrappers.wrapHandlerCallback("EVENT", jest.fn() as never)(
      {},
      callback as never,
    );

    expect(callback).toHaveBeenCalledWith({
      success: false,
      error: "Rate limited",
    });
  });

  it("answers the callback when the handler throws", async () => {
    jest.spyOn(logger, "error").mockImplementation(() => undefined as never);
    const rateLimiter = { consume: jest.fn(async () => true) };
    const socket = makeSocket();
    const wrappers = createHandlerWrappers(
      { rateLimiter: rateLimiter as never, emitError: jest.fn() },
      socket,
    );
    const callback = jest.fn();

    await wrappers.wrapHandlerCallback("EVENT", () => {
      throw new Error("boom");
    })({}, callback as never);

    expect(callback).toHaveBeenCalledWith({
      success: false,
      error: "Internal server error",
    });
  });

  it("passes the binary buffer through to the handler", async () => {
    const rateLimiter = { consume: jest.fn(async () => true) };
    const socket = makeSocket();
    const wrappers = createHandlerWrappers(
      { rateLimiter: rateLimiter as never, emitError: jest.fn() },
      socket,
    );
    const handler = jest.fn();
    const buffer = new ArrayBuffer(4);

    await wrappers.wrapHandlerWithBinary("VOICE_CLIP", handler as never)(
      { roomId: "R" },
      buffer,
    );

    expect(handler).toHaveBeenCalledWith(socket, { roomId: "R" }, buffer);
  });

  it("throttles rejection warnings to one per socket per window", () => {
    const warnSpy = jest
      .spyOn(logger, "warn")
      .mockImplementation(() => undefined as never);
    const limiter = new SocketRateLimiter();
    const log = limiter.logRejection.bind(limiter);
    const socket = { id: "flood-socket", data: { playerId: "p1" } } as any;

    // A burst of rejections within the window emits a single warning.
    log("getGameState", socket);
    log("getGameState", socket);
    log("getGameState", socket);
    expect(warnSpy).toHaveBeenCalledTimes(1);

    // Next window is allowed to warn again.
    jest.advanceTimersByTime(5001);
    log("getGameState", socket);
    expect(warnSpy).toHaveBeenCalledTimes(2);

    // A different socket is throttled independently.
    log("getGameState", { id: "other-socket", data: {} } as any);
    expect(warnSpy).toHaveBeenCalledTimes(3);
  });
});
