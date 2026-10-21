// server/src/game/socket-rate-limiter.ts
//
// Per-event socket rate limiting plus the throttled warn-logging that keeps a
// misbehaving client from flooding the logs. Extracted from game-server.ts so
// the limiter table, throttling windows and reset behaviour live (and are
// tested) in one place.
import { RateLimiterMemory } from "rate-limiter-memory";
import { SocketEvent } from "../../../shared";
import logger from "../utils/logger";

export interface RateLimitConfig {
  points: number;
  duration: number;
}

/**
 * Per-event budgets. Low-frequency room life-cycle events are strict; gameplay
 * moves are generous; high-frequency UI noise (hand reordering) is very loose.
 */
export const SOCKET_RATE_LIMITS: Record<string, RateLimitConfig> = {
  // Lobby / room life-cycle (low-frequency, strict)
  [SocketEvent.CREATE_ROOM]: { points: 5, duration: 600 }, // 5 / 10 min
  [SocketEvent.JOIN_ROOM]: { points: 10, duration: 600 },
  [SocketEvent.REJOIN_ROOM]: { points: 10, duration: 600 },
  [SocketEvent.LEAVE_ROOM]: { points: 10, duration: 600 },
  [SocketEvent.START_GAME]: { points: 5, duration: 600 },
  [SocketEvent.ADD_BOT]: { points: 10, duration: 600 },
  [SocketEvent.REMOVE_BOT]: { points: 10, duration: 600 },
  [SocketEvent.JOIN_LOBBY]: { points: 20, duration: 60 },
  [SocketEvent.LEAVE_LOBBY]: { points: 20, duration: 60 },
  [SocketEvent.GET_ROOMS]: { points: 20, duration: 60 },

  // Gameplay moves (turn-bounded)
  [SocketEvent.DRAW_CARD]: { points: 30, duration: 60 },
  [SocketEvent.DRAW_FROM_DISCARD]: { points: 30, duration: 60 },
  [SocketEvent.TAKE_FINISHING_CARD]: { points: 15, duration: 60 },
  [SocketEvent.DISCARD_CARD]: { points: 30, duration: 60 },
  [SocketEvent.LAY_MELDS]: { points: 40, duration: 60 },
  [SocketEvent.SKIP_MELD]: { points: 15, duration: 60 },
  [SocketEvent.ADD_TO_MELD]: { points: 60, duration: 60 },
  [SocketEvent.UNDO_SPECIAL_DRAW]: { points: 15, duration: 60 },

  // Voice clips — ≤5s Opus uploads
  [SocketEvent.VOICE_CLIP]: { points: 60, duration: 60 },

  // High-frequency UI event — drag-drop reordering is spammy by nature
  [SocketEvent.REORDER_HAND]: { points: 120, duration: 60 },

  // Round-scoped action — once per round
  [SocketEvent.PREDICT_WIN]: { points: 6, duration: 30 },

  // Social
  [SocketEvent.CHAT_MESSAGE]: { points: 100, duration: 60 }, // 5 / 10s

  // Recovery / resync
  [SocketEvent.GET_GAME_STATE]: { points: 30, duration: 60 },
};

/**
 * Events that are only ever emitted by an authenticated, seated player.
 *
 * These key on `playerId` (falling back to the socket id) instead of the IP.
 * Keying them by IP meant every guest behind one NAT — a household, an office,
 * a tournament venue — shared a single bucket, so co-located players throttled
 * each other. Room life-cycle events keep the IP fallback because the player is
 * not known yet and the cap is there to bound pre-auth abuse.
 */
export const PER_PLAYER_EVENTS: ReadonlySet<string> = new Set([
  SocketEvent.DRAW_CARD,
  SocketEvent.DRAW_FROM_DISCARD,
  SocketEvent.TAKE_FINISHING_CARD,
  SocketEvent.DISCARD_CARD,
  SocketEvent.LAY_MELDS,
  SocketEvent.SKIP_MELD,
  SocketEvent.ADD_TO_MELD,
  SocketEvent.UNDO_SPECIAL_DRAW,
  SocketEvent.REORDER_HAND,
  SocketEvent.PREDICT_WIN,
  SocketEvent.CHAT_MESSAGE,
  SocketEvent.VOICE_CLIP,
  SocketEvent.GET_GAME_STATE,
]);

/** Fallback for any event missing from the table — 30/min per key. */
export const DEFAULT_RATE_LIMIT: RateLimitConfig = { points: 30, duration: 60 };

// Rate-limit rejections are throttled per socket so a single misbehaving
// client cannot flood the logs (see the Oct 7 getGameState incident: 8k WARN
// lines from two sockets in 36 minutes).
export const RATE_LIMIT_LOG_INTERVAL_MS = 5000;
// Rejected client moves are throttled per socket too, so a client stuck
// retrying an invalid move is visible without flooding the logs.
export const CLIENT_ERROR_LOG_INTERVAL_MS = 5000;

/** Minimal socket shape needed for keying and logging. */
export interface ThrottledSocket {
  id: string;
  data: { playerId?: string; ip?: string };
}

export class SocketRateLimiter {
  private readonly config: Record<string, RateLimitConfig>;
  private limiters: Map<string, RateLimiterMemory>;
  private defaultLimiter: RateLimiterMemory;
  private readonly lastRejectLogAt = new Map<string, number>();

  constructor(config: Record<string, RateLimitConfig> = SOCKET_RATE_LIMITS) {
    this.config = { ...config };
    this.limiters = new Map();
    for (const [event, cfg] of Object.entries(this.config)) {
      this.limiters.set(event, new RateLimiterMemory(cfg));
    }
    this.defaultLimiter = new RateLimiterMemory(DEFAULT_RATE_LIMIT);
  }

  private limiterFor(event: string): RateLimiterMemory {
    return this.limiters.get(event) ?? this.defaultLimiter;
  }

  /**
   * Consume one point for `event`. Returns false when the budget is exhausted;
   * the rejection is logged at most once per throttle window.
   */
  async consume(event: string, socket: ThrottledSocket): Promise<boolean> {
    const key = this.keyFor(event, socket);
    try {
      await this.limiterFor(event).consume(key);
      return true;
    } catch {
      this.logRejection(event, socket);
      return false;
    }
  }

  /**
   * Bucket key for an event.
   *
   * Per-player events never fall back to the IP: a seated player always has an
   * id, and letting the IP leak into the key would make co-located players
   * share a bucket again.
   */
  keyFor(event: string, socket: ThrottledSocket): string {
    const playerId = socket.data.playerId;
    if (playerId) return playerId;
    if (PER_PLAYER_EVENTS.has(event)) return socket.id;
    return socket.data.ip ?? socket.id;
  }

  /**
   * Log a rate-limit rejection, at most once per socket per throttle window.
   * Rejections never consume limiter points, so an aggressive client can retry
   * indefinitely; without this guard every rejected attempt would emit a WARN.
   */
  logRejection(event: string, socket: ThrottledSocket): void {
    const now = Date.now();
    const last = this.lastRejectLogAt.get(socket.id) ?? 0;
    if (now - last < RATE_LIMIT_LOG_INTERVAL_MS) return;
    this.lastRejectLogAt.set(socket.id, now);
    logger.warn(
      { event, socketId: socket.id, playerId: socket.data.playerId },
      "Rate limit exceeded for event",
    );
  }

  /** Drop per-socket throttle state when the socket disconnects. */
  clearSocket(socketId: string): void {
    this.lastRejectLogAt.delete(socketId);
  }

  /** Rebuild every limiter (used between tests / after config reloads). */
  reset(): void {
    for (const [event, cfg] of Object.entries(this.config)) {
      this.limiters.set(event, new RateLimiterMemory(cfg));
    }
    this.defaultLimiter = new RateLimiterMemory(DEFAULT_RATE_LIMIT);
  }
}

/**
 * Throttles "client move rejected" warnings per socket. Kept separate from the
 * limiter because it fires on handler errors, not on rate-limit rejections.
 */
export class ClientErrorThrottle {
  private readonly lastLogAt = new Map<string, number>();

  log(socket: ThrottledSocket, error: unknown): void {
    const now = Date.now();
    const last = this.lastLogAt.get(socket.id) ?? 0;
    if (now - last < CLIENT_ERROR_LOG_INTERVAL_MS) return;
    this.lastLogAt.set(socket.id, now);
    const err = error as { code?: string; message?: string } | undefined;
    logger.warn(
      {
        socketId: socket.id,
        playerId: socket.data.playerId,
        errorCode: err?.code,
        errorMessage: err?.message,
      },
      "Client move rejected",
    );
  }

  clearSocket(socketId: string): void {
    this.lastLogAt.delete(socketId);
  }
}
