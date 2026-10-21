// server/src/config/env.ts
import { GAME_CONFIG } from "../../../shared/constants/game-config";
import dotenv from "dotenv";
import path from "node:path";
import fs from "node:fs";

function findServerRoot(): string {
  const segments = __dirname.split(path.sep);
  let serverIdx = -1;
  for (let i = 0; i < segments.length; i++) {
    if (segments[i] === "server" && (i === 0 || segments[i - 1] !== "dist")) {
      serverIdx = i;
    }
  }
  if (serverIdx === -1) {
    throw new Error(`Cannot locate "server" root directory in: ${__dirname}`);
  }
  return segments.slice(0, serverIdx + 1).join(path.sep) || path.sep;
}

export const SERVER_ROOT: string = findServerRoot();
dotenv.config({ path: path.resolve(SERVER_ROOT, ".env") });

/**
 * Whether the dev-only login is active.
 *
 * The flag comes from `.env` (copied from `.env.example`, where it defaults to
 * false), so a fresh checkout is always off and enabling it is an explicit
 * local edit. Production forces it off regardless of what `.env` says: the
 * passwordless endpoint must never be reachable there.
 */
export function resolveDevAuthEnabled(
  nodeEnv: string,
  rawValue: string | undefined,
): boolean {
  return rawValue === "true" && nodeEnv !== "production";
}

/**
 * Parse the admin allowlist from a comma-separated string of **account** ids.
 *
 * An empty or unset value yields an empty set, which means "nobody is an admin".
 * That direction matters: the alternative (empty means everyone) would turn a
 * forgotten env var into an open diagnostics panel.
 */
export function parseAdminAccountIds(raw: string | undefined): Set<string> {
  return new Set(
    (raw ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
  );
}

/**
 * Whether `timeZone` is a timezone `Intl` recognises.
 *
 * A typo here would not crash the server — it would throw on every streak
 * request — so it is checked at boot instead, where the operator sees it.
 */
export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

const resolvedNodeEnv = process.env.NODE_ENV || "development";

if (
  resolvedNodeEnv === "production" &&
  process.env.DEV_AUTH_ENABLED === "true"
) {
  // Deliberately not the pino logger: logger.ts imports ENV, so using it here
  // would create a circular import. This is a boot-time warning only.
  console.error(
    "[env] DEV_AUTH_ENABLED=true was ignored: the dev login is disabled in production.",
  );
}

/**
 * Environment configuration
 * All environment variables are loaded and validated here
 */
export const ENV = {
  // Server
  NODE_ENV: process.env.NODE_ENV || "development",
  PORT: parseInt(process.env.PORT || "3000", 10),
  // Interface to bind. Empty = sensible default by environment: 127.0.0.1 in
  // development, 0.0.0.0 in production (so containers can accept connections).
  HOST: process.env.HOST || "",

  // CORS
  CORS_ORIGIN: process.env.CORS_ORIGIN || "http://localhost:5173",
  DATABASE_URL:
    process.env.DATABASE_URL ||
    "postgresql://remi:remi@localhost:5432/remi_dev",
  TRUST_PROXY_HOPS: parseInt(process.env.TRUST_PROXY_HOPS || "0", 10),
  VOICE_CLIP_MAX_SECONDS: parseInt(
    process.env.VOICE_CLIP_MAX_SECONDS || "5",
    10,
  ),

  // Game settings (can override defaults)
  MAX_ROOMS: parseInt(process.env.MAX_ROOMS || "1000", 10),
  MAX_PLAYERS_PER_ROOM: parseInt(
    process.env.MAX_PLAYERS_PER_ROOM || String(GAME_CONFIG.MAX_PLAYERS),
    10,
  ),
  ROOM_CLEANUP_INTERVAL: parseInt(
    process.env.ROOM_CLEANUP_INTERVAL || "300000",
    10,
  ), // 5 min
  INACTIVE_ROOM_TIMEOUT: parseInt(
    process.env.INACTIVE_ROOM_TIMEOUT || "1800000",
    10,
  ), // 30 min — idle threshold for not-started rooms
  RECONNECTION_GRACE_MS: parseInt(
    process.env.RECONNECTION_GRACE_MS || "1800000",
    10,
  ), // 30 min — per-player reconnection grace before permanent removal

  LOG_FILE_PATH: resolveLogPath(process.env.LOG_FILE_PATH),
  LOG_ROTATE_SIZE: process.env.LOG_ROTATE_SIZE || "10m",
  LOG_RETENTION_DAYS: parseInt(process.env.LOG_RETENTION_DAYS || "30", 10),

  // Logging
  LOG_LEVEL: process.env.LOG_LEVEL || "info",
  ENABLE_REQUEST_LOGGING: process.env.ENABLE_REQUEST_LOGGING === "true",

  // Rate limiting
  RATE_LIMIT_WINDOW_MS: parseInt(
    process.env.RATE_LIMIT_WINDOW_MS || "60000",
    10,
  ), // 1 min
  RATE_LIMIT_MAX_REQUESTS: parseInt(
    process.env.RATE_LIMIT_MAX_REQUESTS || "100",
    10,
  ),
  // Socket.io connection caps (DoS bounding)
  MAX_SOCKET_CONNECTIONS: parseInt(
    process.env.MAX_SOCKET_CONNECTIONS || "1000",
    10,
  ),
  MAX_SOCKET_CONNECTIONS_PER_IP: parseInt(
    process.env.MAX_SOCKET_CONNECTIONS_PER_IP || "50",
    10,
  ),
  // AI worker pool
  // Number of worker_threads used for AI decisions.
  // 0 (default) = use os.availableParallelism() (or os.cpus().length as fallback).
  // Set to a positive integer to pin the pool size (e.g. 1 for a 2-core VPS).
  AI_WORKER_POOL_SIZE: parseInt(process.env.AI_WORKER_POOL_SIZE || "0", 10),
  // Dev-only passwordless login (POST /api/auth/dev/login). Creates real player
  // rows so account features can be exercised without Google OAuth. False in
  // `.env.example`, and forced off in production.
  DEV_AUTH_ENABLED: resolveDevAuthEnabled(
    resolvedNodeEnv,
    process.env.DEV_AUTH_ENABLED,
  ),
  // Postgres pool. max is hard-capped by Postgres' own connection limit and by
  // the fact that one process serves all rooms.
  DATABASE_POOL_MAX: parseInt(process.env.DATABASE_POOL_MAX || "25", 10),
  DATABASE_POOL_IDLE_TIMEOUT_MS: parseInt(
    process.env.DATABASE_POOL_IDLE_TIMEOUT_MS || "10000",
    10,
  ),
  // Auth / JWT
  JWT_SECRET: process.env.JWT_SECRET || "",
  // IANA timezone that defines a "day" for the daily-visit streak.
  //
  // The server process and database stay in UTC; only this one boundary
  // converts. Keeping the host in UTC means log timestamps and DB rows are all
  // comparable, and the reset time is a deliberate setting instead of an
  // accident of how the VPS happens to be configured.
  //
  // Europe/Berlin is offset-identical to Europe/Zagreb and Europe/Sarajevo
  // (all CET/CEST), which covers most of the player base.
  DAILY_RESET_TIMEZONE: process.env.DAILY_RESET_TIMEZONE || "Europe/Berlin",
  // Comma-separated account ids allowed into /admin. Empty = no admins.
  // Account ids, not player ids or display names (see parseAdminAccountIds).
  ADMIN_ACCOUNT_IDS: process.env.ADMIN_ACCOUNT_IDS || "",
  OAUTH_GOOGLE_CLIENT_ID: process.env.OAUTH_GOOGLE_CLIENT_ID || "",
  OAUTH_GOOGLE_CLIENT_SECRET: process.env.OAUTH_GOOGLE_CLIENT_SECRET || "",
  OAUTH_GOOGLE_CALLBACK_URL:
    process.env.OAUTH_GOOGLE_CALLBACK_URL ||
    "http://localhost:3000/api/auth/google/callback",
  OAUTH_FRONTEND_REDIRECT_URL:
    process.env.OAUTH_FRONTEND_REDIRECT_URL || "http://localhost:5173",
  REFRESH_TOKEN_EXPIRY_DAYS: parseInt(
    process.env.REFRESH_TOKEN_EXPIRY_DAYS || "90",
    10,
  ),
} as const;
export const AVATAR_UPLOAD_PATH = path.join(SERVER_ROOT, "uploads", "avatars");
if (!fs.existsSync(AVATAR_UPLOAD_PATH)) {
  fs.mkdirSync(AVATAR_UPLOAD_PATH, { recursive: true });
}
/**
 * The subset of ENV that validateEnv inspects. Typed structurally (rather than
 * `typeof ENV`) so tests can pass a plain object literal with overridden fields
 * without fighting the `as const` literal types.
 */
export interface EnvValidationInput {
  NODE_ENV: string;
  PORT: number;
  CORS_ORIGIN: string;
  DATABASE_URL: string;
  TRUST_PROXY_HOPS: number;
  MAX_ROOMS: number;
  MAX_PLAYERS_PER_ROOM: number;
  AI_WORKER_POOL_SIZE: number;
  MAX_SOCKET_CONNECTIONS: number;
  MAX_SOCKET_CONNECTIONS_PER_IP: number;
  JWT_SECRET: string;
  VOICE_CLIP_MAX_SECONDS: number;
  DAILY_RESET_TIMEZONE: string;
}

/**
 * Validate environment configuration.
 *
 * Returns the list of validation errors (empty when valid). The caller decides
 * what to do with them — index.ts logs and exits — which keeps this pure and
 * unit-testable instead of terminating the process from inside the validator.
 */
export function validateEnv(env: EnvValidationInput = ENV): string[] {
  const errors: string[] = [];

  if (env.CORS_ORIGIN === "*") {
    errors.push("CORS_ORIGIN cannot be '*' when credentials are enabled");
  }

  if (
    env.NODE_ENV === "production" &&
    env.CORS_ORIGIN.includes(".trycloudflare.com")
  ) {
    errors.push("CORS_ORIGIN cannot contain .trycloudflare.com in production");
  }

  if (env.NODE_ENV === "production" && !env.DATABASE_URL.includes("sslmode=")) {
    errors.push(
      "DATABASE_URL must include ?sslmode= in production (e.g. sslmode=require)",
    );
  }

  if (env.PORT < 1 || env.PORT > 65535) {
    errors.push("PORT must be between 1 and 65535");
  }
  if (
    !Number.isInteger(env.TRUST_PROXY_HOPS) ||
    env.TRUST_PROXY_HOPS < 0 ||
    env.TRUST_PROXY_HOPS > 10
  ) {
    errors.push(
      "TRUST_PROXY_HOPS must be an integer between 0 and 10 (0 = not behind a proxy; set to the exact number of reverse proxies in front of the server)",
    );
  }

  if (env.MAX_ROOMS < 1) {
    errors.push("MAX_ROOMS must be at least 1");
  }

  if (
    env.MAX_PLAYERS_PER_ROOM < GAME_CONFIG.MIN_PLAYERS ||
    env.MAX_PLAYERS_PER_ROOM > GAME_CONFIG.MAX_PLAYERS
  ) {
    errors.push(
      `MAX_PLAYERS_PER_ROOM must be between ${GAME_CONFIG.MIN_PLAYERS} and ${GAME_CONFIG.MAX_PLAYERS}`,
    );
  }
  if (
    !Number.isInteger(env.AI_WORKER_POOL_SIZE) ||
    env.AI_WORKER_POOL_SIZE < 0
  ) {
    errors.push(
      "AI_WORKER_POOL_SIZE must be a non-negative integer (0 = auto)",
    );
  }
  if (
    !Number.isInteger(env.MAX_SOCKET_CONNECTIONS) ||
    env.MAX_SOCKET_CONNECTIONS < 1
  ) {
    errors.push("MAX_SOCKET_CONNECTIONS must be a positive integer");
  }
  if (
    !Number.isInteger(env.MAX_SOCKET_CONNECTIONS_PER_IP) ||
    env.MAX_SOCKET_CONNECTIONS_PER_IP < 1
  ) {
    errors.push("MAX_SOCKET_CONNECTIONS_PER_IP must be a positive integer");
  }
  if (!env.DATABASE_URL.startsWith("postgresql://")) {
    errors.push("DATABASE_URL must start with 'postgresql://'");
  }
  if (!env.JWT_SECRET) {
    errors.push("JWT_SECRET is required");
  } else if (env.JWT_SECRET.length < 32) {
    errors.push(
      "JWT_SECRET must be at least 32 characters (use: openssl rand -hex 32)",
    );
  }

  if (env.VOICE_CLIP_MAX_SECONDS < 1 || env.VOICE_CLIP_MAX_SECONDS > 30) {
    errors.push("VOICE_CLIP_MAX_SECONDS must be between 1 and 30");
  }

  if (!isValidTimeZone(env.DAILY_RESET_TIMEZONE)) {
    errors.push(
      `DAILY_RESET_TIMEZONE must be an IANA timezone (e.g. Europe/Berlin), got "${env.DAILY_RESET_TIMEZONE}"`,
    );
  }

  return errors;
}

/**
 * Check if we're in production
 */
export function isProduction(): boolean {
  return ENV.NODE_ENV === "production";
}

/**
 * Check if we're in development
 */
export function isDevelopment(): boolean {
  return ENV.NODE_ENV === "development";
}

function resolveLogPath(value: string | undefined): string {
  if (!value) {
    return path.join(SERVER_ROOT, "logs", "app.log");
  }
  if (path.isAbsolute(value)) {
    return value;
  }
  return path.join(SERVER_ROOT, value);
}
