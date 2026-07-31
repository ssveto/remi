import { Worker } from "node:worker_threads";
import { cpus } from "node:os";
import path from "node:path";
import fs from "node:fs";
import type { AITaskData, AIWorkerResult } from "./ai-task-data";
import logger from "../utils/logger";
import { CardData } from "../../../shared/index";

let _availableParallelism: (() => number) | undefined;
try {
  _availableParallelism = require("node:os").availableParallelism;
} catch {
  // older Node — fall back to cpus().length
}

const AI_TIMEOUT_MS = 5_000;

interface QueueItem {
  task: AITaskData;
  resolve: (value: AIWorkerResult) => void;
  reject: (reason: unknown) => void;
  retriesLeft: number;
  timeoutMs: number;
}

interface ActiveTask {
  taskId: string;
  resolve: (value: AIWorkerResult) => void;
  reject: (reason: unknown) => void;
  taskData: AITaskData;
  timer: NodeJS.Timeout;
  retriesLeft: number;
  timeoutMs: number;
}

export class AIWorkerPool {
  private poolSize: number;
  private workers: Worker[] = [];
  private idleWorkers: Worker[] = [];
  private idleSet: Set<Worker> = new Set();
  private queue: QueueItem[] = [];
  private activeTasks: Map<Worker, ActiveTask> = new Map();
  private destroyed = false;

  constructor(maxWorkers?: number) {
    this.poolSize = maxWorkers ?? Math.max(1, (_availableParallelism?.() ?? cpus().length) - 1);
  }

  async initialize(): Promise<void> {
    logger.info({ poolSize: this.poolSize }, "Initializing AI worker pool");
    for (let i = 0; i < this.poolSize; i++) {
      const worker = this.spawnWorker();
      this.workers.push(worker);
      this.idleWorkers.push(worker);
      this.idleSet.add(worker);
    }
  }

  exec(
    task: AITaskData,
    options?: { timeout?: number; retries?: number },
  ): Promise<AIWorkerResult> {
    return new Promise<AIWorkerResult>((resolve, reject) => {
      const item: QueueItem = {
        task,
        resolve,
        reject,
        retriesLeft: options?.retries ?? 1,
        timeoutMs: options?.timeout ?? AI_TIMEOUT_MS,
      };
      this.queue.push(item);
      this.processQueue();
    });
  }

  async shutdown(): Promise<void> {
    this.destroyed = true;
    for (const [, active] of this.activeTasks) {
      clearTimeout(active.timer);
      active.reject(new Error("Pool shutting down"));
    }
    this.activeTasks.clear();
    for (const item of this.queue) {
      item.reject(new Error("Pool shutting down"));
    }
    this.queue = [];
    await Promise.all(this.workers.map((w) => w.terminate()));
    this.workers = [];
    this.idleWorkers = [];
    this.idleSet.clear();
    logger.info("AI worker pool shut down");
  }

  private spawnWorker(): Worker {
    const tsPath = path.join(__dirname, "ai-worker.ts");
    const jsPath = path.join(__dirname, "ai-worker.js");
    let workerPath: string;
    let execArgv: string[] = [];

    try {
      fs.accessSync(tsPath);
      workerPath = tsPath;
      execArgv = ["-r", "tsx"];
    } catch {
      workerPath = jsPath;
    }

    const worker = new Worker(workerPath, {
      execArgv,
      resourceLimits: {
        maxOldGenerationSizeMb: 256,
        maxYoungGenerationSizeMb: 64,
        stackSizeMb: 8,
      },
    });

    worker.on("message", (msg: AIWorkerResult) => {
      const active = this.activeTasks.get(worker);

      // Stale response (timed-out task or post-terminate late reply): drop it.
      // If taskId doesn't match the active task, the message is from an
      // earlier dispatch — ignore and recycle the worker if idle.
      if (!active || msg.taskId !== active.taskId) {
        if (active) {
          // Belongs to a different (still-active) task; worker is now processing
          // the new one — do NOT touch activeTasks or push to idle.
          return;
        }
        // No active task at all: ensure worker is in idle pool.
        if (!this.idleSet.has(worker) && !this.destroyed) {
          this.idleSet.add(worker);
          this.idleWorkers.push(worker);
          this.processQueue();
        }
        return;
      }

      this.activeTasks.delete(worker);
      clearTimeout(active.timer);

      if ("error" in msg && (msg as any).error === true) {
        // Fix #2: recycle worker to idle FIRST, then handle failure.
        this.idleSet.add(worker);
        this.idleWorkers.push(worker);
        this.handleWorkerFailure(worker, active);
        this.processQueue();
        return;
      }

      active.resolve(msg);
      this.idleSet.add(worker);
      this.idleWorkers.push(worker);
      this.processQueue();
    });

    worker.on("error", (err) => {
      logger.error({ err }, "AI worker error");
      this.onWorkerCrashed(worker);
    });

    worker.on("exit", (code) => {
      if (code !== 0) {
        logger.warn({ code }, "AI worker exited abnormally");
        this.onWorkerCrashed(worker);
      }
    });

    return worker;
  }

  private onWorkerCrashed(worker: Worker): void {
    const active = this.activeTasks.get(worker);
    if (active) {
      this.activeTasks.delete(worker);
      clearTimeout(active.timer);
      this.handleWorkerFailure(worker, active);
    }
    this.workers = this.workers.filter((w) => w !== worker);
    this.idleWorkers = this.idleWorkers.filter((w) => w !== worker);
    this.idleSet.delete(worker);

    if (!this.destroyed) {
      const replacement = this.spawnWorker();
      this.workers.push(replacement);
      this.idleWorkers.push(replacement);
      this.idleSet.add(replacement);
      this.processQueue();
    }
  }

  private handleWorkerFailure(_failedWorker: Worker, active: ActiveTask): void {
    logger.warn(
      {
        playerIndex: active.taskData.playerIndex,
        type: active.taskData.type,
        taskId: active.taskId,
      },
      "AI worker task failed, re-queueing or falling back",
    );

    if (this.destroyed) {
      this.useFallback(active, "pool-destroyed");
      return;
    }

    if (active.retriesLeft > 0) {
      const retryTask: AITaskData = { ...active.taskData, taskId: active.taskId };
      this.exec(retryTask, { retries: active.retriesLeft - 1, timeout: active.timeoutMs })
        .then(active.resolve)
        .catch(() => this.useFallback(active, "retry-exhausted"));
    } else {
      this.useFallback(active, "no-retries");
    }
  }

  private useFallback(active: ActiveTask, _reason: string): void {
    if (active.taskData.type === "draw") {
      active.resolve({ taskId: active.taskId, action: "drawDeck" });
      return;
    }

    // Compute highest-value unmelded non-joker card from the snapshot.
    const hand = active.taskData.hands[active.taskData.playerIndex] || [];
    const melds = active.taskData.melds[active.taskData.playerIndex] || [];
    const meldedIds = new Set(melds.flat().map((c) => c.id));

    const candidates = hand.filter((c) => !meldedIds.has(c.id));
    const nonJokers = candidates.filter(
      (c) => c.suit !== "JOKER_RED" && c.suit !== "JOKER_BLACK",
    );
    const pool = nonJokers.length > 0 ? nonJokers : candidates;
    const handList = pool.length > 0 ? pool : hand;

    // CardData points: J/Q/K/A = 10, numeric = value, joker = 25.
    const points = (c: CardData): number => {
      if (c.suit === "JOKER_RED" || c.suit === "JOKER_BLACK") return 25;
      if (c.value === 1) return 10;
      if (c.value >= 2 && c.value <= 10) return c.value;
      if (c.value >= 11 && c.value <= 14) return 10;
      return 0;
    };

    // Highest-value card. Sort deterministically by id as tiebreaker.
    const highest = [...handList].sort(
      (a, b) => points(b) - points(a) || a.id.localeCompare(b.id),
    )[0] || null;

    active.resolve({
      taskId: active.taskId,
      meldsToLay: [],
      cardToDiscard: highest ?? null,
      cardsToAddToMelds: [],
    });
  }

  private processQueue(): void {
    while (
      this.queue.length > 0 &&
      this.idleWorkers.length > 0 &&
      !this.destroyed
    ) {
      const worker = this.idleWorkers.pop()!;
      this.idleSet.delete(worker);
      const item = this.queue.shift()!;

      const timer = setTimeout(() => {
        const active = this.activeTasks.get(worker);
        if (!active || active.taskId !== item.task.taskId) {
          // Not our task anymore; ignore.
          return;
        }
        this.activeTasks.delete(worker);
        logger.warn(
          {
            playerIndex: active.taskData.playerIndex,
            type: active.taskData.type,
            taskId: active.taskId,
          },
          "AI worker task timed out — terminating worker",
        );

        // Fix #3: terminate the wedged worker. Its 'exit' handler will spawn
        // a replacement via onWorkerCrashed. The fallback resolves the caller.
        this.useFallback(active, "timeout");

        // Remove from idle/registry BEFORE terminate so the exit handler
        // doesn't double-spawn. Mark worker as "timeout-terminating" via
        // temporary deletion from this.workers; onWorkerCrashed will no-op
        // because activeTasks already cleared it.
        this.workers = this.workers.filter((w) => w !== worker);
        this.idleWorkers = this.idleWorkers.filter((w) => w !== worker);
        this.idleSet.delete(worker);

        // Detach listeners so exit code !== 0 doesn't fire onWorkerCrashed twice
        worker.removeAllListeners();
        worker.terminate().catch(() => {});

        // Spawn replacement (mirrors onWorkerCrashed)
        if (!this.destroyed) {
          const replacement = this.spawnWorker();
          this.workers.push(replacement);
          this.idleWorkers.push(replacement);
          this.idleSet.add(replacement);
          this.processQueue();
        }
      }, item.timeoutMs);

      this.activeTasks.set(worker, {
        taskId: item.task.taskId,
        resolve: item.resolve,
        reject: item.reject,
        taskData: item.task,
        timer,
        retriesLeft: item.retriesLeft,
        timeoutMs: item.timeoutMs,
      });

      worker.postMessage(item.task);
    }
  }

  // TEST-ONLY

  idleCountForTest(): number { return this.idleWorkers.length; }
  workerCountForTest(): number { return this.workers.length; }
}
