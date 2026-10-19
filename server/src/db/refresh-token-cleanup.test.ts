// server/src/db/refresh-token-cleanup.test.ts
//
// Unit tests for the periodic expired-token sweep. The repository and logger
// are faked, so no database is required.
import {
  cleanupExpiredTokens,
  isTransientDbError,
  startRefreshTokenCleanup,
  REFRESH_TOKEN_CLEANUP_INTERVAL_MS,
} from "./refresh-token-cleanup";
import * as repo from "./refresh-tokens.repository";
import logger from "../utils/logger";

jest.mock("./refresh-tokens.repository", () => ({
  deleteExpired: jest.fn(),
}));

jest.mock("../utils/logger", () => ({
  __esModule: true,
  default: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

const mockRepo = repo as jest.Mocked<typeof repo>;
const mockLogger = logger as unknown as {
  info: jest.Mock;
  warn: jest.Mock;
  error: jest.Mock;
};

/**
 * Mirrors the real failure shape: DrizzleQueryError -> cause: AggregateError
 * (one entry per resolved address) -> ECONNREFUSED.
 */
const connectionRefused = () =>
  Object.assign(new Error("Failed query"), {
    // AggregateError exposes its members on `.errors`; a plain object with the
    // same shape avoids depending on the runtime's error classes.
    cause: {
      errors: [
        Object.assign(new Error("connect ECONNREFUSED"), {
          code: "ECONNREFUSED",
        }),
      ],
    },
  });

beforeEach(() => {
  jest.clearAllMocks();
});

describe("isTransientDbError", () => {
  it("recognises a nested ECONNREFUSED inside an AggregateError", () => {
    expect(isTransientDbError(connectionRefused())).toBe(true);
  });

  it("recognises a transient code on the error itself", () => {
    expect(
      isTransientDbError(
        Object.assign(new Error("timed out"), { code: "ETIMEDOUT" }),
      ),
    ).toBe(true);
  });

  it("treats a SQL error as non-transient", () => {
    expect(
      isTransientDbError(
        Object.assign(new Error("relation does not exist"), { code: "42P01" }),
      ),
    ).toBe(false);
  });

  it("handles non-objects and cyclic chains without throwing", () => {
    expect(isTransientDbError("nope")).toBe(false);
    const cyclic: { code: string; cause?: unknown } = { code: "22000" };
    cyclic.cause = cyclic;
    expect(isTransientDbError(cyclic)).toBe(false);
  });
});

describe("cleanupExpiredTokens", () => {
  it("reports rows removed after a successful sweep", async () => {
    mockRepo.deleteExpired.mockResolvedValue(3);

    await cleanupExpiredTokens();

    expect(mockRepo.deleteExpired).toHaveBeenCalledTimes(1);
    expect(mockLogger.info).toHaveBeenCalledWith(
      { removed: 3 },
      "Pruned expired refresh tokens",
    );
    expect(mockLogger.error).not.toHaveBeenCalled();
  });

  it("stays quiet when nothing was removed", async () => {
    mockRepo.deleteExpired.mockResolvedValue(0);

    await cleanupExpiredTokens();

    expect(mockLogger.info).not.toHaveBeenCalled();
    expect(mockLogger.error).not.toHaveBeenCalled();
  });

  it("retries a transient connection failure and then succeeds", async () => {
    mockRepo.deleteExpired
      .mockRejectedValueOnce(connectionRefused())
      .mockResolvedValueOnce(1);

    await cleanupExpiredTokens({ maxAttempts: 3, baseDelayMs: 1 });

    expect(mockRepo.deleteExpired).toHaveBeenCalledTimes(2);
    expect(mockLogger.warn).toHaveBeenCalledTimes(1);
    expect(mockLogger.info).toHaveBeenCalledWith(
      { removed: 1 },
      "Pruned expired refresh tokens",
    );
  });

  it("gives up after maxAttempts and reports the final failure", async () => {
    mockRepo.deleteExpired.mockRejectedValue(connectionRefused());

    await cleanupExpiredTokens({
      maxAttempts: 3,
      baseDelayMs: 1,
      maxDelayMs: 2,
    });

    expect(mockRepo.deleteExpired).toHaveBeenCalledTimes(3);
    expect(mockLogger.warn).toHaveBeenCalledTimes(2);
    expect(mockLogger.error).toHaveBeenCalledWith(
      expect.objectContaining({ attempt: 3 }),
      "refresh-token cleanup failed",
    );
  });

  it("does not retry a non-transient error", async () => {
    mockRepo.deleteExpired.mockRejectedValue(
      Object.assign(new Error("bad sql"), { code: "42P01" }),
    );

    await cleanupExpiredTokens({ maxAttempts: 5, baseDelayMs: 1 });

    expect(mockRepo.deleteExpired).toHaveBeenCalledTimes(1);
    expect(mockLogger.warn).not.toHaveBeenCalled();
    expect(mockLogger.error).toHaveBeenCalledTimes(1);
  });

  it("never rejects, even after exhausting attempts", async () => {
    mockRepo.deleteExpired.mockRejectedValue(new Error("boom"));

    await expect(
      cleanupExpiredTokens({ maxAttempts: 1 }),
    ).resolves.toBeUndefined();
  });
});

describe("startRefreshTokenCleanup", () => {
  it("sweeps immediately and schedules a recurring sweep", async () => {
    jest.useFakeTimers();
    try {
      mockRepo.deleteExpired.mockResolvedValue(0);

      const timer = startRefreshTokenCleanup();

      // The initial sweep is kicked off synchronously.
      expect(mockRepo.deleteExpired).toHaveBeenCalledTimes(1);

      await jest.advanceTimersByTimeAsync(REFRESH_TOKEN_CLEANUP_INTERVAL_MS);
      expect(mockRepo.deleteExpired).toHaveBeenCalledTimes(2);

      clearInterval(timer);
    } finally {
      jest.useRealTimers();
    }
  });
});
