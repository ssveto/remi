// server/src/game/ai-seat-cache.ts
//
// One `AIPlayer` per (room, seat), kept across tasks.
//
// A fresh instance per task threw away the hand-solution cache, the seen-card
// tracking and the opponent model every single turn, then spent the next turn
// rebuilding them from a replayed history. Reusing the seat makes those caches
// real, which is the whole point of having them.
//
// Two things make reuse correct rather than merely faster:
//
//  - the configuration is part of the identity, so changing a bot's tier or its
//    seed rebuilds the instance instead of silently keeping the old behaviour;
//  - opponent actions are replayed exactly once. The server resends its last N
//    actions with every task, so each entry carries a monotonic sequence and
//    only entries past the seat's cursor are folded in.
import {
  AIPlayer,
  AIDifficulty,
  seededRng,
} from "../../../shared/AI/ai-player";
import type { AITaskData } from "./ai-task-data";
import { Card } from "../../../shared/index";

/**
 * Bound on cached seats. A worker is shared by many rooms and each seat holds a
 * few hundred KB of caches; evicting the least recently used one is safe, since
 * the next task for it simply starts cold.
 */
export const MAX_CACHED_SEATS = 24;

export interface Seat {
  ai: AIPlayer;
  /** Newest opponent-action sequence already folded into the model. */
  lastSeq: number;
  difficulty: AIDifficulty;
  randomness: number;
  seed: number;
  usedAt: number;
}

/** Stable seed for a seat, so a room's bots replay identically. */
export function seedFor(task: AITaskData): number {
  if (typeof task.randomSeed === "number") return task.randomSeed;
  const key = `${task.roomId ?? ""}:${task.playerIndex}:${task.difficulty}`;
  return hashSeed(key);
}

export function hashSeed(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function toCard(data: {
  id: string;
  suit: string;
  value: number;
  isFaceUp: boolean;
}): Card {
  return new Card(
    data.suit as Card["suit"],
    data.value,
    data.isFaceUp,
    data.id,
  );
}

export class SeatCache {
  private readonly seats = new Map<string, Seat>();

  constructor(private readonly maxSeats: number = MAX_CACHED_SEATS) {}

  get size(): number {
    return this.seats.size;
  }

  /**
   * The seat's AI, rebuilt when its configuration or the game changed.
   *
   * A fresh instance starts at `lastSeq = 0`, so the next `applyNewActions`
   * folds in the whole available history — exactly what a cold start needs.
   */
  seatFor(task: AITaskData, now: number = Date.now()): Seat {
    const key = this.keyFor(task);
    const seed = seedFor(task);
    let seat = this.seats.get(key);

    if (
      seat &&
      (seat.difficulty !== task.difficulty ||
        seat.randomness !== task.randomness ||
        seat.seed !== seed)
    ) {
      this.seats.delete(key);
      seat = undefined;
    }

    if (!seat) {
      seat = {
        ai: new AIPlayer({
          difficulty: task.difficulty,
          thinkDelay: 0,
          randomness: task.randomness,
          rng: seededRng(seed),
        }),
        lastSeq: 0,
        difficulty: task.difficulty,
        randomness: task.randomness,
        seed,
        usedAt: now,
      };
      this.seats.set(key, seat);
      this.evictIfNeeded();
    }

    seat.usedAt = now;
    return seat;
  }

  /**
   * Fold in opponent actions the seat has not seen yet.
   *
   * The history overlaps between tasks (the server keeps a rolling window), so
   * applying it blindly would count every action again on every turn and
   * inflate the danger model.
   */
  applyNewActions(seat: Seat, task: AITaskData): number {
    const history = task.opponentActionHistory;
    if (!history || history.length === 0) return 0;

    let applied = 0;
    let maxSeq = seat.lastSeq;
    for (const entry of history) {
      const seq = entry.seq ?? 0;
      if (seq <= seat.lastSeq) continue;
      const card = entry.card ? toCard(entry.card) : undefined;
      const melds = entry.melds
        ? entry.melds.map((meld) => meld.map((c) => toCard(c)))
        : undefined;
      seat.ai.updateOpponentModel(entry.actorIndex, entry.action, card, melds);
      applied++;
      if (seq > maxSeq) maxSeq = seq;
    }
    seat.lastSeq = maxSeq;
    return applied;
  }

  /** Drop a room's seats (room deleted, game over). */
  forgetRoom(roomId: string): void {
    for (const key of [...this.seats.keys()]) {
      if (key.startsWith(`${roomId}:`)) this.seats.delete(key);
    }
  }

  private keyFor(task: AITaskData): string {
    return `${task.roomId ?? "room?"}:${task.playerIndex}`;
  }

  private evictIfNeeded(): void {
    while (this.seats.size > this.maxSeats) {
      let oldestKey: string | null = null;
      let oldestAt = Infinity;
      for (const [key, seat] of this.seats) {
        if (seat.usedAt < oldestAt) {
          oldestAt = seat.usedAt;
          oldestKey = key;
        }
      }
      if (oldestKey === null) return;
      this.seats.delete(oldestKey);
    }
  }
}
