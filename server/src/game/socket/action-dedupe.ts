// server/src/game/socket/action-dedupe.ts
//
// Gameplay requests carry a `requestId`, which the server echoes in the ack.
// That id now does a second job: replay protection.
//
// A client that loses its socket mid-action keeps the intent and retries it with
// the same id once it reconnects (see the client's NetworkManager). Without a
// dedupe window the retry would be applied twice — a discard played twice is a
// lost card, not a duplicate request. So the server remembers recent outcomes
// and answers a repeat with the original ack instead of running the handler.
//
// Scope is per player (not per socket): the retry arrives on a *new* socket
// after the reconnect.

/** How long an outcome stays replayable. */
export const ACTION_DEDUPE_TTL_MS = 30_000;

/** Upper bound on remembered ids per player, so a client cannot grow memory. */
export const ACTION_DEDUPE_MAX_PER_PLAYER = 32;

export interface RememberedAck {
  /** The ack payload as sent, minus the requestId (re-added on replay). */
  result: Record<string, unknown>;
  at: number;
}

/**
 * Remembers the outcome of recently applied actions so a retried request is
 * answered rather than applied again.
 */
export class ActionDedupe {
  private readonly byPlayer = new Map<string, Map<string, RememberedAck>>();

  constructor(
    private readonly ttlMs: number = ACTION_DEDUPE_TTL_MS,
    private readonly maxPerPlayer: number = ACTION_DEDUPE_MAX_PER_PLAYER,
  ) {}

  /**
   * Look up a previous outcome.
   *
   * @returns the remembered ack, or null when this id has not been seen (or has
   * already expired).
   */
  recall(playerKey: string, requestId: string): RememberedAck | null {
    if (!requestId) return null;
    const entries = this.byPlayer.get(playerKey);
    if (!entries) return null;

    const entry = entries.get(requestId);
    if (!entry) return null;

    if (Date.now() - entry.at > this.ttlMs) {
      entries.delete(requestId);
      return null;
    }

    // Refresh recency: a retry is a strong signal the client is still using it.
    entries.delete(requestId);
    entries.set(requestId, entry);
    return entry;
  }

  /** Record the outcome of an action that was actually applied. */
  remember(
    playerKey: string,
    requestId: string,
    result: Record<string, unknown>,
  ): void {
    if (!requestId) return;

    let entries = this.byPlayer.get(playerKey);
    if (!entries) {
      entries = new Map();
      this.byPlayer.set(playerKey, entries);
    }

    entries.delete(requestId);
    entries.set(requestId, { result, at: Date.now() });

    // Oldest first: Map preserves insertion order, and every remember() moves
    // its entry to the end.
    while (entries.size > this.maxPerPlayer) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      entries.delete(oldest);
    }
  }

  /** Drop a player's history (room left, game over). */
  forget(playerKey: string): void {
    this.byPlayer.delete(playerKey);
  }

  /** Drop expired entries; cheap enough to run opportunistically. */
  prune(now: number = Date.now()): void {
    for (const [playerKey, entries] of this.byPlayer) {
      for (const [requestId, entry] of entries) {
        if (now - entry.at > this.ttlMs) entries.delete(requestId);
      }
      if (entries.size === 0) this.byPlayer.delete(playerKey);
    }
  }

  /** Test/introspection helper. */
  size(): number {
    let total = 0;
    for (const entries of this.byPlayer.values()) total += entries.size;
    return total;
  }
}
