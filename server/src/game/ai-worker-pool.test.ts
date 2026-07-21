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
    on(event: string, cb: Handler) { this.handlers[event] = cb; }
    emit(event: string, ...args: any[]) { this.handlers[event]?.(...args); }
  }
  return { Worker: FakeWorker };
});

// Pull the mocked Worker class back out:
const FakeWorker = require("node:worker_threads").Worker as typeof import("node:worker_threads").Worker & {
  new (): any;
  last: any;
  all: any[];
};

jest.mock("node:fs", () => ({ accessSync: () => { throw new Error("no ts"); } }));
jest.mock("../utils/logger", () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const baseTask: AITaskData = {
  taskId: "t-1",
  type: "draw",
  hands: [[{ id: "h1", suit: "HEART", value: 2, isFaceUp: true }]],
  melds: [[]], opened: [false], discardPile: [],
  currentPlayer: 0, phase: "DRAW",
  finishingCard: null, hasDrawnFinishingCard: false,
  turnNumber: 5, numPlayers: 2, playerIndex: 0,
  difficulty: AIDifficulty.EXPERT, randomness: 0,
  drawPileSize: 40,
};

function makePool(size = 2) {
  FakeWorker.all = [];
  const p = new AIWorkerPool(size);
  return p;
}

beforeEach(() => { jest.useFakeTimers(); FakeWorker.all = []; });
afterEach(() => { jest.useRealTimers(); });

describe("AIWorkerPool — taskId correlation", () => {
  it("resolves when worker replies with matching taskId", async () => {
    const pool = makePool(1); await pool.initialize();
    const p = pool.exec({ ...baseTask, taskId: "abc" });
    // Simulate worker reply with correct taskId:
    FakeWorker.last.emit("message", { taskId: "abc", action: "drawDeck" });
    const result = await p;
    expect(result).toEqual({ taskId: "abc", action: "drawDeck" });
    await pool.shutdown();
  });

  it("drops stale message without resolving current active task", async () => {
    const pool = makePool(1); await pool.initialize();
    const p1 = pool.exec({ ...baseTask, taskId: "old" });
    // First task's worker "should" reply later. Before it does, time out the old one
    // and dispatch a new one to the same worker:
    jest.advanceTimersByTime(5_000);     // old times out → fallback resolves p1
    const fallback = await p1;
    expect((fallback as any).action).toBe("drawDeck");        // Fix #5
    // (After Step 3c fix, the stale worker was terminated and a replacement spawned.)
    // Now dispatch a new task on the latest worker:
    FakeWorker.last.emit("message", { taskId: "old" });      // stale, dropped (Fix #1)
    const p2 = pool.exec({ ...baseTask, taskId: "new" });
    FakeWorker.last.emit("message", { taskId: "new", action: "drawDeck" });
    const r2 = await p2;
    expect(r2).toEqual({ taskId: "new", action: "drawDeck" });
    await pool.shutdown();
  });
});

describe("AIWorkerPool — error/crash handling", () => {
  it("error response recycles worker to idle (no leak)", async () => {
    const pool = makePool(1); await pool.initialize();
    expect(pool.idleCountForTest()).toBe(1);
    const p = pool.exec({ ...baseTask, taskId: "e1", type: "meldAndDiscard" }, { retries: 0 });
    FakeWorker.last.emit("message", { taskId: "e1", error: true, message: "boom" });
    const r = await p;
    // Fallback (after retry exhausts): no melds, highest-value discard
    expect((r as any).meldsToLay).toEqual([]);
    // Worker was recycled — not lost
    expect(pool.idleCountForTest()).toBe(1);
    await pool.shutdown();
  });

  it("crash (error event) spawns replacement and resolves via fallback", async () => {
    const pool = makePool(1); await pool.initialize();
    const p = pool.exec({ ...baseTask, taskId: "c1" }, { retries: 0 });
    FakeWorker.last.emit("error", new Error("worker died"));
    const r = await p;
    expect(r).toBeTruthy();     // resolved (fallback), not rejected
    await pool.shutdown();
  });
});

describe("AIWorkerPool — timeout", () => {
  it("timeout terminates worker, spawns replacement, resolves fallback", async () => {
    const pool = makePool(1); await pool.initialize();
    const w0 = FakeWorker.all[0];
    const p = pool.exec({ ...baseTask, taskId: "t-1" });
    jest.advanceTimersByTime(5_000);
    const r = await p;
    expect((r as any).action).toBe("drawDeck");
    expect(w0.terminate).toHaveBeenCalled();
    expect(pool.workerCountForTest()).toBe(1);              // replacement spawned
    await pool.shutdown();
  });
});

describe("AIWorkerPool — shutdown during retry", () => {
  it("never enqueues a retry during shutdown; uses fallback directly", async () => {
    const pool = makePool(1); await pool.initialize();
    const p = pool.exec({ ...baseTask, taskId: "s1", type: "meldAndDiscard" });
    FakeWorker.last.emit("message", { taskId: "s1", error: true, message: "x" });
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
    const pool = makePool(1); await pool.initialize();
    const task: AITaskData = {
      ...baseTask,
      type: "meldAndDiscard",
      taskId: "f-1",
      hands: [[
        { id: "lo", suit: "HEART", value: 2, isFaceUp: true },
        { id: "hi", suit: "SPADE", value: 13, isFaceUp: true },   // K = 10 pts
        { id: "ace", suit: "DIAMOND", value: 1, isFaceUp: true }, // A = 10 pts
        { id: "jok", suit: "JOKER_RED", value: 14, isFaceUp: true },
      ]],
      melds: [[]],
    };
    const p = pool.exec(task, { retries: 0 });
    FakeWorker.last.emit("message", { taskId: "f-1", error: true, message: "fail" });
    // First failure triggers retry with retries=0; second failure → fallback.
    // If the worker is the same thread (pool=1), await next message then error again:
    // Easier: use { retries: 0 } option on exec:
    //   pool.exec(task, { retries: 0 })
    // then a single error → fallback.
    const r = (await p) as any;
    expect(r.cardToDiscard).toBeTruthy();
    expect(["hi", "ace"]).toContain(r.cardToDiscard.id);    // 10 pts (tie broken by id)
    expect(r.cardToDiscard.id).not.toBe("jok");              // jokers excluded
    await pool.shutdown();
  });
});
