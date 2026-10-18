// server/src/utils/logger.ts
import pino from "pino";
import { randomUUID } from "crypto";
import { AsyncLocalStorage } from "async_hooks";
import { ENV } from "../config/env";

// Global async context for correlation IDs
export const correlationStorage = new AsyncLocalStorage<{
  correlationId: string;
}>();

export const getCorrelationId = (): string => {
  const store = correlationStorage.getStore();
  return store?.correlationId || "no-correlation";
};

const isDev = process.env.NODE_ENV !== "production";

// Build the multi-target transport array
const targets: pino.TransportTargetOptions[] = [];

// 1. Rotating file target (always on)
targets.push({
  target: "pino-roll",
  options: {
    file: ENV.LOG_FILE_PATH, // relative to server/ working dir
    frequency: "daily", // rotate every day
    size: "10m", // or when file hits 10 MB
    mkdir: true, // auto-create ./logs/ if missing
  },
});

// 2. Pretty console target (dev only)
if (isDev) {
  targets.push({
    target: "pino-pretty",
    options: {
      colorize: true,
      translateTime: "SYS:standard",
    },
  });
}

// Base logger
const logger = pino({
  level: process.env.LOG_LEVEL || "info",

  timestamp: pino.stdTimeFunctions.isoTime,

  mixin() {
    const correlationId = getCorrelationId();
    return correlationId ? { correlationId } : {};
  },

  // Never write credentials to disk/console. Room passwords, session tokens
  // and JWTs can otherwise leak into logs when inbound socket payloads are
  // logged at debug level (see the wrapHandler helpers).
  redact: {
    paths: [
      "data.password",
      "data.sessionToken",
      "data.token",
      "*.password",
      "*.sessionToken",
      "*.token",
      "*.accessToken",
      "*.refreshToken",
    ],
    censor: "[redacted]",
  },

  transport: {
    targets,
  },
});

// Utility to wrap async socket handlers with correlation ID
export function withCorrelation<T>(socketId: string, fn: () => T): T {
  const correlationId = `${socketId}_${randomUUID().slice(0, 8)}`;
  return correlationStorage.run({ correlationId }, fn);
}

export default logger;
