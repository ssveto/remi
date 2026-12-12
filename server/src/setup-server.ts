// server/src/setup-server.ts
import express, { RequestHandler } from "express";
import { createServer } from "http";
import { Server, Socket } from "socket.io";
import cors from "cors";
import compression from "compression";
import { GameServer } from "./game-server";
import path from "node:path";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import { Request, Response, NextFunction } from "express";
import { ENV, SERVER_ROOT } from "./config/env";
import logger from "./utils/logger";
import { pool } from "./db";
import {
  getLeaderboardByWins,
  getMatchHistoryByPlayer,
  getLeaderboardByElo,
} from "./db/match.repository";
import {
  findByAccountId,
  getChatWheel,
  getPreferences,
  getStatsByPlayerId,
  setChatWheel,
  setPreferences,
  updateDisplayName,
} from "./db/player.repository";
import cookieParser from "cookie-parser";
import passport from "passport";
import authRoutes from "./auth/routes";
import devAuthRoutes from "./auth/dev-routes";
import "./auth/passport";
import {
  disconnectExpiredTokenSockets,
  TOKEN_RECHECK_INTERVAL_MS,
} from "./auth/socket-token";
import { requireAuth } from "./middleware/auth";
import { verify, sign } from "./auth/jwt";
import {
  createError,
  ErrorCode,
  PROTOCOL_VERSION,
  PROTOCOL_MISMATCH_PREFIX,
} from "../../shared/index";
import { sanitizeChatMessage, sanitizePlayerName } from "./utils/sanitize";
import {
  servePrecompressed,
  setClientCacheHeaders,
} from "./http/static-assets";
import { registerAvatarRoutes } from "./http/avatar-upload";
import { registerAdminRoutes } from "./http/admin-routes";
import { recordVisit } from "./db/streak.repository";

export function createGameApp() {
  const app = express();
  // Compress every response (API JSON, built JS/CSS and the SPA shell). The
  // default `compressible` filter skips already-compressed media (PNG, woff2,
  // m4a), so the card atlas and fonts are passed through untouched.
  app.use(compression() as RequestHandler);
  // Number = exact count of trusted reverse proxies in front of us.
  // Express then takes the Nth-from-right of X-Forwarded-For, which a client
  // cannot inject past. 0 (default) = not behind a proxy; req.ip falls back
  // to socket.remoteAddress and XFF is ignored.
  if (ENV.TRUST_PROXY_HOPS > 0) {
    app.set("trust proxy", ENV.TRUST_PROXY_HOPS);
  }
  const httpServer = createServer(app);

  const allowedOrigins = ENV.CORS_ORIGIN.split(",").map((s) => s.trim());
  const corsOrigin =
    allowedOrigins.length === 1 ? allowedOrigins[0] : allowedOrigins;

  app.use(cors({ origin: corsOrigin, credentials: true }));

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          "default-src": ["'self'"],
          // Avatars are locally re-encoded WebP; no need for any https: host.
          "img-src": ["'self'", "data:", "blob:"],
          "media-src": ["'self'", "blob:"],
          "connect-src": ["'self'", "wss:"],
          "script-src": ["'self'"],
          "style-src": ["'self'", "'unsafe-inline'"],
          "frame-ancestors": ["'none'"],
          "base-uri": ["'self'"],
          "form-action": ["'self'"],
          "object-src": ["'none'"],
        },
      },
    }),
  );

  const limiter = rateLimit({
    windowMs: ENV.RATE_LIMIT_WINDOW_MS,
    max: ENV.RATE_LIMIT_MAX_REQUESTS,
    message: { error: "Previše zahtjeva, pokušaj ponovo kasnije." },
    // Tests hit many routes in quick succession from one address; keep them
    // from tripping the shared limiter.
    skip: () => ENV.NODE_ENV === "test",
  });
  app.use("/rooms", limiter);
  app.use("/health", limiter);
  app.use("/ready", limiter);
  app.use("/metrics", limiter);
  // Applied before authRoutes so every authenticated /api endpoint is throttled,
  // not just the handful that carry their own stricter limiters.
  app.use("/api", limiter);

  app.use(express.json({ limit: "100kb" }) as RequestHandler);
  app.use(passport.initialize() as RequestHandler);
  app.use(cookieParser());

  // Custom header CSRF protection for state-changing routes. The value is
  // checked, not just presence: a cross-site form cannot set a custom header,
  // and a random value is not enough to pass.
  app.use("/api", (req: Request, res: Response, next: NextFunction) => {
    if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
      const customHeader = req.headers["x-requested-with"];
      if (customHeader !== "XMLHttpRequest") {
        res.status(403).json({
          error: "CSRF provjera nije uspjela: nedostaje prilagođeno zaglavlje",
        });
        return;
      }
    }
    next();
  });

  app.use("/api", authRoutes);
  // Development-only passwordless login. The router itself refuses to act
  // unless DEV_AUTH_ENABLED is set and NODE_ENV !== production.
  app.use("/api", devAuthRoutes);

  const requestLogger = (req: Request, res: Response, next: NextFunction) => {
    const timestamp = new Date().toISOString();
    logger.info(
      {
        method: req.method,
        path: req.path,
        ip: req.ip || req.socket.remoteAddress,
        timestamp,
      },
      "HTTP request",
    );
    next();
  };
  if (ENV.ENABLE_REQUEST_LOGGING) {
    app.use(requestLogger);
  }

  // Socket.io
  const io = new Server(httpServer, {
    maxHttpBufferSize: 5e5,
    cors: {
      origin: corsOrigin,
      methods: ["GET", "POST"],
      credentials: true,
    },
    pingTimeout: 10000,
    pingInterval: 15000,
    // Game-state payloads grow with melds on the table, so compress anything
    // above a small threshold. Socket.IO frames are already binary/text-framed;
    // permessage-deflate pays off once a broadcast carries several melds.
    perMessageDeflate: {
      threshold: 1024,
    },
  });

  // Socket connection tracking & rate-limiting helpers
  const MAX_CONNECTIONS = ENV.MAX_SOCKET_CONNECTIONS;
  const MAX_CONNECTIONS_PER_IP = ENV.MAX_SOCKET_CONNECTIONS_PER_IP;
  const ipConnectionCounts = new Map<string, number>();

  /**
   * Helper to safely extract client IP respecting trusted reverse proxy hops
   */
  function getSocketIp(socket: Socket): string {
    if (ENV.TRUST_PROXY_HOPS > 0) {
      const xff = socket.request.headers["x-forwarded-for"];
      if (typeof xff === "string") {
        const ips = xff.split(",").map((s: string) => s.trim());
        const index = ips.length - ENV.TRUST_PROXY_HOPS;
        if (index >= 0) return ips[index];
      }
    }
    return socket.handshake.address || "unknown";
  }

  io.use((socket, next) => {
    // 1. Global capacity check
    if (io.engine.clientsCount >= MAX_CONNECTIONS) {
      return next(new Error("Server je pun"));
    }

    // 2. Per-IP connection cap check
    const ip = getSocketIp(socket);
    socket.data.ip = ip;
    const count = ipConnectionCounts.get(ip) ?? 0;
    if (count >= MAX_CONNECTIONS_PER_IP) {
      return next(new Error("Previše veza sa ove IP adrese"));
    }

    // 3. Protocol revision check. Assets are ETag-cached, so an old bundle can
    // keep running against a new server after a deploy; reject it here with a
    // message the client turns into "reload", instead of letting it fail later
    // on a field that changed shape.
    const clientProtocol = socket.handshake.auth?.protocolVersion;
    if (clientProtocol !== PROTOCOL_VERSION) {
      logger.warn(
        {
          socketId: socket.id,
          clientProtocol,
          serverProtocol: PROTOCOL_VERSION,
        },
        "Rejected socket with mismatched protocol version",
      );
      return next(new Error(`${PROTOCOL_MISMATCH_PREFIX}:${PROTOCOL_VERSION}`));
    }

    // 4. Authentication & token validation (runs BEFORE incrementing connection counters)
    const token = socket.handshake.auth?.token as string | undefined;
    if (token) {
      try {
        const payload = verify(token) as ReturnType<typeof verify> & {
          exp?: number;
        };
        socket.data.accountId = payload.accountId;
        socket.data.playerId = payload.playerId;
        socket.data.avatarUrl = payload.avatarUrl;
        socket.data.isGuest = false;
        // Remember when the token expires so the periodic re-validation sweep
        // can drop this socket once it goes stale.
        socket.data.tokenExp = payload.exp;
      } catch {
        // Explicitly reject invalid tokens to avoid silent guest downgrades
        return next(new Error("Nevažeći ili istekli token"));
      }
    } else {
      socket.data.accountId = undefined;
      socket.data.isGuest = true;
    }

    // 5. Record successful connection count & register cleanup
    ipConnectionCounts.set(ip, count + 1);

    socket.on("disconnect", () => {
      const c = ipConnectionCounts.get(ip) ?? 0;
      if (c <= 1) {
        ipConnectionCounts.delete(ip);
      } else {
        ipConnectionCounts.set(ip, c - 1);
      }
    });

    next();
  });

  const gameServer = new GameServer(io, process.env.SKIP_AI_POOL === "true");

  // Re-validate access tokens after the handshake. A socket whose JWT expired
  // mid-session is dropped; the client refreshes the token in its auth callback
  // and socket.io reconnects. Guests (no tokenExp) are never swept.
  const tokenRecheckTimer = setInterval(() => {
    const dropped = disconnectExpiredTokenSockets(io.sockets.sockets.values());
    if (dropped > 0) {
      logger.info(
        { dropped },
        "Disconnected sockets with expired access tokens",
      );
    }
  }, TOKEN_RECHECK_INTERVAL_MS);
  tokenRecheckTimer.unref?.();

  // ── HTTP Routes ──────────────────────────────────────────────

  app.get("/health", (_req: Request, res: Response) => {
    const stats = gameServer.getStats();
    res.json({ status: "ok", timestamp: new Date().toISOString(), ...stats });
  });

  // Readiness probe: unlike /health (liveness) this verifies downstream
  // dependencies, so a load balancer stops routing to an instance whose
  // database is unreachable.
  app.get("/ready", async (_req: Request, res: Response) => {
    const checks: Record<string, "ok" | "error"> = {};
    let ready = true;
    let timeoutId: NodeJS.Timeout | undefined;

    try {
      await Promise.race([
        pool.query("SELECT 1"),
        new Promise((_resolve, reject) => {
          timeoutId = setTimeout(
            () => reject(new Error("isteklo je vrijeme za provjeru baze")),
            2000,
          );
        }),
      ]);
      checks.database = "ok";
    } catch (err) {
      checks.database = "error";
      ready = false;
      logger.warn({ err }, "readiness check failed");
    } finally {
      // Clear the loser of the race so it cannot reject unhandled later.
      if (timeoutId) clearTimeout(timeoutId);
    }

    res.status(ready ? 200 : 503).json({
      status: ready ? "ready" : "degraded",
      checks,
      timestamp: new Date().toISOString(),
    });
  });

  // Lightweight operational metrics for scraping. Not a full Prometheus
  // exposition format, but covers rooms, games and the AI worker queue.
  app.get("/metrics", (_req: Request, res: Response) => {
    const pool = gameServer.aiWorkerPool;
    res.json({
      ...gameServer.getStats(),
      protocol: gameServer.getProtocolStats(),
      uptimeSeconds: Math.round(process.uptime()),
      memory: process.memoryUsage(),
      aiPool: pool
        ? {
            queued: pool.queueDepth(),
            active: pool.activeCount(),
            idle: pool.idleCount(),
            timing: pool.timingStats(),
          }
        : null,
      timestamp: new Date().toISOString(),
    });
  });

  app.get("/rooms", (_req: Request, res: Response) => {
    res.json({ rooms: gameServer.getPublicRooms() });
  });

  app.get("/api/players/me/matches", requireAuth, async (req, res) => {
    try {
      const history = await getMatchHistoryByPlayer(req.user!.playerId);
      res.json({ matches: history });
    } catch (err) {
      logger.error({ err }, "own match history fetch failed");
      res.status(500).json({ error: "Interna greška servera" });
    }
  });

  const strictLimiter = rateLimit({
    windowMs: 60000,
    max: 10,
    message: { error: "Previše zahtjeva, pokušaj ponovo kasnije." },
  });

  app.get(
    "/api/players/by-account/:accountId/matches",
    strictLimiter,
    requireAuth,
    async (req, res) => {
      if (req.params.accountId !== req.user!.accountId) {
        res
          .status(403)
          .json(
            createError(
              ErrorCode.UNAUTHORIZED,
              "Ne možeš vidjeti istoriju mečeva drugih igrača",
            ),
          );
        return;
      }
      try {
        const player = await findByAccountId(req.params.accountId);
        if (!player) {
          res.status(404).json({ error: "Igrač nije pronađen" });
          return;
        }
        const history = await getMatchHistoryByPlayer(player.id);
        res.json({ matches: history });
      } catch (err) {
        logger.error(
          { err, accountId: req.params.accountId },
          "match history fetch failed",
        );
        res.status(500).json({ error: "Interna greška servera" });
      }
    },
  );

  app.patch(
    "/api/players/me/display-name",
    strictLimiter,
    requireAuth,
    async (req, res) => {
      const { displayName } = req.body as { displayName?: string };
      // ✅ 1. Centralized sanitization (Unicode NFC, whitespace collapsing, emoji/control char stripping)
      const sanitized = sanitizePlayerName(displayName ?? "");

      // ✅ 2. Enforce length constraints on the post-sanitized string
      if (!sanitized || sanitized.length < 2 || sanitized.length > 30) {
        res
          .status(400)
          .json(
            createError(
              ErrorCode.INVALID_PLAYER_NAME,
              "Ime mora imati 2–30 važećih znakova",
            ),
          );
        return;
      }
      try {
        await updateDisplayName(req.user!.playerId, sanitized);
        const token = sign({
          playerId: req.user!.playerId,
          accountId: req.user!.accountId,
          displayName: sanitized,
          avatarUrl: req.user!.avatarUrl,
        });
        res.json({
          playerId: req.user!.playerId,
          accountId: req.user!.accountId,
          displayName: sanitized,
          accessToken: token,
          avatarUrl: req.user!.avatarUrl,
        });
      } catch (err) {
        logger.error({ err }, "display-name update failed");
        res.status(500).json(createError(ErrorCode.INTERNAL_SERVER_ERROR));
      }
    },
  );

  registerAvatarRoutes(app, { io, gameServer });

  app.get("/api/players/me/chat-wheel", requireAuth, async (req, res) => {
    try {
      const messages = await getChatWheel(req.user!.playerId);
      res.json({ messages });
    } catch (err) {
      logger.error({ err }, "chat-wheel fetch failed");
      res.status(500).json(createError(ErrorCode.INTERNAL_SERVER_ERROR));
    }
  });

  app.put("/api/players/me/chat-wheel", requireAuth, async (req, res) => {
    const { messages } = req.body as { messages?: unknown };

    if (
      !Array.isArray(messages) ||
      messages.length !== 6 ||
      !messages.every((m) => typeof m === "string" && m.length <= 24)
    ) {
      res
        .status(400)
        .json(
          createError(
            ErrorCode.INVALID_INPUT,
            "Moraš poslati tačno 6 poruka od najviše 24 znaka",
          ),
        );
      return;
    }

    // ✅ Sanitize each chat wheel message before storing
    const sanitized = (messages as string[]).map((m) =>
      sanitizeChatMessage(m.trim()),
    );

    try {
      await setChatWheel(req.user!.playerId, sanitized);
      res.json({ messages: sanitized });
    } catch (err) {
      logger.error({ err }, "chat-wheel save failed");
      res.status(500).json(createError(ErrorCode.INTERNAL_SERVER_ERROR));
    }
  });

  app.get("/api/players/me/preferences", requireAuth, async (req, res) => {
    try {
      res.json(await getPreferences(req.user!.playerId));
    } catch (err) {
      logger.error({ err }, "preferences fetch failed");
      res.status(500).json(createError(ErrorCode.INTERNAL_SERVER_ERROR));
    }
  });

  app.put("/api/players/me/preferences", requireAuth, async (req, res) => {
    const { themeId, cardDeckId, cardBackId } = req.body as {
      themeId?: unknown;
      cardDeckId?: unknown;
      cardBackId?: unknown;
    };

    // Ids are opaque slugs owned by the client's theme/deck registries. The
    // server deliberately does not keep a copy of those lists — a theme added
    // client-side would then need a server deploy. It validates the shape and
    // stores the string; the client ignores an id it does not recognise and
    // falls back, so a stale value can never break boot.
    const slug = /^[a-z0-9][a-z0-9-]{0,39}$/;

    const valid = (v: unknown): v is string | null | undefined =>
      v === undefined || v === null || (typeof v === "string" && slug.test(v));

    if (!valid(themeId) || !valid(cardDeckId) || !valid(cardBackId)) {
      res
        .status(400)
        .json(
          createError(
            ErrorCode.INVALID_INPUT,
            "themeId, cardDeckId i cardBackId moraju biti slugovi od 1 do 40 znakova",
          ),
        );
      return;
    }

    try {
      // A partial update keeps the field the caller did not mention.
      const current = await getPreferences(req.user!.playerId);
      const next = {
        themeId: themeId === undefined ? current.themeId : themeId,
        cardDeckId: cardDeckId === undefined ? current.cardDeckId : cardDeckId,
        cardBackId: cardBackId === undefined ? current.cardBackId : cardBackId,
      };
      await setPreferences(req.user!.playerId, next);
      res.json(next);
    } catch (err) {
      logger.error({ err }, "preferences save failed");
      res.status(500).json(createError(ErrorCode.INTERNAL_SERVER_ERROR));
    }
  });

  app.get("/api/leaderboard", requireAuth, async (req, res) => {
    const limit = Math.min(Number(req.query.limit) || 50, 100);
    const metric = (req.query.metric as string) || "wins";
    if (metric !== "wins" && metric !== "elo") {
      res
        .status(400)
        .json(
          createError(
            ErrorCode.INVALID_INPUT,
            "Metrika mora biti 'wins' ili 'elo'",
          ),
        );
      return;
    }
    try {
      const entries =
        metric === "elo"
          ? await getLeaderboardByElo(limit)
          : await getLeaderboardByWins(limit);
      res.json({ entries, metric });
    } catch (err) {
      logger.error({ err }, "leaderboard fetch failed");
      res.status(500).json(createError(ErrorCode.INTERNAL_SERVER_ERROR));
    }
  });

  app.get("/api/players/me/stats", requireAuth, async (req, res) => {
    try {
      const stats = await getStatsByPlayerId(req.user!.playerId);
      res.json(stats);
    } catch (err) {
      logger.error({ err }, "stats fetch failed");
      res.status(500).json(createError(ErrorCode.INTERNAL_SERVER_ERROR));
    }
  });

  /**
   * Count today's visit and return the streak.
   *
   * Idempotent per day: repeat calls (a refresh, a second tab, another device)
   * return the current streak without advancing it. Guests have no player row,
   * so `requireAuth` keeps them out and the client simply shows no badge.
   */
  app.post("/api/players/me/visit", requireAuth, async (req, res) => {
    try {
      const result = await recordVisit(req.user!.playerId);
      if (!result) {
        res
          .status(404)
          .json(createError(ErrorCode.PLAYER_NOT_FOUND, "Igrač nije pronađen"));
        return;
      }
      res.json(result);
    } catch (err) {
      logger.error({ err }, "visit record failed");
      res.status(500).json(createError(ErrorCode.INTERNAL_SERVER_ERROR));
    }
  });

  // Unmatched API routes should return JSON 404, never the SPA shell.
  app.use("/api", (_req: Request, res: Response) => {
    res.status(404).json({ error: "Nije pronađeno" });
  });

  // ── Admin diagnostics ───────────────────────────────────────────────────
  // Read-only and behind `requireAuth + requireAdmin`. Deliberately not under
  // `/api` (hard-404'd just above) and registered before the SPA catch-all so
  // `/admin` is not swallowed by it.
  registerAdminRoutes(app, {
    gameServer,
    // `ipConnectionCounts` lives in this closure (see the socket connection
    // gate above), so hand the routes a getter rather than moving the state.
    getConnectionStats: () => {
      const topIps = Array.from(ipConnectionCounts.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .map(([ip, count]) => ({ ip, count }));
      return {
        sockets: io.sockets.sockets.size,
        uniqueIps: ipConnectionCounts.size,
        topIps,
      };
    },
    logPath: ENV.LOG_FILE_PATH,
  });

  const adminDir = path.resolve(SERVER_ROOT, "admin");
  app.get("/admin", (_req: Request, res: Response) => {
    res.sendFile(path.join(adminDir, "index.html"));
  });
  app.use(
    "/admin",
    express.static(adminDir, {
      setHeaders: (res) => {
        // An internal tool: keep it out of any index and out of caches.
        res.setHeader("X-Robots-Tag", "noindex, nofollow");
        res.setHeader("Cache-Control", "no-cache");
      },
    }),
  );

  // Serve built client
  const clientDist = path.resolve(SERVER_ROOT, "../client/dist");
  // `npm run build` writes .br/.gz siblings next to each text asset
  // (scripts/precompress-dist.mjs). Serving those means Brotli-11 quality with
  // no per-request CPU — the middleware falls through when a sibling is absent.
  app.use(servePrecompressed(clientDist));
  app.use(
    express.static(clientDist, {
      setHeaders: (res, filePath) => setClientCacheHeaders(res, filePath),
    }),
  );
  app.use(
    "/uploads",
    express.static(path.resolve(SERVER_ROOT, "uploads"), {
      setHeaders: (res, filePath) => {
        const ext = path.extname(filePath).toLowerCase();
        const ct =
          ext === ".webp"
            ? "image/webp"
            : ext === ".png"
              ? "image/png"
              : ext === ".jpg" || ext === ".jpeg"
                ? "image/jpeg"
                : ext === ".gif"
                  ? "image/gif"
                  : "application/octet-stream";
        res.setHeader("Content-Type", ct);
        res.setHeader("Content-Disposition", "inline");
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Cache-Control", "public, max-age=86400");
      },
    }),
  );

  // SPA fallback for non-API GETs only.
  app.get("*", (_req, res) => {
    res.sendFile(path.join(clientDist, "index.html"));
  });

  // Centralized error handler
  app.use(
    (
      err: Error,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      // Honour the status the error carries. Malformed URLs (e.g. the
      // `/..%c0%af….env` path-traversal probes) throw a URIError with
      // statusCode 400 — that is client noise, not an unhandled server fault.
      const errWithStatus = err as Error & {
        status?: number;
        statusCode?: number;
      };
      const rawStatus = errWithStatus.status ?? errWithStatus.statusCode ?? 500;
      const status = rawStatus >= 400 && rawStatus <= 599 ? rawStatus : 500;
      const isServerError = status >= 500;

      const logPayload = {
        err,
        reqPath: _req.path,
        reqMethod: _req.method,
        status,
      };
      if (isServerError) {
        logger.error(logPayload, "Unhandled HTTP error");
      } else {
        logger.warn(logPayload, "Unhandled HTTP error");
      }

      res.status(status).json({
        error: isServerError ? "Interna greška servera" : "Nevažeći zahtjev",
      });
    },
  );

  return {
    app,
    httpServer,
    io,
    gameServer,
    close: async () => {
      gameServer.shutdown(); // clears all intervals + timers
      clearInterval(tokenRecheckTimer);
      io.close();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      await pool.end().catch(() => {});
    },
  };
}
