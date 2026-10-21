// server/src/game/ai-seat-cache.test.ts
//
// The worker's per-seat AI cache. Two properties matter and are easy to get
// wrong: a changed configuration must rebuild the bot, and overlapping
// opponent-action histories must be applied exactly once.
import { describe, expect, it } from "@jest/globals";
import { AIDifficulty } from "../../../shared/AI/ai-player";
import type { AITaskData, OpponentActionEntry } from "./ai-task-data";
import { SeatCache, seedFor } from "./ai-seat-cache";

function task(overrides: Partial<AITaskData> = {}): AITaskData {
  return {
    taskId: "t1",
    type: "fullTurn",
    roomId: "ROOM1",
    hands: [[]],
    handSizes: [14],
    melds: [[]],
    opened: [false],
    discardPile: [],
    currentPlayer: 0,
    phase: "MELD" as AITaskData["phase"],
    finishingCard: null,
    hasDrawnFinishingCard: false,
    turnNumber: 1,
    numPlayers: 2,
    playerIndex: 1,
    difficulty: AIDifficulty.EXPERT,
    randomness: 0.02,
    drawPileSize: 50,
    ...overrides,
  };
}

const discard = (seq: number): OpponentActionEntry => ({
  seq,
  actorIndex: 0,
  action: "discard",
  card: { id: `c${seq}`, suit: "HEART", value: 5, isFaceUp: true },
});

describe("SeatCache", () => {
  it("reuses the same instance for the same seat", () => {
    const cache = new SeatCache();
    const first = cache.seatFor(task());
    const again = cache.seatFor(task({ taskId: "t2" }));

    expect(again.ai).toBe(first.ai);
    expect(cache.size).toBe(1);
  });

  it("keeps different seats apart", () => {
    const cache = new SeatCache();
    const a = cache.seatFor(task({ playerIndex: 1 }));
    const b = cache.seatFor(task({ playerIndex: 2 }));

    expect(a.ai).not.toBe(b.ai);
    expect(cache.size).toBe(2);
  });

  it("rebuilds the bot when its difficulty changes", () => {
    const cache = new SeatCache();
    const easy = cache.seatFor(
      task({ difficulty: AIDifficulty.EASY, randomness: 0.3 }),
    );

    const hard = cache.seatFor(
      task({ difficulty: AIDifficulty.HARD, randomness: 0.08 }),
    );

    expect(hard.ai).not.toBe(easy.ai);
    expect(hard.difficulty).toBe(AIDifficulty.HARD);
  });

  it("applies overlapping history exactly once", () => {
    const cache = new SeatCache();
    const seat = cache.seatFor(task());

    // The server resends a rolling window, so entry 1 and 2 reappear.
    expect(
      cache.applyNewActions(
        seat,
        task({ opponentActionHistory: [discard(1)] }),
      ),
    ).toBe(1);
    expect(
      cache.applyNewActions(
        seat,
        task({ opponentActionHistory: [discard(1), discard(2)] }),
      ),
    ).toBe(1);
    expect(
      cache.applyNewActions(
        seat,
        task({
          opponentActionHistory: [discard(1), discard(2), discard(3)],
        }),
      ),
    ).toBe(1);

    expect(seat.lastSeq).toBe(3);
  });

  it("replays the whole window for a cold seat", () => {
    const cache = new SeatCache();
    const seat = cache.seatFor(task());

    const applied = cache.applyNewActions(
      seat,
      task({ opponentActionHistory: [discard(1), discard(2), discard(3)] }),
    );

    expect(applied).toBe(3);
    expect(seat.lastSeq).toBe(3);
  });

  it("evicts the least recently used seat past its cap", () => {
    const cache = new SeatCache(2);
    const a = cache.seatFor(task({ roomId: "A" }), 1000);
    cache.seatFor(task({ roomId: "B" }), 2000);
    cache.seatFor(task({ roomId: "C" }), 3000);

    expect(cache.size).toBe(2);
    // Touching A again brings it back in and pushes someone out.
    cache.seatFor(task({ roomId: "A" }), 4000);
    expect(cache.size).toBe(2);
    expect(a.ai).toBeDefined();
  });

  it("forgets a room's seats", () => {
    const cache = new SeatCache();
    cache.seatFor(task({ roomId: "A", playerIndex: 1 }));
    cache.seatFor(task({ roomId: "A", playerIndex: 2 }));
    cache.seatFor(task({ roomId: "B", playerIndex: 1 }));

    cache.forgetRoom("A");

    expect(cache.size).toBe(1);
  });
});

describe("seedFor", () => {
  it("is stable for a seat", () => {
    expect(seedFor(task())).toBe(seedFor(task()));
  });

  it("differs between rooms and seats", () => {
    expect(seedFor(task({ roomId: "A" }))).not.toBe(
      seedFor(task({ roomId: "B" })),
    );
    expect(seedFor(task({ playerIndex: 1 }))).not.toBe(
      seedFor(task({ playerIndex: 2 })),
    );
  });

  it("honours an explicit seed", () => {
    expect(seedFor(task({ randomSeed: 12345 }))).toBe(12345);
  });
});
