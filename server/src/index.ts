// server/src/index.ts
import express from "express";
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
import { getMatchHistoryByPlayer } from "./db/match.repository";
import { findByAccountId } from "./db/player.repository";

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

app.use(express.json({ limit: "100kb" }));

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
  // Reject if server is at capacity
  if (io.engine.clientsCount >= 500) {
    return next(new Error("Server is full — try again later"));
  }
  const forwarded = socket.handshake.headers["x-forwarded-for"];
  let clientIp = socket.handshake.address;
  if (ENV.TRUST_PROXY && typeof forwarded === "string") {
    const ips = forwarded
      .split(",")
      .map((ip) => ip.trim())
      .filter(Boolean);
    // Right-most = closest to your server (the one your proxy saw)
    clientIp = ips.length > 0 ? ips[ips.length - 1] : socket.handshake.address;
  }
  ioLimiter
    .consume(clientIp)
    .then(() => next())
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

app.get("/players/by-account/:accountId/matches", async (req, res) => {
  try {
    const player = await findByAccountId(req.params.accountId);
    if (!player) return res.status(404).json({ error: "Player not found" });
    const history = await getMatchHistoryByPlayer(player.id);
    res.json({ matches: history });
  } catch (err) {
    logger.error(
      { err, accountId: req.params.accountId },
      "match history fetch failed",
    );
    res.status(500).json({ error: "Internal Server Error" });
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
