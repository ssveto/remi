// server/src/utils/cleanup-logs.ts
import { readdir, stat, unlink, mkdir } from "fs/promises";
import { join } from "path";
import logger from "./logger";
import * as path from "path";
import { ENV, SERVER_ROOT } from "../config/env";

const LOG_DIR = path.join(SERVER_ROOT, "logs");
const MAX_AGE_MS = ENV.LOG_RETENTION_DAYS * 24 * 60 * 60 * 1000;

export async function cleanupOldLogs(): Promise<void> {
  try {
    let files: string[];
    try {
      files = await readdir(LOG_DIR);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        await mkdir(LOG_DIR, { recursive: true });
        return; // nothing to clean
      }
      throw err;
    }
    const now = Date.now();
    let deletedCount = 0;

    for (const file of files) {
      if (!file.endsWith(".log")) continue;

      const filePath = join(LOG_DIR, file);
      const stats = await stat(filePath);

      if (now - stats.mtime.getTime() > MAX_AGE_MS) {
        await unlink(filePath);
        deletedCount++;
      }
    }

    if (deletedCount > 0) {
      logger.info(
        { deletedCount, logDir: LOG_DIR },
        "Cleaned up old log files",
      );
    }
  } catch (err) {
    logger.error({ err }, "Failed to clean up old logs");
  }
}
