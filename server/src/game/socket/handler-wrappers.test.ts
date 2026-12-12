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
import { ActionDedupe } from "./action-dedupe";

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

  it("records client activity for every accepted inbound event", async () => {
    // The turn clock is an inactivity timer: a hand reorder or a chat line has
    // to count, so the hook sits in the wrapper every action passes through.
    const noteClientActivity = jest.fn();
    const rateLimiter = new SocketRateLimiter();
    const socket = makeSocket();
    const wrappers = createHandlerWrappers(
      { rateLimiter, emitError: jest.fn(), noteClientActivity },
      socket,
    );

    await wrappers.wrapHandler("chatMessage", jest.fn() as never)({});
    const ackAction = (
      _sock: unknown,
      _data: unknown,
      ack: (result: { ok: boolean }) => void,
    ) => ack({ ok: true });
    await wrappers.wrapActionHandler("reorderHand", ackAction as never)(
      { requestId: "r1" },
      jest.fn(),
    );
    await wrappers.wrapHandlerWithBinary("voiceClip", jest.fn() as never)(
      {},
      new ArrayBuffer(1),
    );

    expect(noteClientActivity).toHaveBeenCalledTimes(3);
    expect(noteClientActivity).toHaveBeenCalledWith(socket);
  });

  it("does not record activity for a rate-limited event", async () => {
    const noteClientActivity = jest.fn();
    const wrappers = createHandlerWrappers(
      {
        rateLimiter: { consume: jest.fn(async () => false) } as never,
        emitError: jest.fn(),
        noteClientActivity,
      },
      makeSocket(),
    );

    await wrappers.wrapHandler("EVENT", jest.fn() as never)({});

    expect(noteClientActivity).not.toHaveBeenCalled();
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
      error: "Previše zahtjeva",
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
      error: "Interna greška servera",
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

  describe("wrapActionHandler replay protection", () => {
    type AckFn = (result: Record<string, unknown>) => void;

    function actionWrappers(handler: any, dedupe: ActionDedupe) {
      const rateLimiter = { consume: jest.fn(async () => true) };
      const socket = makeSocket();
      const wrappers = createHandlerWrappers(
        { rateLimiter: rateLimiter as never, emitError: jest.fn(), dedupe },
        socket,
      );
      return wrappers.wrapActionHandler(
        "discardCard",
        handler as never,
      ) as unknown as (
        data: { requestId: string },
        cb?: (ack: unknown) => void,
      ) => Promise<void>;
    }

    it("answers a retried request without running the handler again", async () => {
      const dedupe = new ActionDedupe();
      const handler = jest.fn((_sock, _data, ack: AckFn) => {
        ack({ ok: true, version: 9 });
      });
      const run = actionWrappers(handler, dedupe);

      const first = jest.fn();
      await run({ requestId: "req-1" }, first);

      const second = jest.fn();
      await run({ requestId: "req-1" }, second);

      // A retried discard must not remove a second card.
      expect(handler).toHaveBeenCalledTimes(1);
      expect(second).toHaveBeenCalledWith({
        requestId: "req-1",
        ok: true,
        version: 9,
      });
    });

    it("replays a remembered rejection too", async () => {
      const dedupe = new ActionDedupe();
      const handler = jest.fn((_sock, _data, ack: AckFn) => {
        ack({ ok: false, code: "WRONG_PHASE", message: "no" });
      });
      const run = actionWrappers(handler, dedupe);

      await run({ requestId: "req-2" }, jest.fn());
      const retry = jest.fn();
      await run({ requestId: "req-2" }, retry);

      expect(handler).toHaveBeenCalledTimes(1);
      expect(retry).toHaveBeenCalledWith({
        requestId: "req-2",
        ok: false,
        code: "WRONG_PHASE",
        message: "no",
      });
    });

    it("treats a different request id as a new action", async () => {
      const dedupe = new ActionDedupe();
      const handler = jest.fn((_sock, _data, ack: AckFn) => ack({ ok: true }));

      const run = actionWrappers(handler, dedupe);
      await run({ requestId: "req-3" }, jest.fn());
      await run({ requestId: "req-4" }, jest.fn());

      expect(handler).toHaveBeenCalledTimes(2);
    });

    it("does not dedupe reordering, which is idempotent and spammy", async () => {
      const dedupe = new ActionDedupe();
      const rateLimiter = { consume: jest.fn(async () => true) };
      const socket = makeSocket();
      const wrappers = createHandlerWrappers(
        { rateLimiter: rateLimiter as never, emitError: jest.fn(), dedupe },
        socket,
      );
      const handler = jest.fn((_sock, _data, ack: AckFn) => ack({ ok: true }));
      const run = wrappers.wrapActionHandler(
        "reorderHand",
        handler as never,
      ) as unknown as (
        data: { requestId: string },
        cb: (ack: unknown) => void,
      ) => Promise<void>;

      await run({ requestId: "same" }, jest.fn());
      await run({ requestId: "same" }, jest.fn());

      expect(handler).toHaveBeenCalledTimes(2);
    });
  });

  describe("wrapActionHandler", () => {
    it("acks success with the request id and the produced version", async () => {
      const emitError = jest.fn();
      const rateLimiter = { consume: jest.fn(async () => true) };
      const socket = makeSocket();
      const wrappers = createHandlerWrappers(
        { rateLimiter: rateLimiter as never, emitError },
        socket,
      );
      const callback = jest.fn();

      await wrappers.wrapActionHandler<{ requestId?: string; cardId: string }>(
        "discardCard",
        (sock, _data, ack) => {
          expect(sock).toBe(socket);
          ack({ ok: true, version: 42 });
        },
      )({ cardId: "c1", requestId: "req-7" }, callback);

      expect(callback).toHaveBeenCalledWith({
        requestId: "req-7",
        ok: true,
        version: 42,
      });
      // Success is not an error.
      expect(emitError).not.toHaveBeenCalled();
    });

    it("acks a rejection without also emitting the legacy ERROR", async () => {
      const emitError = jest.fn();
      const rateLimiter = { consume: jest.fn(async () => true) };
      const socket = makeSocket();
      const wrappers = createHandlerWrappers(
        { rateLimiter: rateLimiter as never, emitError },
        socket,
      );
      const callback = jest.fn();

      await wrappers.wrapActionHandler("discardCard", (_sock, _data, ack) => {
        ack({ ok: false, code: ErrorCode.CARD_NOT_IN_HAND, message: "nope" });
      })({ requestId: "req-8" }, callback);

      expect(callback).toHaveBeenCalledWith({
        requestId: "req-8",
        ok: false,
        code: ErrorCode.CARD_NOT_IN_HAND,
        message: "nope",
      });
      // The ack is the answer; a second delivery would double-handle the
      // rejection on the client (duplicate message, duplicate resync).
      expect(emitError).not.toHaveBeenCalled();
    });

    it("still emits the legacy ERROR when the client sent no ack callback", async () => {
      const emitError = jest.fn();
      const rateLimiter = { consume: jest.fn(async () => true) };
      const socket = makeSocket();
      const wrappers = createHandlerWrappers(
        { rateLimiter: rateLimiter as never, emitError },
        socket,
      );

      await wrappers.wrapActionHandler("discardCard", (_sock, _data, ack) => {
        ack({ ok: false, code: ErrorCode.WRONG_PHASE });
      })({ requestId: "req-9" }, undefined);

      expect(emitError).toHaveBeenCalledTimes(1);
      expect(emitError).toHaveBeenCalledWith(
        socket,
        expect.objectContaining({ code: ErrorCode.WRONG_PHASE }),
      );
    });

    it("acks RATE_LIMIT_EXCEEDED without running the handler", async () => {
      const rateLimiter = { consume: jest.fn(async () => false) };
      const socket = makeSocket();
      const wrappers = createHandlerWrappers(
        { rateLimiter: rateLimiter as never, emitError: jest.fn() },
        socket,
      );
      const handler = jest.fn();
      const callback = jest.fn();

      await wrappers.wrapActionHandler("drawCard", handler as never)(
        { requestId: "req-1" },
        callback,
      );

      expect(handler).not.toHaveBeenCalled();
      expect(callback).toHaveBeenCalledWith(
        expect.objectContaining({
          requestId: "req-1",
          ok: false,
          code: ErrorCode.RATE_LIMIT_EXCEEDED,
        }),
      );
    });

    it("acks INTERNAL_SERVER_ERROR when the handler throws", async () => {
      jest.spyOn(logger, "error").mockImplementation(() => undefined as never);
      const rateLimiter = { consume: jest.fn(async () => true) };
      const socket = makeSocket();
      const wrappers = createHandlerWrappers(
        { rateLimiter: rateLimiter as never, emitError: jest.fn() },
        socket,
      );
      const callback = jest.fn();

      await wrappers.wrapActionHandler("drawCard", () => {
        throw new Error("boom");
      })({ requestId: "req-2" }, callback);

      expect(callback).toHaveBeenCalledWith(
        expect.objectContaining({
          requestId: "req-2",
          ok: false,
          code: ErrorCode.INTERNAL_SERVER_ERROR,
        }),
      );
    });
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
