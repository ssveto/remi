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

const SHUTDOWN_TIMEOUT_MS = 1000;
const { httpServer, gameServer } = createGameApp();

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

  // 1. Stop accepting new connections
  await new Promise<void>((resolve) => {
    httpServer.close(() => resolve());
    setTimeout(() => resolve(), SHUTDOWN_TIMEOUT_MS);
  });

  // 2. Shut down AI worker threads
  if (gameServer.aiWorkerPool) {
    await gameServer.aiWorkerPool.shutdown();
  }

  // 3. Close database pool
  await new Promise<void>((resolve) => {
    import("./db").then(({ pool }) => pool.end().then(resolve, resolve));
  });

  clearTimeout(forceExit);
  logger.info("Cleanup complete, exiting");
  process.exit(0);
}

process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));
