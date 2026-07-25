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
  logger.error({ reason }, "unhandledRejection — exiting");
  process.exit(1);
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

  // 1. Notify players + clear all timers + stop AI (inside gameServer.shutdown)
  gameServer.shutdown();

  // 2. Close Socket.io (stops accepting new WebSocket connections)
  await new Promise<void>(r => io.close(() => r()));

  // 3. Stop accepting new HTTP connections
  await new Promise<void>(r => httpServer.close(() => r()));

  // 4. Shut down AI worker threads (already called inside gameServer.shutdown,
  //    but calling again is safe due to .catch(() => {}))
  await gameServer.aiWorkerPool?.shutdown().catch(() => {});

  // 5. Close database pool (LAST — no more DB operations after this)
  await new Promise<void>(r => {
    import("./db").then(({ pool }) => pool.end().then(r, r));
  });

  clearTimeout(forceExit);
  logger.info("Cleanup complete, exiting");
  process.exit(0);
}

process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));
