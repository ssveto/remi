// bench/game-loop.ts
//
// "Game-loop speed": what one frame of the running game actually costs.
//
// `bench:browser` measures rAF *intervals* (is the frame paced at 60 Hz?). This
// measures frame *cost* — how many milliseconds of main-thread work each frame
// needs — plus where that time goes, what runs per frame, and what causes long
// tasks during play.
//
//   npm run bench:loop                     # desktop, real solo match
//   BROWSER_PROFILES=desktop,mid-phone npm run bench:loop
//   BROWSER_URL=http://127.0.0.1:3311 npm run bench:loop
//
// CPU hygiene: one browser at a time, always killed in a finally block.
import { Chromium, loadAverage1m, type LaunchResult } from "./lib/cdp";
import { summarize, printTable, writeResults, ms } from "./lib/stats";

const BASE = (process.env.BROWSER_URL ?? "http://127.0.0.1:3000").replace(
  /\/$/,
  "",
);
const PROFILE_NAMES = (process.env.BROWSER_PROFILES ?? "desktop")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
/** How long to sample an idle-ish match, in ms. */
const SAMPLE_MS = Number(process.env.LOOP_SAMPLE_MS ?? 8000);
const SETTLE_MS = Number(process.env.LOOP_SETTLE_MS ?? 1500);

const PROFILES: Record<string, { cpuThrottle: number }> = {
  desktop: { cpuThrottle: 1 },
  "mid-phone": { cpuThrottle: 4 },
  "low-end": { cpuThrottle: 6 },
};

/**
 * Installed before navigation.
 *
 * Frame *cost* cannot be measured by wrapping `game.loop.step`: Phaser binds
 * that callback when the loop starts, so a later patch is never called. Instead
 * two independent sources are combined:
 *
 *   1. `Performance.getMetrics()` deltas (ScriptDuration / TaskDuration) divided
 *      by the number of rAF frames — the average main-thread cost per frame.
 *   2. Chrome's `long-animation-frame` entries, which report the duration of
 *      individual frames that exceeded 50ms and how much of it was script.
 */
const INIT_SCRIPT = `
(() => {
  const p = window.__loop = {
    frames: 0, sampling: false, longFrames: [], longTasks: [], heaps: [],
  };

  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        p.longTasks.push({ start: Math.round(e.startTime), duration: Math.round(e.duration) });
      }
    }).observe({ entryTypes: ['longtask'] });
  } catch (e) {}

  // "long-animation-frame" (Chrome 123+) attributes a slow frame to its script.
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        const scriptMs = (e.scripts || []).reduce((n, s) => n + (s.duration || 0), 0);
        p.longFrames.push({
          start: Math.round(e.startTime),
          duration: Math.round(e.duration),
          scriptMs: Math.round(scriptMs),
          styleLayoutMs: e.styleAndLayoutStart
            ? Math.round(e.startTime + e.duration - e.styleAndLayoutStart)
            : 0,
        });
      }
    }).observe({ entryTypes: ['long-animation-frame'] });
  } catch (e) { /* unsupported */ }

  const tick = () => {
    if (p.sampling) p.frames++;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);

  // Sample the heap periodically so GC churn (per-frame allocation) shows up.
  setInterval(() => {
    if (!p.sampling || !performance.memory) return;
    p.heaps.push(Math.round(performance.memory.usedJSHeapSize / 1024));
  }, 500);
})();
`;

const sleep = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));

/** Wait until the HTML menu is on screen (the engine may not be loaded yet). */
async function waitForMenu(
  browser: Chromium,
  timeoutMs = 20_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ready = await browser
      .evaluate<boolean>(`!!document.querySelector('.shell-btn--solo')`)
      .catch(() => false);
    if (ready) return;
    await sleep(100);
  }
  throw new Error("menu shell never appeared");
}

async function waitForScene(
  browser: Chromium,
  key: string,
  timeoutMs = 15_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await browser.evaluate<boolean>(
      `(() => { const s = window.game && window.game.scene.getScene('${key}');
             return !!s && s.scene.isActive(); })()`,
    );
    if (ok) return;
    await sleep(50);
  }
  throw new Error(`scene "${key}" never became active`);
}

interface SceneUsage {
  /** Per-frame UPDATE listeners registered on the scene. */
  scene: string;
  updateListeners: number;
  children: number;
  tweens: number;
  timers: number;
}

interface LoopResult {
  profile: string;
  renderer: string;
  software: boolean;
  /** rAF frames rendered during the sample window. */
  frames: number;
  /** Average main-thread script time per frame, from Performance.getMetrics. */
  scriptPerFrameMs: number;
  /** Average total main-thread task time per frame (script + style/layout). */
  taskPerFrameMs: number;
  layoutPerFrameMs: number;
  /** Frames that exceeded 50ms, with their script share attributed. */
  longFrames: Array<{
    start: number;
    duration: number;
    scriptMs: number;
    styleLayoutMs: number;
  }>;
  longTasks: Array<{ start: number; duration: number }>;
  heapMinKb: number;
  heapMaxKb: number;
  heapDriftKb: number;
  usage: SceneUsage[];
  /** Objects on the deepest display list (correlates with render cost). */
  heaviest: { scene: string; children: number } | null;
  hostLoad: { before: number; after: number };
  browserCpuSeconds: number;
  error?: string;
}

async function runProfile(
  name: string,
  profile: { cpuThrottle: number },
  launch: LaunchResult,
): Promise<LoopResult> {
  const { browser, proc } = launch;
  const result: LoopResult = {
    profile: name,
    renderer: browser.renderer,
    software: launch.software,
    frames: 0,
    scriptPerFrameMs: 0,
    taskPerFrameMs: 0,
    layoutPerFrameMs: 0,
    longFrames: [],
    longTasks: [],
    heapMinKb: 0,
    heapMaxKb: 0,
    heapDriftKb: 0,
    usage: [],
    heaviest: null,
    hostLoad: { before: loadAverage1m(), after: 0 },
    browserCpuSeconds: 0,
  };

  const cpuBefore = browser.cpuSeconds(proc);

  await browser.send("Network.enable");
  await browser.send("Performance.enable");
  await browser.send("Page.enable");
  await browser.send("Runtime.enable");
  await browser.send("Emulation.setCPUThrottlingRate", {
    rate: profile.cpuThrottle,
  });
  await browser.addInitScript(INIT_SCRIPT);

  await browser.navigate(`${BASE}/`);
  // The menu is DOM now, so the engine arrives separately — wait for its scene
  // rather than guessing a duration.
  // The menu is DOM now: wait for its first interactive mark, not a scene.
  await waitForMenu(browser);

  // Drive the real UI: Solo opens a DOM screen, Start Game boots the match.
  await browser.evaluate(
    `(() => { const b = document.querySelector('.shell-btn--solo'); if (b) b.click(); return true; })()`,
  );
  await browser.evaluate(
    `(() => { const b = document.querySelector('.setup-btn--start'); if (b) b.click(); return true; })()`,
  );
  await waitForScene(browser, "GameScene");

  // Let the deal animation and the first AI turn finish, so the sample is the
  // steady state rather than start-up.
  await sleep(SETTLE_MS);

  // --- per-frame inventory, before sampling ---------------------------------
  result.usage = await browser.evaluate<SceneUsage[]>(`
    window.game.scene.scenes
      .filter((s) => s.scene.isActive())
      .map((s) => ({
        scene: s.scene.key,
        updateListeners: s.events.listenerCount('update'),
        children: s.children ? s.children.list.length : 0,
        tweens: s.tweens ? s.tweens.getTweens().length : 0,
        timers: s.time && s.time._active ? s.time._active.length : 0,
      }))
  `);
  result.heaviest = result.usage.reduce<LoopResult["heaviest"]>(
    (best, u) => (!best || u.children > best.children ? u : best),
    null,
  );

  // --- sample the steady-state loop ----------------------------------------
  const before = await browser.performanceMetrics();
  await browser.evaluate(
    `(() => { const p = window.__loop;
       p.frames = 0; p.longFrames = []; p.longTasks = []; p.heaps = [];
       p.sampling = true; return true; })()`,
  );
  await sleep(SAMPLE_MS);
  const after = await browser.performanceMetrics();
  const sampled = await browser.evaluate<{
    frames: number;
    longFrames: Array<{
      start: number;
      duration: number;
      scriptMs: number;
      styleLayoutMs: number;
    }>;
    longTasks: Array<{ start: number; duration: number }>;
    heaps: number[];
  }>(
    `(() => { const p = window.__loop; p.sampling = false;
       return { frames: p.frames, longFrames: p.longFrames.slice(),
                longTasks: p.longTasks.slice(), heaps: p.heaps.slice() }; })()`,
  );

  const frames = Math.max(1, sampled.frames);
  const scriptMs =
    ((after.ScriptDuration ?? 0) - (before.ScriptDuration ?? 0)) * 1000;
  const taskMs =
    ((after.TaskDuration ?? 0) - (before.TaskDuration ?? 0)) * 1000;
  const layoutMs =
    ((after.LayoutDuration ?? 0) - (before.LayoutDuration ?? 0)) * 1000;

  result.frames = sampled.frames;
  result.scriptPerFrameMs = +(scriptMs / frames).toFixed(2);
  result.taskPerFrameMs = +(taskMs / frames).toFixed(2);
  result.layoutPerFrameMs = +(layoutMs / frames).toFixed(2);
  result.longFrames = sampled.longFrames;
  result.longTasks = sampled.longTasks;
  if (sampled.heaps.length) {
    result.heapMinKb = Math.min(...sampled.heaps);
    result.heapMaxKb = Math.max(...sampled.heaps);
    result.heapDriftKb = result.heapMaxKb - result.heapMinKb;
  }

  result.hostLoad.after = loadAverage1m();
  result.browserCpuSeconds = browser.cpuSeconds(proc) - cpuBefore;
  return result;
}

function report(r: LoopResult): void {
  console.log(`\n=== ${r.profile} ===`);
  console.log(
    `renderer: ${r.renderer}  [${r.software ? "CPU-BOUND / SwiftShader" : "hardware"}]`,
  );
  console.log(
    `host load 1m: ${r.hostLoad.before.toFixed(2)} → ${r.hostLoad.after.toFixed(2)}  ` +
      `browser CPU: ${r.browserCpuSeconds.toFixed(1)}s`,
  );

  const budgetPct = r.taskPerFrameMs
    ? ((r.taskPerFrameMs / 16.67) * 100).toFixed(1)
    : "n/a";
  const worstFrame = Math.max(0, ...r.longFrames.map((f) => f.duration));

  printTable(
    ["metric", "value"],
    [
      ["frames rendered", String(r.frames)],
      ["script per frame (mean)", `${r.scriptPerFrameMs}ms`],
      ["task per frame (mean)", `${r.taskPerFrameMs}ms`],
      ["layout per frame (mean)", `${r.layoutPerFrameMs}ms`],
      ["main-thread budget at 60Hz", `${budgetPct}% of 16.67ms`],
      ["frames over 50ms", `${r.longFrames.length} (worst ${ms(worstFrame)})`],
      [
        "long tasks during play",
        `${r.longTasks.length} (worst ${ms(Math.max(0, ...r.longTasks.map((t) => t.duration)))})`,
      ],
      [
        "heap min/max/drift",
        r.heapMinKb
          ? `${r.heapMinKb}/${r.heapMaxKb}/${r.heapDriftKb} KB`
          : "n/a",
      ],
      [
        "heaviest display list",
        r.heaviest ? `${r.heaviest.scene}: ${r.heaviest.children}` : "n/a",
      ],
    ],
  );

  console.log("\nper-frame inventory:");
  printTable(
    ["scene", "update listeners", "children", "tweens", "timers"],
    r.usage.map((u) => [
      u.scene,
      String(u.updateListeners),
      String(u.children),
      String(u.tweens),
      String(u.timers),
    ]),
  );
}

async function main(): Promise<void> {
  console.log(`\nGame-loop profile → ${BASE}`);
  console.log(
    `Profiles: ${PROFILE_NAMES.join(", ")}  sample ${SAMPLE_MS}ms  (host load ${loadAverage1m().toFixed(2)})\n`,
  );

  const all: LoopResult[] = [];

  for (const name of PROFILE_NAMES) {
    const profile = PROFILES[name];
    if (!profile) {
      console.warn(`unknown profile "${name}" — skipping`);
      continue;
    }
    const launch = await Chromium.launch({
      allowSoftwareFallback: true,
      windowSize: "1920,1080",
    });
    try {
      const result = await runProfile(name, profile, launch);
      all.push(result);
      report(result);
    } catch (err) {
      console.error(`\n${name} failed: ${(err as Error).message}`);
      all.push({
        profile: name,
        renderer: launch.browser.renderer,
        software: launch.software,
        frames: 0,
        scriptPerFrameMs: 0,
        taskPerFrameMs: 0,
        layoutPerFrameMs: 0,
        longFrames: [],
        longTasks: [],
        heapMinKb: 0,
        heapMaxKb: 0,
        heapDriftKb: 0,
        usage: [],
        heaviest: null,
        hostLoad: { before: 0, after: 0 },
        browserCpuSeconds: 0,
        error: (err as Error).message,
      });
    } finally {
      await launch.browser.close().catch(() => {});
      launch.proc.kill("SIGKILL");
    }
  }

  const file = writeResults("game-loop", all);
  console.log(`\nResults written to ${file}\n`);
  if (all.some((r) => r.error)) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
