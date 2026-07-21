// server/src/setup-server.ts
import express, { RequestHandler } from "express";
import { createServer } from "http";
import { Server } from "socket.io";
import cors from "cors";
import { GameServer } from "./game-server";
import path from "node:path";
import helmet from "helmet";
import proxyaddr from "proxy-addr";
import rateLimit from "express-rate-limit";
import { RateLimiterMemory } from "rate-limiter-memory";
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
  getStatsByPlayerId,
  setChatWheel,
  updateDisplayName,
} from "./db/player.repository";
import cookieParser from "cookie-parser";
import passport from "passport";
import authRoutes from "./auth/routes";
import "./auth/passport";
import { requireAuth } from "./middleware/auth";
import cookie from "cookie";
import { verify, sign } from "./auth/jwt";
import { createError, ErrorCode } from "../../shared/index";
import { sanitizeChatMessage, sanitizePlayerName } from "./utils/sanitize";

export function createGameApp() {
  const app = express();
  if (ENV.TRUST_PROXY) {
    app.set("trust proxy", 1);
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
          ...helmet.contentSecurityPolicy.getDefaultDirectives(),
          "img-src": ["'self'", "data:", "blob:"],
        },
      },
    }),
  );

  const limiter = rateLimit({
    windowMs: ENV.RATE_LIMIT_WINDOW_MS,
    max: ENV.RATE_LIMIT_MAX_REQUESTS,
    message: { error: "Too many requests, please try again later." },
  });
  app.use("/rooms", limiter);

  app.use(express.json({ limit: "100kb" }) as RequestHandler);
  app.use(passport.initialize() as RequestHandler);
  app.use(cookieParser());

  // Custom header CSRF protection for state-changing routes
  app.use("/api", (req: Request, res: Response, next: NextFunction) => {
    if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
      const customHeader = req.headers["x-requested-with"];
      if (!customHeader) {
        res.status(403).json({ error: "CSRF validation failed: Missing custom header" });
        return;
      }
    }
    next();
  });

  app.use("/api", authRoutes);

  const requestLogger = (req: Request, res: Response, next: NextFunction) => {
    const timestamp = new Date().toISOString();
    logger.info(
      { method: req.method, path: req.path, ip: req.ip || req.socket.remoteAddress, timestamp },
      "HTTP request",
    );
    next();
  };
  if (ENV.ENABLE_REQUEST_LOGGING) {
    app.use(requestLogger);
  }

  // Socket.io
  const io = new Server(httpServer, {
    maxHttpBufferSize: 1e5,
    cors: {
      origin: corsOrigin,
      methods: ["GET", "POST"],
      credentials: true,
    },
    pingTimeout: 10000,
    pingInterval: 15000,
  });

  // Socket.io rate limiting + auth
    const ioLimiter = new RateLimiterMemory({ points: 100, duration: 60 });

    // Get Express's trust proxy configuration function
    const trustProxyFn = app.get("trust proxy fn");

    io.use((socket, next) => {
      if (io.engine.clientsCount >= 500) {
        return next(new Error("Server is full — try again later"));
      }

      // Safely parse IP from socket request using Express trust rules
      const clientIp = ENV.TRUST_PROXY
        ? proxyaddr(socket.request, trustProxyFn)
        : socket.handshake.address;
    ioLimiter
      .consume(clientIp)
      .then(() => {
        try {
          const rawCookie = socket.handshake.headers.cookie;
          if (rawCookie) {
            const parsed = cookie.parse(rawCookie);
            const token = parsed.jwt;
            if (token) {
              const payload = verify(token);
              socket.data.accountId = payload.accountId;
              socket.data.playerId = payload.playerId;
            }
          }
        } catch {
          // invalid/expired → guest
        }
        next();
      })
      .catch(() => next(new Error("Too many connections")));
  });

  const gameServer = new GameServer(io, process.env.SKIP_AI_POOL === "true");

  // ── HTTP Routes ──────────────────────────────────────────────

  app.get("/health", (_req: Request, res: Response) => {
    const stats = gameServer.getStats();
    res.json({ status: "ok", timestamp: new Date().toISOString(), ...stats });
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

  app.get(
    "/api/players/by-account/:accountId/matches",
    requireAuth,
    async (req, res) => {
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

  app.patch("/api/players/me/display-name", requireAuth, async (req, res) => {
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
      });
      res.cookie("jwt", token, {
        httpOnly: true,
        sameSite: "lax",
        secure: ENV.NODE_ENV === "production",
        maxAge: 7 * 24 * 60 * 60 * 1000,
      });
      res.json({
        playerId: req.user!.playerId,
        accountId: req.user!.accountId,
        displayName: sanitized,
      });
    } catch (err) {
      logger.error({ err }, "display-name update failed");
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
      messages.length !== 7 ||
      !messages.every((m) => typeof m === "string" && m.length <= 24)
    ) {
      res
        .status(400)
        .json(
          createError(
            ErrorCode.INVALID_INPUT,
            "Must provide exactly 7 strings of ≤24 chars",
          ),
        );
      return;
    }

    // ✅ Sanitize each chat wheel message before storing
    const sanitized = (messages as string[]).map((m) => sanitizeChatMessage(m.trim()));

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
        .json(createError(ErrorCode.INVALID_INPUT, "Metric must be 'wins' or 'elo'"));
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

  // Serve built client
  const clientDist = path.resolve(SERVER_ROOT, "../client/dist");
  app.use(express.static(clientDist));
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
      logger.error(
        { err, reqPath: _req.path, reqMethod: _req.method },
        "Unhandled HTTP error",
      );
      res.status(500).json({ error: "Internal Server Error" });
    },
  );

  return {
    app,
    httpServer,
    io,
    gameServer,
    close: async () => {
      gameServer.shutdown();       // clears all intervals + timers
      io.close();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      await pool.end().catch(() => {});
    },
  };
}
