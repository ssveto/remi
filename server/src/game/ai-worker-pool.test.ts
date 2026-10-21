import { AIWorkerPool } from "./ai-worker-pool";
import type { AITaskData, AIWorkerResult } from "./ai-task-data";
import { AIDifficulty } from "../../../shared/AI/ai-player";

// Define the mock class INSIDE the factory, then export it. Hoist-safe.
jest.mock("node:worker_threads", () => {
  type Handler = (...args: any[]) => void;
  class FakeWorker {
    static last: FakeWorker;
    static all: FakeWorker[] = [];
    postMessage = jest.fn();
    terminate = jest.fn().mockResolvedValue(undefined);
    removeAllListeners = jest.fn();
    handlers: Record<string, Handler> = {};
    constructor(_file?: string, _opts?: any) {
      FakeWorker.last = this;
      FakeWorker.all.push(this);
    }
    on(event: string, cb: Handler) {
      this.handlers[event] = cb;
    }
    emit(event: string, ...args: any[]) {
      this.handlers[event]?.(...args);
    }
  }
  return { Worker: FakeWorker };
});

// Pull the mocked Worker class back out:
const FakeWorker = require("node:worker_threads")
  .Worker as typeof import("node:worker_threads").Worker & {
  new (): any;
  last: any;
  all: any[];
};

jest.mock("node:fs", () => ({
  accessSync: () => {
    throw new Error("no ts");
  },
}));
jest.mock("../utils/logger", () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const baseTask: AITaskData = {
  taskId: "t-1",
  type: "draw",
  hands: [[{ id: "h1", suit: "HEART", value: 2, isFaceUp: true }]],
  handSizes: [1, 14],
  melds: [[]],
  opened: [false],
  discardPile: [],
  currentPlayer: 0,
  phase: "DRAW",
  finishingCard: null,
  hasDrawnFinishingCard: false,
  turnNumber: 5,
  numPlayers: 2,
  playerIndex: 0,
  difficulty: AIDifficulty.EXPERT,
  randomness: 0,
  drawPileSize: 40,
};

function makePool(size = 2) {
  FakeWorker.all = [];
  const p = new AIWorkerPool(size);
  return p;
}

beforeEach(() => {
  jest.useFakeTimers();
  FakeWorker.all = [];
});
afterEach(() => {
  jest.useRealTimers();
});

describe("AIWorkerPool — taskId correlation", () => {
  it("resolves when worker replies with matching taskId", async () => {
    const pool = makePool(1);
    await pool.initialize();
    const p = pool.exec({ ...baseTask, taskId: "abc" });
    // Simulate worker reply with correct taskId:
    FakeWorker.last.emit("message", { taskId: "abc", action: "drawDeck" });
    const result = await p;
    expect(result).toEqual({ taskId: "abc", action: "drawDeck" });
    await pool.shutdown();
  });

  it("drops a stale message without resolving the current active task", async () => {
    const pool = makePool(1);
    await pool.initialize();

    // Time out the first task; it resolves via fallback and the stale worker is replaced.
    const p1 = pool.exec({ ...baseTask, taskId: "old" });
    jest.advanceTimersByTime(5_000);
    const fallback = await p1;
    expect((fallback as any).action).toBe("drawDeck");

    // A late reply for the timed-out task must be ignored.
    FakeWorker.last.emit("message", { taskId: "old" });

    const p2 = pool.exec({ ...baseTask, taskId: "new" });
    FakeWorker.last.emit("message", { taskId: "new", action: "drawDeck" });
    expect(await p2).toEqual({ taskId: "new", action: "drawDeck" });
    await pool.shutdown();
  });
});

describe("AIWorkerPool — error/crash handling", () => {
  it("error response recycles worker to idle (no leak)", async () => {
    const pool = makePool(1);
    await pool.initialize();
    expect(pool.idleCountForTest()).toBe(1);
    const p = pool.exec(
      { ...baseTask, taskId: "e1", type: "meldAndDiscard" },
      { retries: 0 },
    );
    FakeWorker.last.emit("message", {
      taskId: "e1",
      error: true,
      message: "boom",
    });
    const r = await p;
    // Fallback (after retry exhausts): no melds, highest-value discard
    expect((r as any).meldsToLay).toEqual([]);
    // Worker was recycled — not lost
    expect(pool.idleCountForTest()).toBe(1);
    await pool.shutdown();
  });

  it("crash (error event) spawns replacement and resolves via fallback", async () => {
    const pool = makePool(1);
    await pool.initialize();
    const p = pool.exec({ ...baseTask, taskId: "c1" }, { retries: 0 });
    FakeWorker.last.emit("error", new Error("worker died"));
    const r = await p;
    expect(r).toBeTruthy(); // resolved (fallback), not rejected
    await pool.shutdown();
  });
});

describe("AIWorkerPool — timeout", () => {
  it("timeout terminates worker, spawns replacement, resolves fallback", async () => {
    const pool = makePool(1);
    await pool.initialize();
    const w0 = FakeWorker.all[0];
    const p = pool.exec({ ...baseTask, taskId: "t-1" });
    jest.advanceTimersByTime(5_000);
    const r = await p;
    expect((r as any).action).toBe("drawDeck");
    expect(w0.terminate).toHaveBeenCalled();
    expect(pool.workerCountForTest()).toBe(1); // replacement spawned
    await pool.shutdown();
  });
});

describe("AIWorkerPool — shutdown during retry", () => {
  it("never enqueues a retry during shutdown; uses fallback directly", async () => {
    const pool = makePool(1);
    await pool.initialize();
    const p = pool.exec({ ...baseTask, taskId: "s1", type: "meldAndDiscard" });
    FakeWorker.last.emit("message", {
      taskId: "s1",
      error: true,
      message: "x",
    });
    // The first error triggers a retry via exec → next queued task.
    // Now shut down before the retry is processed:
    await pool.shutdown();
    // Whatever the case, p must resolve (not hang) — fallback applied.
    const r = await p;
    expect((r as any).meldsToLay).toEqual([]);
  });
});

describe("AIWorkerPool — fallback discard selection", () => {
  it("picks highest-value non-joker unmelded card", async () => {
    const pool = makePool(1);
    await pool.initialize();
    const task: AITaskData = {
      ...baseTask,
      type: "meldAndDiscard",
      taskId: "f-1",
      hands: [
        [
          { id: "lo", suit: "HEART", value: 2, isFaceUp: true },
          { id: "hi", suit: "SPADE", value: 13, isFaceUp: true }, // K = 10 pts
          { id: "ace", suit: "DIAMOND", value: 1, isFaceUp: true }, // A = 10 pts
          { id: "jok", suit: "JOKER_RED", value: 14, isFaceUp: true },
        ],
      ],
      melds: [[]],
    };
    const p = pool.exec(task, { retries: 0 });
    // A single worker error exhausts retries and falls back to local selection.
    FakeWorker.last.emit("message", {
      taskId: "f-1",
      error: true,
      message: "fail",
    });
    const r = (await p) as any;
    expect(r.cardToDiscard).toBeTruthy();
    expect(["hi", "ace"]).toContain(r.cardToDiscard.id); // 10 pts (tie broken by id)
    expect(r.cardToDiscard.id).not.toBe("jok"); // jokers excluded
    await pool.shutdown();
  });

  it("returns a draw fallback when a draw task fails", async () => {
    const pool = makePool(1);
    await pool.initialize();
    const p = pool.exec(
      { ...baseTask, taskId: "d-1", type: "draw" },
      {
        retries: 0,
      },
    );
    FakeWorker.last.emit("message", {
      taskId: "d-1",
      error: true,
      message: "fail",
    });
    expect(await p).toEqual({ taskId: "d-1", action: "drawDeck" });
    await pool.shutdown();
  });
});

describe("AIWorkerPool — retry exhaustion fallback", () => {
  it("retries once, then falls back when the worker keeps failing", async () => {
    const pool = makePool(1);
    await pool.initialize();
    const p = pool.exec(
      { ...baseTask, taskId: "r-1", type: "meldAndDiscard" },
      { retries: 1 },
    );

    // First failure re-queues the task on the recycled worker.
    FakeWorker.last.emit("message", {
      taskId: "r-1",
      error: true,
      message: "fail once",
    });
    // Retry is dispatched to the same worker and fails again -> fallback.
    FakeWorker.last.emit("message", {
      taskId: "r-1",
      error: true,
      message: "fail twice",
    });

    const r = (await p) as any;
    expect(r.meldsToLay).toEqual([]);
    expect(r.cardToDiscard).not.toBeUndefined();
    await pool.shutdown();
  });
});

describe("AIWorkerPool — queue limits", () => {
  it("rejects a task that waits too long behind a busy worker", async () => {
    const pool = makePool(1);
    await pool.initialize();

    // Hold the only worker for a long time, then enqueue a task with a short
    // queue timeout so the starvation guard fires before the worker frees up.
    const busy = pool.exec(
      { ...baseTask, taskId: "busy" },
      { timeout: 60_000 },
    );
    const starved = pool.exec(
      { ...baseTask, taskId: "starved" },
      { timeout: 60_000, queueTimeout: 1_000 },
    );

    jest.advanceTimersByTime(1_000);
    await expect(starved).rejects.toThrow(/queue wait timed out/);

    // Let the busy task finish cleanly.
    FakeWorker.last.emit("message", { taskId: "busy", action: "drawDeck" });
    expect(await busy).toEqual({ taskId: "busy", action: "drawDeck" });
    await pool.shutdown();
  });
});

describe("AIWorkerPool — timing stats", () => {
  it("aggregates compute time per task type and queue wait", async () => {
    const pool = makePool(1);
    await pool.initialize();

    const first = pool.exec({ ...baseTask, taskId: "ts1", type: "draw" });
    FakeWorker.last.emit("message", {
      taskId: "ts1",
      action: "drawDeck",
      computeTimeMs: 10,
    });
    await first;

    const second = pool.exec({ ...baseTask, taskId: "ts2", type: "draw" });
    FakeWorker.last.emit("message", {
      taskId: "ts2",
      action: "drawDeck",
      computeTimeMs: 30,
    });
    await second;

    const third = pool.exec({
      ...baseTask,
      taskId: "ts3",
      type: "meldAndDiscard",
    });
    FakeWorker.last.emit("message", {
      taskId: "ts3",
      meldsToLay: [],
      cardToDiscard: null,
      cardsToAddToMelds: [],
      computeTimeMs: 50,
    });
    await third;

    const stats = pool.timingStats();
    expect(stats.compute.draw).toEqual({
      count: 2,
      min: 10,
      max: 30,
      mean: 20,
      p95: 30,
    });
    expect(stats.compute.meldAndDiscard).toEqual({
      count: 1,
      min: 50,
      max: 50,
      mean: 50,
      p95: 50,
    });
    // Task types that never ran are absent, not zero-filled.
    expect(stats.compute.fullTurn).toBeUndefined();
    expect(stats.queueWait?.count).toBe(3);

    await pool.shutdown();
  });

  it("reports empty buckets before any task completes", async () => {
    const pool = makePool(1);
    await pool.initialize();

    const stats = pool.timingStats();
    expect(stats.compute).toEqual({});
    expect(stats.queueWait).toBeNull();

    await pool.shutdown();
  });

  it("ignores replies without a compute time", async () => {
    const pool = makePool(1);
    await pool.initialize();

    const p = pool.exec({ ...baseTask, taskId: "ts4", type: "draw" });
    FakeWorker.last.emit("message", { taskId: "ts4", action: "drawDeck" });
    await p;

    expect(pool.timingStats().compute.draw).toBeUndefined();

    await pool.shutdown();
  });
});

describe("AIWorkerPool — shutdown", () => {
  it("rejects new work once the pool is shut down", async () => {
    const pool = makePool(1);
    await pool.initialize();
    await pool.shutdown();

    await expect(pool.exec({ ...baseTask, taskId: "late" })).rejects.toThrow(
      /shut down/,
    );
  });

  it("rejects both the active and queued tasks on shutdown", async () => {
    const pool = makePool(1);
    await pool.initialize();
    const active = pool.exec({ ...baseTask, taskId: "a" }, { timeout: 60_000 });
    const queued = pool.exec({ ...baseTask, taskId: "q" }, { timeout: 60_000 });

    const shutdown = pool.shutdown();

    await expect(active).rejects.toThrow(/shutting down/);
    await expect(queued).rejects.toThrow(/shutting down/);
    await shutdown;
  });
});
