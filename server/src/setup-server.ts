// server/src/setup-server.ts
import express, { RequestHandler } from "express";
import { createServer } from "http";
import { Server, Socket } from "socket.io";
import cors from "cors";
import fs from "node:fs";
import { GameServer } from "./game-server";
import path from "node:path";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import { Request, Response, NextFunction } from "express";
import { ENV, SERVER_ROOT, AVATAR_UPLOAD_PATH } from "./config/env";
import logger from "./utils/logger";
import { pool } from "./db";
import multer from "multer";
import {
  getLeaderboardByWins,
  getMatchHistoryByPlayer,
  getLeaderboardByElo,
} from "./db/match.repository";
import {
  findByAccountId,
  getChatWheel,
  getStatsByPlayerId,
  setChatWheel,
  updateDisplayName,
  getAvatarUrl,
  updateAvatarUrl,
  clearAvatarUrl,
} from "./db/player.repository";
import cookieParser from "cookie-parser";
import passport from "passport";
import authRoutes from "./auth/routes";
import "./auth/passport";
import {
  disconnectExpiredTokenSockets,
  TOKEN_RECHECK_INTERVAL_MS,
} from "./auth/socket-token";
import { requireAuth } from "./middleware/auth";
import { verify, sign } from "./auth/jwt";
import { createError, ErrorCode } from "../../shared/index";
import { sanitizeChatMessage, sanitizePlayerName } from "./utils/sanitize";
import sharp from "sharp";

type AvatarImageType = "jpeg" | "png" | "webp";

function detectImageType(buf: Buffer): AvatarImageType | null {
  if (buf.length < 12) return null;
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpeg";
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  )
    return "png";
  // WebP: "RIFF....WEBP"
  if (
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  )
    return "webp";
  return null;
}

export function createGameApp() {
  const app = express();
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
    message: { error: "Too many requests, please try again later." },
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

  const avatarUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 5 * 1024 * 1024 },
    fileFilter: (_req, file, cb) => {
      const allowed = ["image/jpeg", "image/png", "image/webp"];
      if (allowed.includes(file.mimetype)) {
        cb(null, true);
      } else {
        cb(new Error("Only JPEG, PNG, and WebP images are allowed"));
      }
    },
  });

  // Custom header CSRF protection for state-changing routes. The value is
  // checked, not just presence: a cross-site form cannot set a custom header,
  // and a random value is not enough to pass.
  app.use("/api", (req: Request, res: Response, next: NextFunction) => {
    if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
      const customHeader = req.headers["x-requested-with"];
      if (customHeader !== "XMLHttpRequest") {
        res
          .status(403)
          .json({ error: "CSRF validation failed: missing custom header" });
        return;
      }
    }
    next();
  });

  app.use("/api", authRoutes);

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
      return next(new Error("Server at capacity"));
    }

    // 2. Per-IP connection cap check
    const ip = getSocketIp(socket);
    socket.data.ip = ip;
    const count = ipConnectionCounts.get(ip) ?? 0;
    if (count >= MAX_CONNECTIONS_PER_IP) {
      return next(new Error("Too many connections from this IP"));
    }

    // 3. Authentication & token validation (runs BEFORE incrementing connection counters)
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
        return next(new Error("Invalid or expired token"));
      }
    } else {
      socket.data.accountId = undefined;
      socket.data.isGuest = true;
    }

    // 4. Record successful connection count & register cleanup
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
            () => reject(new Error("database readiness timeout")),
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
      uptimeSeconds: Math.round(process.uptime()),
      memory: process.memoryUsage(),
      aiPool: pool
        ? {
            queued: pool.queueDepth(),
            active: pool.activeCount(),
            idle: pool.idleCount(),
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
      res.status(500).json({ error: "Internal Server Error" });
    }
  });

  const strictLimiter = rateLimit({
    windowMs: 60000,
    max: 10,
    message: { error: "Too many requests, please try again later." },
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
              "Cannot view other players' match history",
            ),
          );
        return;
      }
      try {
        const player = await findByAccountId(req.params.accountId);
        if (!player) {
          res.status(404).json({ error: "Player not found" });
          return;
        }
        const history = await getMatchHistoryByPlayer(player.id);
        res.json({ matches: history });
      } catch (err) {
        logger.error(
          { err, accountId: req.params.accountId },
          "match history fetch failed",
        );
        res.status(500).json({ error: "Internal Server Error" });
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
              "Name must be 2-30 valid characters",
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

  const avatarUploadLimiter = rateLimit({
    windowMs: 10 * 60 * 1000, // 10 minutes
    max: 5, // 5 uploads per IP per window
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many avatar uploads, please try later." },
  });

  app.post(
    "/api/players/me/avatar",
    avatarUploadLimiter,
    requireAuth,
    (req, res) => {
      avatarUpload.single("avatar")(req, res, async (err) => {
        if (err) {
          res
            .status(400)
            .json(createError(ErrorCode.INVALID_INPUT, err.message));
          return;
        }
        if (!req.file) {
          res
            .status(400)
            .json(createError(ErrorCode.INVALID_INPUT, "No file uploaded"));
          return;
        }

        const buffer = req.file.buffer;
        const detected = detectImageType(buffer);
        if (!detected) {
          res
            .status(400)
            .json(createError(ErrorCode.INVALID_INPUT, "Invalid image file"));
          return;
        }

        const playerId = req.user!.playerId;
        const filename = `avatar_${playerId}.webp`; // Step 2 + Step 5: forced extension + canonical format
        const destPath = path.join(AVATAR_UPLOAD_PATH, filename);

        try {
          // Step 6: clean up any previous file with a different extension
          const prevUrl = await getAvatarUrl(playerId);
          if (prevUrl) {
            const prevBasename = path.basename(prevUrl);
            if (prevBasename !== filename) {
              const prevPath = path.join(AVATAR_UPLOAD_PATH, prevBasename);
              try {
                await fs.promises.unlink(prevPath);
              } catch {
                /* already gone */
              }
            }
          }

          // Step 4: decode + validate dimensions + strip metadata + re-encode to WebP 256²
          const image = sharp(buffer, { animated: false });
          const meta = await image.metadata();
          if (!meta.width || !meta.height) {
            res
              .status(400)
              .json(createError(ErrorCode.INVALID_INPUT, "Unreadable image"));
            return;
          }
          if (meta.width > 4096 || meta.height > 4096) {
            // Decompression-bomb guard. The client already produces 256²; allow generous headroom only.
            res
              .status(400)
              .json(
                createError(
                  ErrorCode.INVALID_INPUT,
                  "Image dimensions too large",
                ),
              );
            return;
          }

          const processed = await image
            .resize(256, 256, { fit: "cover", position: "center" })
            .webp({ quality: 82 })
            .toBuffer();

          await fs.promises.writeFile(destPath, processed);
          const avatarUrl = `/uploads/avatars/${filename}?t=${Date.now()}`;
          await updateAvatarUrl(playerId, avatarUrl);

          const token = sign({
            playerId,
            accountId: req.user!.accountId,
            displayName: req.user!.displayName,
            avatarUrl,
          });

          res.json({ avatarUrl, accessToken: token });
          for (const sock of io.sockets.sockets.values()) {
            if (sock.data.playerId === playerId) {
              sock.data.avatarUrl = avatarUrl;
            }
          }
          gameServer.updatePlayerAvatarUrl(playerId, avatarUrl);
        } catch (err) {
          logger.error({ err }, "avatar upload failed");
          res.status(500).json(createError(ErrorCode.INTERNAL_SERVER_ERROR));
        }
      });
    },
  );

  app.delete("/api/players/me/avatar", requireAuth, async (req, res) => {
    try {
      const playerId = req.user!.playerId;

      // Delete file from disk
      const currentUrl = await getAvatarUrl(playerId);
      if (currentUrl) {
        const filename = path.basename(currentUrl);
        const filePath = path.join(AVATAR_UPLOAD_PATH, filename);
        try {
          await fs.promises.unlink(filePath);
        } catch {
          /* file already gone */
        }
      }

      // Clear DB
      await clearAvatarUrl(playerId);

      // Re-sign JWT without avatarUrl
      const token = sign({
        playerId,
        accountId: req.user!.accountId,
        displayName: req.user!.displayName,
      });

      // Update socket data + propagate
      for (const sock of io.sockets.sockets.values()) {
        if (sock.data.playerId === playerId) {
          sock.data.avatarUrl = undefined;
        }
      }
      gameServer.updatePlayerAvatarUrl(playerId, "");

      res.json({ ok: true, accessToken: token });
    } catch (err) {
      logger.error({ err }, "avatar delete failed");
      res.status(500).json(createError(ErrorCode.INTERNAL_SERVER_ERROR));
    }
  });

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
            "Must provide exactly 6 strings of ≤24 chars",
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

  app.get("/api/leaderboard", requireAuth, async (req, res) => {
    const limit = Math.min(Number(req.query.limit) || 50, 100);
    const metric = (req.query.metric as string) || "wins";
    if (metric !== "wins" && metric !== "elo") {
      res
        .status(400)
        .json(
          createError(
            ErrorCode.INVALID_INPUT,
            "Metric must be 'wins' or 'elo'",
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

  // Unmatched API routes should return JSON 404, never the SPA shell.
  app.use("/api", (_req: Request, res: Response) => {
    res.status(404).json({ error: "Not Found" });
  });

  // Serve built client
  const clientDist = path.resolve(SERVER_ROOT, "../client/dist");
  app.use(express.static(clientDist));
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
        error: isServerError ? "Internal Server Error" : "Bad Request",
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
