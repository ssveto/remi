// server/src/index.ts
import { ENV, validateEnv } from "./config/env";
import logger from "./utils/logger";
import { createGameApp } from "./setup-server";
import { cleanupOldLogs } from "./utils/cleanup-logs";
import { startRefreshTokenCleanup } from "./db/refresh-token-cleanup";

const envErrors = validateEnv();
if (envErrors.length > 0) {
  console.error({ errors: envErrors }, "Environment validation failed");
  process.exit(1);
}
console.info("Environment validation passed");

process.on("uncaughtException", (err) => {
  logger.error({ err }, "uncaughtException — exiting");
  process.exit(1);
});
process.on("unhandledRejection", (reason) => {
  // An unhandled rejection may have left in-memory game state inconsistent;
  // shut down cleanly rather than continuing to serve corrupted state.
  logger.error({ reason }, "unhandledRejection — shutting down");
  void gracefulShutdown("unhandledRejection");
});

const SHUTDOWN_TIMEOUT_MS = 5000;
const { httpServer, io, gameServer } = createGameApp();

const PORT = ENV.PORT;
const HOST =
  ENV.HOST || (ENV.NODE_ENV === "production" ? "0.0.0.0" : "127.0.0.1");
httpServer.listen(PORT, HOST, () => {
  logger.info(
    {
      port: PORT,
      host: HOST,
      nodeEnv: ENV.NODE_ENV,
      // Surfaced because NODE_ENV inherited from the shell wins over .env
      // (dotenv never overrides), which silently disables the dev login.
      devAuthEnabled: ENV.DEV_AUTH_ENABLED,
    },
    "Server started",
  );
  cleanupOldLogs();
  setInterval(cleanupOldLogs, 24 * 60 * 60 * 1000);
});

// Prune expired refresh tokens periodically so the table stays bounded.
// Rows are otherwise only marked revoked, never deleted. The first sweep runs
// at boot and retries transient connectivity failures; see
// db/refresh-token-cleanup.ts.
startRefreshTokenCleanup();

async function gracefulShutdown(signal: string) {
  logger.warn({ signal }, "Graceful shutdown initiated");

  const forceExit = setTimeout(() => {
    logger.error("Shutdown timed out — forcing exit");
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);

  const withTimeout = <T>(
    p: Promise<T>,
    ms: number,
    label: string,
  ): Promise<T> =>
    Promise.race([
      p,
      new Promise<T>((_, reject) =>
        setTimeout(() => reject(new Error(`${label} timed out`)), ms),
      ),
    ]);

  // 1. Notify players + clear timers + stop AI (also terminates worker pool)
  gameServer.shutdown();

  // 2. Close Socket.io (also closes the underlying HTTP server)
  await withTimeout(
    new Promise<void>((r) => io.close(() => r())),
    2000,
    "socket.io close",
  ).catch((e) => logger.warn({ err: e }, "Socket.io close failed"));

  // 3. Step 4/5 from original merged — pool was already shut down in step 1.
  //    Drop the redundant `await gameServer.aiWorkerPool?.shutdown()`.

  // 4. Close database pool
  await withTimeout(
    import("./db").then(({ pool }) => pool.end()),
    2000,
    "pool end",
  ).catch((e) => logger.warn({ err: e }, "DB pool close failed"));

  clearTimeout(forceExit);
  logger.info("Cleanup complete, exiting");
  process.exit(0);
}

function runShutdown(signal: string): void {
  gracefulShutdown(signal).catch((err) => {
    logger.error({ err, signal }, "Graceful shutdown failed");
    process.exit(1);
  });
}

process.on("SIGTERM", () => runShutdown("SIGTERM"));
process.on("SIGINT", () => runShutdown("SIGINT"));
