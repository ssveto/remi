// server/src/game/protocol-metrics.ts
//
// Counters for the socket protocol, exposed through GET /metrics.
//
// The point is to make the things that used to be invisible observable in
// production: how much state traffic a table actually costs, which rejections
// players are hitting, how often clients resync, and — the canary — how often a
// client's card dictionary drifted far enough that it had to ask for a full
// snapshot. A steady drift rate means the wire encoding has a bug; a spike means
// clients are missing payloads.

export interface BroadcastStat {
  count: number;
  /** JSON bytes of the emitted payload(s). Approximate for binary frames. */
  bytes: number;
}

export interface ProtocolMetricsSnapshot {
  /** Per-event emission count and size, keyed by socket event name. */
  broadcasts: Record<string, BroadcastStat>;
  /** Rejected actions per ErrorCode. */
  ackFailures: Record<string, number>;
  /** getGameState requests per reason. */
  resyncs: Record<string, number>;
  /** Client-reported decode drift (the "ask for a full snapshot" canary). */
  syncRequired: number;
  /** Actions answered from the replay window instead of being applied again. */
  ackReplays: number;
}

export class ProtocolMetrics {
  private readonly broadcasts = new Map<string, BroadcastStat>();
  private readonly ackFailures = new Map<string, number>();
  private readonly resyncs = new Map<string, number>();
  private syncRequired = 0;
  private ackReplays = 0;

  recordBroadcast(event: string, args: ReadonlyArray<unknown>): void {
    const stat = this.broadcasts.get(event) ?? { count: 0, bytes: 0 };
    stat.count += 1;
    stat.bytes += measure(args);
    this.broadcasts.set(event, stat);
  }

  recordAckFailure(code: string): void {
    this.ackFailures.set(code, (this.ackFailures.get(code) ?? 0) + 1);
  }

  /**
   * Count a `getGameState` request and why the client asked.
   *
   * `decode-drift` is the interesting one: the client's card dictionary no
   * longer matched the server's, which means a payload was missed or the wire
   * encoding regressed.
   */
  recordResync(reason: string): void {
    this.resyncs.set(reason, (this.resyncs.get(reason) ?? 0) + 1);
    if (reason === "decode-drift") this.syncRequired += 1;
  }

  recordAckReplay(): void {
    this.ackReplays += 1;
  }

  /** Cumulative counters; monotonic for the life of the process. */
  snapshot(): ProtocolMetricsSnapshot {
    return {
      broadcasts: Object.fromEntries(this.broadcasts),
      ackFailures: Object.fromEntries(this.ackFailures),
      resyncs: Object.fromEntries(this.resyncs),
      syncRequired: this.syncRequired,
      ackReplays: this.ackReplays,
    };
  }
}

/**
 * Approximate serialized size of an emit's arguments.
 *
 * Binary frames (voice clips) are measured by byte length rather than being
 * stringified. A payload that cannot be serialized contributes 0 rather than
 * throwing inside the emit path.
 */
function measure(args: ReadonlyArray<unknown>): number {
  let total = 0;
  for (const arg of args) {
    if (arg instanceof ArrayBuffer) {
      total += arg.byteLength;
      continue;
    }
    if (ArrayBuffer.isView(arg)) {
      total += arg.byteLength;
      continue;
    }
    try {
      total += Buffer.byteLength(JSON.stringify(arg) ?? "");
    } catch {
      // Circular or otherwise unserializable; leave it out of the size count.
    }
  }
  return total;
}
