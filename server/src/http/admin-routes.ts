// server/src/http/admin-routes.ts
//
// Read-only diagnostics API behind `/admin`.
//
// Every route here is gated by `requireAuth` + `requireAdmin`. The response
// shapes are assembled in this file rather than on `GameServer` so the server
// domain keeps exposing plain reads and the HTTP layer owns presentation.
//
// Nothing in this file mutates game state. The only side effect is reading the
// log files off disk, which is bounded in `admin-logs.ts`.
import type { Express, Request, Response } from "express";
import rateLimit from "express-rate-limit";
import { requireAdmin, requireAuth } from "../middleware/auth";
import type { GameServer } from "../game-server";
import {
  LOG_READ_DEFAULTS,
  levelToNumber,
  readLogTail,
  type LogEntry,
} from "./admin-logs";

/** Socket/connection counts, supplied by the compositor that owns them. */
export interface AdminConnectionStats {
  sockets: number;
  uniqueIps: number;
  /** Busiest sources first. Empty outside a running server. */
  topIps: Array<{ ip: string; count: number }>;
}

export interface AdminRouteDeps {
  gameServer: GameServer;
  getConnectionStats: () => AdminConnectionStats;
  /** Configured log file (e.g. `logs/app.log`); used only to locate the directory. */
  logPath: string;
  readLogs?: typeof readLogTail;
}

/** Tighter than the global limiter: this surface is expensive and powerful. */
const ADMIN_RATE_LIMIT = {
  windowMs: 60_000,
  max: 120,
} as const;

export function registerAdminRoutes(app: Express, deps: AdminRouteDeps): void {
  const { gameServer, getConnectionStats, logPath } = deps;
  const readLogs = deps.readLogs ?? readLogTail;

  const limiter = rateLimit({
    windowMs: ADMIN_RATE_LIMIT.windowMs,
    max: ADMIN_RATE_LIMIT.max,
    // The admin panel polls; exceeding this is the caller's problem, not an
    // outage, so keep the response shape JSON like every other route.
    message: { error: "Previše admin zahtjeva, uspori malo." },
  });

  const guard = [limiter, requireAuth, requireAdmin];

  /** Who is asking. Lets the page distinguish "not signed in" from "not admin". */
  app.get("/admin/api/session", ...guard, (req: Request, res: Response) => {
    res.json({
      accountId: req.user!.accountId,
      playerId: req.user!.playerId,
      displayName: req.user!.displayName,
      isAdmin: true,
    });
  });

  app.get("/admin/api/overview", ...guard, (_req: Request, res: Response) => {
    const pool = gameServer.aiWorkerPool;
    const now = Date.now();

    res.json({
      server: {
        nodeVersion: process.version,
        pid: process.pid,
        uptimeSeconds: Math.round(process.uptime()),
        memory: process.memoryUsage(),
        now,
      },
      rooms: gameServer.getStats(),
      connections: getConnectionStats(),
      protocol: gameServer.getProtocolStats(),
      aiPool: pool
        ? {
            queued: pool.queueDepth(),
            active: pool.activeCount(),
            idle: pool.idleCount(),
            timing: pool.timingStats(),
          }
        : null,
      processingRooms: gameServer.getProcessingRoomIds(),
    });
  });

  app.get("/admin/api/rooms", ...guard, (_req: Request, res: Response) => {
    res.json({ rooms: gameServer.getRoomSnapshots() });
  });

  app.get(
    "/admin/api/rooms/:roomId",
    ...guard,
    (req: Request, res: Response) => {
      const room = gameServer.getRoomSnapshot(req.params.roomId);
      if (!room) {
        res.status(404).json({ error: "Soba nije pronađena" });
        return;
      }
      res.json(room);
    },
  );

  app.get("/admin/api/logs", ...guard, (req: Request, res: Response) => {
    const levelParam = readString(req.query.level);
    const q = readString(req.query.q);
    const limitParam = readString(req.query.limit);

    // An unknown level is a client error rather than "no filter": silently
    // showing every level when asked for `warn` would be misleading.
    if (levelParam && levelToNumber(levelParam) === undefined) {
      res.status(400).json({ error: `Unknown level: ${levelParam}` });
      return;
    }

    const limit = parseLimit(limitParam);
    if (limit === null) {
      res.status(400).json({ error: "limit mora biti pozitivan cijeli broj" });
      return;
    }

    const result = readLogs({
      logPath,
      level: levelParam,
      q,
      limit,
    });

    res.json({
      entries: result.entries.map(sanitizeEntry),
      files: result.files,
      truncated: result.truncated,
    });
  });
}

/** Pull a single string out of a query value that Express may have arrayed. */
function readString(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim() !== "") return value.trim();
  return undefined;
}

function parseLimit(raw: string | undefined): number | undefined | null {
  if (raw === undefined) return undefined;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 1) return null;
  return Math.min(Math.floor(parsed), LOG_READ_DEFAULTS.maxLimit);
}

/**
 * Drop anything that should never leave the server.
 *
 * pino already redacts credentials at write time (see `utils/logger.ts`); this
 * is a second pass so a future log line that forgets redaction cannot leak a
 * token through the panel.
 */
const SENSITIVE_KEYS = [
  "password",
  "sessionToken",
  "token",
  "accessToken",
  "refreshToken",
  "authorization",
];

function sanitizeEntry(entry: LogEntry): LogEntry {
  const out: LogEntry = { ...entry };
  for (const key of SENSITIVE_KEYS) {
    if (key in out) out[key] = "[redacted]";
  }
  return out;
}
