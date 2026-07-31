// server/src/index.ts
import { ENV, validateEnv } from "./config/env";
import logger from "./utils/logger";
import { createGameApp } from "./setup-server";
import { cleanupOldLogs } from "./utils/cleanup-logs";

validateEnv();

process.on("uncaughtException", (err) => {
  logger.error({ err }, "uncaughtException — exiting");
  process.exit(1);
});
process.on("unhandledRejection", (reason) => {
  logger.error({ reason }, "unhandledRejection — ignored; keeping server alive");
});

const SHUTDOWN_TIMEOUT_MS = 5000;
const { httpServer, io, gameServer } = createGameApp();

const PORT = ENV.PORT;
httpServer.listen(PORT, "127.0.0.1", () => {
  logger.info({ port: PORT, nodeEnv: process.env.NODE_ENV }, "Server started");
  cleanupOldLogs();
  setInterval(cleanupOldLogs, 24 * 60 * 60 * 1000);
});

async function gracefulShutdown(signal: string) {
  logger.warn({ signal }, "Graceful shutdown initiated");

  const forceExit = setTimeout(() => {
    logger.error("Shutdown timed out — forcing exit");
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);

  const withTimeout = <T>(p: Promise<T>, ms: number, label: string): Promise<T> =>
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
    new Promise<void>(r => io.close(() => r())),
    2000,
    "socket.io close",
  ).catch(e => logger.warn({ err: e }, "Socket.io close failed"));

  // 3. Step 4/5 from original merged — pool was already shut down in step 1.
  //    Drop the redundant `await gameServer.aiWorkerPool?.shutdown()`.

  // 4. Close database pool
  await withTimeout(
    import("./db").then(({ pool }) => pool.end()),
    2000,
    "pool end",
  ).catch(e => logger.warn({ err: e }, "DB pool close failed"));

  clearTimeout(forceExit);
  logger.info("Cleanup complete, exiting");
  process.exit(0);
}

process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));
