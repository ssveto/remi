// server/src/db/refresh-token-cleanup.ts
//
// Periodic pruning of expired refresh tokens. Runs once at boot and then on a
// fixed interval. Transient database connectivity failures (a database that is
// still starting up, a brief restart) are retried with exponential backoff so
// they do not turn into a single startup ERROR followed by six hours of silence.
import logger from "../utils/logger";
import { deleteExpired } from "./refresh-tokens.repository";

/** Interval between scheduled sweeps once the initial one has settled. */
export const REFRESH_TOKEN_CLEANUP_INTERVAL_MS = 6 * 60 * 60 * 1000;

export interface CleanupOptions {
  /** Total attempts per sweep (1 initial + retries). */
  maxAttempts?: number;
  /** Delay before the first retry; doubles on each subsequent attempt. */
  baseDelayMs?: number;
  /** Upper bound on a single backoff delay. */
  maxDelayMs?: number;
}

const DEFAULTS = {
  maxAttempts: 5,
  baseDelayMs: 1000,
  maxDelayMs: 30_000,
} as const;

/** Error codes that mean "the database is unreachable", not "the query is wrong". */
const TRANSIENT_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EHOSTUNREACH",
  "ENETUNREACH",
]);

/**
 * node-postgres wraps a connection failure in an AggregateError (one entry per
 * resolved address) and Drizzle re-wraps that in a DrizzleQueryError with the
 * original on `.cause`, so walk the whole chain instead of reading `err.code`.
 */
export function isTransientDbError(err: unknown): boolean {
  const seen = new Set<unknown>();
  const stack: unknown[] = [err];

  while (stack.length > 0) {
    const current = stack.pop();
    if (current === null || typeof current !== "object" || seen.has(current)) {
      continue;
    }
    seen.add(current);

    const candidate = current as {
      code?: unknown;
      cause?: unknown;
      errors?: unknown[];
    };
    if (
      typeof candidate.code === "string" &&
      TRANSIENT_CODES.has(candidate.code)
    ) {
      return true;
    }
    if (candidate.cause !== undefined) stack.push(candidate.cause);
    if (Array.isArray(candidate.errors)) stack.push(...candidate.errors);
  }

  return false;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    // Never let a pending backoff hold the process open (shutdown, tests).
    timer.unref?.();
  });
}

/**
 * Delete expired refresh tokens, retrying transient connectivity failures with
 * exponential backoff. Non-transient errors (bad SQL, missing table) fail fast:
 * retrying them only delays the report. Never rejects, so callers can
 * fire-and-forget.
 */
export async function cleanupExpiredTokens(
  options: CleanupOptions = {},
): Promise<void> {
  const maxAttempts = options.maxAttempts ?? DEFAULTS.maxAttempts;
  const baseDelayMs = options.baseDelayMs ?? DEFAULTS.baseDelayMs;
  const maxDelayMs = options.maxDelayMs ?? DEFAULTS.maxDelayMs;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const removed = await deleteExpired();
      if (removed > 0) {
        logger.info({ removed }, "Pruned expired refresh tokens");
      }
      return;
    } catch (err) {
      const canRetry = attempt < maxAttempts && isTransientDbError(err);
      if (!canRetry) {
        logger.error({ err, attempt }, "refresh-token cleanup failed");
        return;
      }
      const backoffMs = Math.min(baseDelayMs * 2 ** (attempt - 1), maxDelayMs);
      logger.warn(
        { err, attempt, backoffMs },
        "refresh-token cleanup failed, retrying",
      );
      await delay(backoffMs);
    }
  }
}

/**
 * Kick off the boot-time sweep and schedule the recurring ones. The timer is
 * unref'd so it never keeps the event loop alive on its own.
 */
export function startRefreshTokenCleanup(
  options: CleanupOptions = {},
): NodeJS.Timeout {
  void cleanupExpiredTokens(options);
  const timer = setInterval(
    () => void cleanupExpiredTokens(options),
    REFRESH_TOKEN_CLEANUP_INTERVAL_MS,
  );
  timer.unref?.();
  return timer;
}
