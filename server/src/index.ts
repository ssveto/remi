// server/src/index.ts
import express, { RequestHandler } from "express";
import { createServer } from "http";
import { Server } from "socket.io";
import cors from "cors";
import { GameServer } from "./game-server";
import path from "node:path";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import { RateLimiterMemory } from "rate-limiter-memory";
import { Request, Response, NextFunction } from "express";
import "./config/env";
import { ENV, SERVER_ROOT, validateEnv } from "./config/env";
import logger from "./utils/logger";
import { cleanupOldLogs } from "./utils/cleanup-logs";
import { pool } from "./db";
import { getLeaderboardByWins, getMatchHistoryByPlayer, getLeaderboardByElo } from "./db/match.repository";
import { findByAccountId, getChatWheel, getStatsByPlayerId, setChatWheel, updateDisplayName } from "./db/player.repository";
import cookieParser from "cookie-parser";
import passport from "passport";
import authRoutes from "./auth/routes";
import "./auth/passport";
import { requireAuth } from "./middleware/auth";
import cookie from "cookie";
import { verify, sign } from "./auth/jwt";
import { createError, ErrorCode } from "../../shared/index";

validateEnv();

// Global error handling — log before exit so process manager has a trail
process.on("uncaughtException", (err) => {
  logger.error({ err }, "uncaughtException — exiting");
  process.exit(1);
});
process.on("unhandledRejection", (reason) => {
  logger.error({ reason }, "unhandledRejection — exiting");
  process.exit(1);
});

// Constants

const SHUTDOWN_TIMEOUT_MS = 1000;

const app = express();
if (ENV.TRUST_PROXY) {
  app.set("trust proxy", 1);
}
const httpServer = createServer(app);

const allowedOrigins = ENV.CORS_ORIGIN.split(",").map((s) => s.trim());
const corsOrigin =
  allowedOrigins.length === 1 ? allowedOrigins[0] : allowedOrigins;

// Configure CORS
app.use(
  cors({
    origin: corsOrigin,
    credentials: true,
  }),
);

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
app.use(cookieParser());          // ← NO secret param
app.use("/api", authRoutes);

const requestLogger = (req: Request, res: Response, next: NextFunction) => {
  const timestamp = new Date().toISOString();
  const method = req.method;
  const path = req.path;
  const ip = req.ip || req.socket.remoteAddress;
  logger.info({ method, path, ip, timestamp }, "HTTP request");
  next();
};

// Added in middleware chain:
if (ENV.ENABLE_REQUEST_LOGGING) {
  app.use(requestLogger);
}
// Initialize Socket.io with CORS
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

// Socket.io rate limiting
const ioLimiter = new RateLimiterMemory({
  points: 100, // max points per window
  duration: 60, // per 60 seconds
});

io.use((socket, next) => {
  if (io.engine.clientsCount >= 500) {
    return next(new Error("Server is full — try again later"));
  }
  const forwarded = socket.handshake.headers["x-forwarded-for"];
  let clientIp = socket.handshake.address;
  if (ENV.TRUST_PROXY && typeof forwarded === "string") {
    const ips = forwarded.split(",").map((ip) => ip.trim()).filter(Boolean);
    clientIp = ips.length > 0 ? ips[ips.length - 1] : socket.handshake.address;
  }
  ioLimiter
    .consume(clientIp)
    .then(() => {
      // Auth: parse JWT from cookie (optional — guests allowed).
      // MUST be inside the .then() — anything after the chain swallows next().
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
        // invalid/expired → guest, leave socket.data.accountId undefined
      }
      next();
    })
    .catch(() => {
      next(new Error("Too many connections"));
    });
});

// Initialize game server
const gameServer = new GameServer(io);

// Health check endpoint
app.get("/health", (req: Request, res: Response) => {
  const stats = gameServer.getStats();
  res.json({
    status: "ok",
    timestamp: new Date().toISOString(),
    ...stats,
  });
});

// Room list endpoint
app.get("/rooms", (req: Request, res: Response) => {
  const rooms = gameServer.getPublicRooms();
  res.json({ rooms });
});

// Authed: player's own match history (JWT-derived)
app.get("/api/players/me/matches", requireAuth, async (req, res) => {
  try {
    const history = await getMatchHistoryByPlayer(req.user!.playerId);
    res.json({ matches: history });
  } catch (err) {
    logger.error({ err }, "own match history fetch failed");
    res.status(500).json({ error: "Internal Server Error" });
  }
});

// Authed: another account's match history by accountId path param
app.get("/api/players/by-account/:accountId/matches", requireAuth, async (req, res) => {
  try {
    const player = await findByAccountId(req.params.accountId);
    if (!player) return res.status(404).json({ error: "Player not found" });
    const history = await getMatchHistoryByPlayer(player.id);
    res.json({ matches: history });
  } catch (err) {
    logger.error({ err, accountId: req.params.accountId }, "match history fetch failed");
    res.status(500).json({ error: "Internal Server Error" });
  }
});

app.patch("/api/players/me/display-name", requireAuth, async (req, res) => {
  const { displayName } = req.body as { displayName?: string };
  const trimmed = displayName?.trim();
  if (!trimmed || trimmed.length < 2 || trimmed.length > 30) {
    res.status(400).json(createError(ErrorCode.INVALID_PLAYER_NAME, "Name must be 2-30 characters"));
    return;
  }
  const NAME_SANITY_REGEX = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Extended_Pictographic}]/u;
  if (NAME_SANITY_REGEX.test(trimmed)) {
    res.status(400).json(createError(ErrorCode.INVALID_PLAYER_NAME, "Names can't include emoji or special symbols"));
    return;
  }
  try {
    await updateDisplayName(req.user!.playerId, trimmed);
    const token = sign({ playerId: req.user!.playerId, accountId: req.user!.accountId, displayName: trimmed });
    res.cookie("jwt", token, {
      httpOnly: true, sameSite: "lax", secure: ENV.NODE_ENV === "production",
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });
    res.json({ playerId: req.user!.playerId, accountId: req.user!.accountId, displayName: trimmed });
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
  if (!Array.isArray(messages) || messages.length !== 7 || !messages.every((m) => typeof m === "string" && m.length <= 24)) {
    res.status(400).json(createError(ErrorCode.INVALID_INPUT, "Must provide exactly 7 strings of ≤24 chars"));
    return;
  }
  try {
    await setChatWheel(req.user!.playerId, messages as string[]);
    res.json({ messages });
  } catch (err) {
    logger.error({ err }, "chat-wheel save failed");
    res.status(500).json(createError(ErrorCode.INTERNAL_SERVER_ERROR));
  }
});


app.get("/api/leaderboard", requireAuth, async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 50, 100);
  const metric = (req.query.metric as string) || "wins";
  if (metric !== "wins" && metric !== "elo") {
      res.status(400).json(createError(ErrorCode.INVALID_INPUT, "Metric must be 'wins' or 'elo'"));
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

// Serve built client (same-origin for Socket.io)
const clientDist = path.resolve(SERVER_ROOT, "../client/dist");
app.use(express.static(clientDist));
// SPA fallback — /lobby, /game etc. all serve index.html
app.get("*", (req, res) => {
  res.sendFile(path.join(clientDist, "index.html"));
});

// Centralized error handling middleware
app.use(
  (
    err: Error,
    req: express.Request,
    res: express.Response,
    next: express.NextFunction,
  ) => {
    logger.error(
      { err, reqPath: req.path, reqMethod: req.method },
      "Unhandled HTTP error",
    );
    res.status(500).json({ error: "Internal Server Error" });
  },
);

// Start server
const PORT = ENV.PORT;
httpServer.listen(PORT, "127.0.0.1", () => {
  logger.info(
    { port: PORT, corsOrigin, nodeEnv: process.env.NODE_ENV },
    "🎮 Remi Game Server started",
  );
  // Initial cleanup
  cleanupOldLogs();
  // Repeat daily
  setInterval(cleanupOldLogs, 24 * 60 * 60 * 1000);
});

const gracefulShutdown = async (signal: string) => {
  logger.warn({ signal }, "Graceful shutdown initiated");

  const forceExit = setTimeout(() => {
    logger.error("Shutdown timed out — forcing exit");
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);

  try {
    await Promise.all([
      new Promise<void>((resolve) => {
        httpServer.close(() => resolve());
        setTimeout(() => resolve(), SHUTDOWN_TIMEOUT_MS);
      }),
      pool.end().catch(() => {}),
    ]);
  } catch {
    // ignore
  }

  clearTimeout(forceExit);

  if (gameServer?.shutdown) {
    gameServer.shutdown();
  }

  logger.info("Cleanup complete, exiting process");
  process.exit(0);
};

process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));
