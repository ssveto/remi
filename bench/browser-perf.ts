// bench/browser-perf.ts
//
// Real-browser tier: load timing, paint, frame pacing, input latency and memory
// for a real Chromium page running the actual game.
//
//   npm run bench:browser                     # desktop + mid-phone + low-end
//   BROWSER_PROFILES=desktop npm run bench:browser
//
// CPU hygiene: one browser at a time, hard per-profile timeout, always killed.
// The report prints the WebGL renderer and host load so a CPU-bound run
// (SwiftShader) is never mistaken for a GPU one.
import {
  Chromium,
  killTree,
  loadAverage1m,
  type LaunchResult,
} from "./lib/cdp";
import { summarize, printTable, writeResults, ms, bytes } from "./lib/stats";

const BASE = (process.env.BROWSER_URL ?? "http://127.0.0.1:3000").replace(
  /\/$/,
  "",
);
const PROFILE_NAMES = (
  process.env.BROWSER_PROFILES ?? "desktop,mid-phone,low-end"
)
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const SAMPLE_MS = Number(process.env.BROWSER_SAMPLE_MS ?? 3000);
const NAV_TIMEOUT_MS = Number(process.env.BROWSER_NAV_TIMEOUT_MS ?? 30_000);

interface Profile {
  name: string;
  cpuThrottle: number;
  network?: {
    downloadThroughput: number;
    uploadThroughput: number;
    latency: number;
  };
}

const PROFILES: Record<string, Profile> = {
  desktop: { name: "desktop", cpuThrottle: 1 },
  "mid-phone": { name: "mid-phone", cpuThrottle: 4 },
  "low-end": {
    name: "low-end",
    cpuThrottle: 6,
    // Slow 4G, bytes/second (1.6 Mbps down)
    network: {
      downloadThroughput: 200_000,
      uploadThroughput: 100_000,
      latency: 750,
    },
  },
};

/** Runs before every navigation: records milestones, long tasks and frames. */
const INIT_SCRIPT = `
(() => {
  const perf = window.__perf = {
    marks: {}, longTasks: [], frames: [], sampling: false, sawOverlay: false, _last: 0,
  };
  const mark = (key) => {
    if (!(key in perf.marks)) perf.marks[key] = performance.now();
  };
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        perf.longTasks.push({ start: Math.round(entry.startTime), duration: Math.round(entry.duration) });
      }
    }).observe({ entryTypes: ['longtask'] });
  } catch (e) { /* longtask unsupported */ }

  const tick = () => {
    // The HTML menu is the first thing that can be interacted with. Prefer the
    // synchronous performance mark set by the shell; the rAF fallback only runs
    // if the engine blocked the main thread before the mark was recorded.
    if (!perf.marks.htmlMenuReady) {
      const mark = performance.getEntriesByName("menu-shell-ready")[0];
      if (mark) perf.marks.htmlMenuReady = Math.round(mark.startTime);
    }

    // The menu is DOM now, so its readiness is the shell mark below. The
    // engine is only created when a match is requested.
    if (window.game) mark('gameCreated');
    // The overlay starts in the DOM and is removed once assets are ready, so
    // only record its disappearance after it has actually been seen.
    if (document.getElementById('loading-overlay')) {
      perf.sawOverlay = true;
    } else if (perf.sawOverlay) {
      mark('overlayGone');
    }

    const now = performance.now();
    if (perf.sampling) {
      if (perf._last) perf.frames.push(now - perf._last);
      perf._last = now;
    } else {
      perf._last = now;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
})();
`;

async function waitForMenu(browser: Chromium): Promise<void> {
  // Wait for the DOM menu itself; no scene is involved until a match starts.
  const deadline = Date.now() + NAV_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const ready = await browser
      .evaluate<boolean>(`!!document.querySelector('.shell-btn--solo')`)
      .catch(() => false);
    if (ready) break;
    await new Promise((r) => setTimeout(r, 50));
  }

  // The loading overlay is removed a moment *after* the menu is interactive.
  // Reading the marks too early loses that milestone entirely.
  const overlayDeadline = Date.now() + 6_000;
  while (Date.now() < overlayDeadline) {
    const gone = await browser.evaluate<boolean>(
      `!!(window.__perf && window.__perf.marks.overlayGone)`,
    );
    if (gone) return;
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function sampleFrames(
  browser: Chromium,
  durationMs: number,
): Promise<number[]> {
  await browser.evaluate(
    `(() => { const p = window.__perf; p.frames = []; p._last = 0; p.sampling = true; })()`,
  );
  await new Promise((r) => setTimeout(r, durationMs));
  return browser.evaluate<number[]>(
    `(() => { const p = window.__perf; p.sampling = false; return p.frames.slice(); })()`,
  );
}

/** Wait until a scene is registered and active (transitions are asynchronous). */
async function waitForScene(
  browser: Chromium,
  key: string,
  activeOnly = false,
  timeoutMs = 10_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await browser.evaluate<boolean>(`
      (() => {
        const s = window.game && window.game.scene.getScene('${key}');
        return !!s && ${activeOnly ? "s.scene.isActive()" : "true"};
      })()
    `);
    if (ok) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(
    `scene "${key}" never became ${activeOnly ? "active" : "available"}`,
  );
}

/**
 * Start a solo match through the UI as a player would.
 *
 * The setup screen is DOM now, so this drives the real buttons rather than a
 * scene method — which also keeps the bench honest about what the flow costs.
 */
async function startSoloGame(browser: Chromium): Promise<void> {
  await browser.evaluate(
    `(() => { const b = document.querySelector('.shell-btn--solo'); if (b) b.click(); return true; })()`,
  );
  await waitForSelector(browser, ".setup-screen");
  await browser.evaluate(
    `(() => { const b = document.querySelector('.setup-btn--start'); if (b) b.click(); return true; })()`,
  );
  await waitForScene(browser, "GameScene", true);
}

/** Wait for a DOM node to disappear. */
async function waitForSelectorGone(
  browser: Chromium,
  selector: string,
  timeoutMs = 10_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const gone = await browser
      .evaluate<boolean>(`!document.querySelector(${JSON.stringify(selector)})`)
      .catch(() => false);
    if (gone) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`selector "${selector}" never disappeared`);
}

/** Wait for a DOM node to appear. */
async function waitForSelector(
  browser: Chromium,
  selector: string,
  timeoutMs = 10_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await browser
      .evaluate<boolean>(
        `!!document.querySelector(${JSON.stringify(selector)})`,
      )
      .catch(() => false);
    if (ok) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`selector "${selector}" never appeared`);
}

/** Click at viewport coordinates against the page, timing dispatch → 2 paints. */
async function clickPage(
  browser: Chromium,
  x: number,
  y: number,
): Promise<number> {
  const before = await browser.evaluate<number>(`performance.now()`);
  for (const type of ["mousePressed", "mouseReleased"]) {
    await browser.send("Input.dispatchMouseEvent", {
      type,
      x,
      y,
      button: "left",
      clickCount: 1,
    });
  }
  return browser.evaluate<number>(`
    new Promise((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() =>
        resolve(performance.now() - ${before})));
    })
  `);
}

/** Click at fixed viewport coordinates and time dispatch → two paints. */
async function clickAt(
  browser: Chromium,
  offsetX: number,
  offsetY: number,
): Promise<number> {
  const point = await browser.evaluate<{ x: number; y: number }>(`
    (() => {
      const rect = window.game.canvas.getBoundingClientRect();
      return { x: rect.left + ${offsetX}, y: rect.top + ${offsetY} };
    })()
  `);

  const before = await browser.evaluate<number>(`performance.now()`);
  for (const type of ["mousePressed", "mouseReleased"]) {
    await browser.send("Input.dispatchMouseEvent", {
      type,
      x: point.x,
      y: point.y,
      button: "left",
      clickCount: 1,
    });
  }
  // Round trip: dispatch → two paints.
  return browser.evaluate<number>(`
    new Promise((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() =>
        resolve(performance.now() - ${before})));
    })
  `);
}

async function heapUsed(browser: Chromium): Promise<number> {
  // Force a collection when the browser was started with --expose-gc, so the
  // sample reflects retained memory instead of pending garbage.
  await browser
    .evaluate(`(() => { if (typeof gc === "function") gc(); return true; })()`)
    .catch(() => {});
  await new Promise((r) => setTimeout(r, 150));
  const metrics = await browser.performanceMetrics();
  // CDP reports JSHeapUsedSize in bytes.
  return metrics.JSHeapUsedSize ?? 0;
}

interface ProfileResult {
  profile: string;
  software: boolean;
  renderer: string;
  nav: Record<string, number>;
  milestones: Record<string, number>;
  script: Record<string, number>;
  frames: Record<string, ReturnType<typeof summarize>>;
  longTasks: Array<{ start: number; duration: number }>;
  inputLatencyMs: number;
  heap: {
    afterLoad: number;
    afterSettingsCycles: number;
    afterGameCycles: number;
  };
  sceneListeners: Array<{ scene: string; update: number }>;
  hostLoad: { before: number; after: number };
  browserCpuSeconds: number;
  error?: string;
}

async function runProfile(
  profile: Profile,
  launch: LaunchResult,
): Promise<ProfileResult> {
  const { browser, proc } = launch;
  const result: ProfileResult = {
    profile: profile.name,
    software: launch.software,
    renderer: browser.renderer,
    nav: {},
    milestones: {},
    script: {},
    frames: {},
    longTasks: [],
    inputLatencyMs: -1,
    heap: { afterLoad: 0, afterSettingsCycles: 0, afterGameCycles: 0 },
    sceneListeners: [],
    hostLoad: { before: loadAverage1m(), after: 0 },
    browserCpuSeconds: 0,
  };

  const cpuBefore = browser.cpuSeconds(proc);

  await browser.send("Network.enable");
  await browser.send("Performance.enable");
  await browser.send("Emulation.setCPUThrottlingRate", {
    rate: profile.cpuThrottle,
  });
  if (profile.network) {
    await browser.send("Network.emulateNetworkConditions", {
      offline: false,
      ...profile.network,
    });
  }
  await browser.send("Network.clearBrowserCache");
  await browser.send("Page.enable");
  await browser.send("Runtime.enable");
  await browser.addInitScript(INIT_SCRIPT);

  // ---- cold load ------------------------------------------------------------
  await browser.navigate(`${BASE}/`);
  await waitForMenu(browser);

  result.nav = await browser.evaluate<Record<string, number>>(`
    (() => {
      const nav = performance.getEntriesByType('navigation')[0];
      const paint = Object.fromEntries(
        performance.getEntriesByType('paint').map((p) => [p.name, Math.round(p.startTime)])
      );
      return {
        ttfb: Math.round(nav.responseStart),
        domContentLoaded: Math.round(nav.domContentLoadedEventEnd),
        load: Math.round(nav.loadEventEnd),
        fcp: paint['first-contentful-paint'] ?? -1,
      };
    })()
  `);

  result.milestones = await browser.evaluate<Record<string, number>>(
    `(() => {
       const marks = window.__perf.marks;
       return Object.fromEntries(Object.entries(marks).map(([k, v]) => [k, Math.round(v)]));
     })()`,
  );

  const metrics = await browser.performanceMetrics();
  result.script = {
    scriptDurationMs: Math.round((metrics.ScriptDuration ?? 0) * 1000),
    taskDurationMs: Math.round((metrics.TaskDuration ?? 0) * 1000),
    layoutDurationMs: Math.round((metrics.LayoutDuration ?? 0) * 1000),
    recalcStyleMs: Math.round((metrics.RecalcStyleDuration ?? 0) * 1000),
    nodes: Math.round(metrics.Nodes ?? 0),
  };

  result.longTasks = await browser.evaluate<
    Array<{ start: number; duration: number }>
  >(`window.__perf.longTasks.slice()`);
  result.heap.afterLoad = await heapUsed(browser);

  // ---- frame pacing: idle menu ---------------------------------------------
  const menuFrames = await sampleFrames(browser, SAMPLE_MS);
  result.frames.menuIdle = summarize(menuFrames);

  // ---- input latency --------------------------------------------------------
  // The menu is DOM and no canvas exists until a match starts, so measure the
  // dispatch → two-paints round trip against the page instead.
  result.inputLatencyMs = await clickPage(browser, 30, 30);

  // ---- settings open/close cycles -------------------------------------------
  // Settings is a DOM screen now, so this exercises the overlay path rather
  // than a scene transition.
  for (let i = 0; i < 3; i++) {
    await browser.evaluate(
      `(() => { document.querySelector('.shell-btn--settings')?.click(); return true; })()`,
    );
    await waitForSelector(browser, ".settings-screen");
    await browser.evaluate(
      `(() => { document.querySelector('.settings-back')?.click(); return true; })()`,
    );
    await waitForSelectorGone(browser, ".settings-screen");
  }
  result.heap.afterSettingsCycles = await heapUsed(browser);

  // ---- solo game: AI turns + frame pacing -----------------------------------
  await startSoloGame(browser);
  await new Promise((r) => setTimeout(r, 1200));

  const gameFrames = await sampleFrames(browser, SAMPLE_MS);
  result.frames.gameplay = summarize(gameFrames);

  // Hand reorder is the animation path that used to stutter.
  await browser.evaluate(`
    (() => {
      const gs = window.game.scene.getScene('GameScene');
      gs.handleHandReorder(0, 3);
      return true;
    })()
  `);
  const reorderFrames = await sampleFrames(browser, 800);
  result.frames.reorder = summarize(reorderFrames);

  result.sceneListeners = await browser.evaluate<
    Array<{ scene: string; update: number }>
  >(`
    window.game.scene.scenes.map((s) => ({
      scene: s.scene.key,
      update: s.events.listenerCount('update'),
    }))
  `);

  // ---- leave/re-enter the game ----------------------------------------------
  // There is no menu scene: stopping GameScene reveals the DOM menu.
  for (let i = 0; i < 2; i++) {
    await browser.evaluate(
      `(() => { window.game.scene.getScene('GameScene').scene.stop('GameScene'); return true; })()`,
    );
    await waitForSelector(browser, ".shell-btn--solo");
    await startSoloGame(browser);
  }
  result.heap.afterGameCycles = await heapUsed(browser);

  result.hostLoad.after = loadAverage1m();
  result.browserCpuSeconds = browser.cpuSeconds(proc) - cpuBefore;
  return result;
}

function report(result: ProfileResult): void {
  const frame = (s: ReturnType<typeof summarize>): string =>
    s.count ? `${s.p50}/${s.p95}/${s.max}ms` : "n/a";

  console.log(`\n=== ${result.profile} ===`);
  console.log(
    `renderer: ${result.renderer}  [${result.software ? "CPU-BOUND / SwiftShader" : "hardware"}]`,
  );
  console.log(
    `host load 1m: ${result.hostLoad.before.toFixed(2)} → ${result.hostLoad.after.toFixed(2)}  ` +
      `browser CPU: ${result.browserCpuSeconds.toFixed(1)}s`,
  );

  printTable(
    ["metric", "value"],
    [
      ["TTFB", ms(result.nav.ttfb ?? 0)],
      ["first contentful paint", ms(result.nav.fcp ?? 0)],
      ["DOMContentLoaded", ms(result.nav.domContentLoaded ?? 0)],
      ["load event", ms(result.nav.load ?? 0)],
      ["game created", ms(result.milestones.gameCreated ?? 0)],
      ["HTML menu interactive", ms(result.milestones.htmlMenuReady ?? 0)],
      ["engine created", ms(result.milestones.gameCreated ?? 0)],
      ["overlay removed", ms(result.milestones.overlayGone ?? 0)],
      ["script time", ms(result.script.scriptDurationMs)],
      ["task time", ms(result.script.taskDurationMs)],
      ["layout time", ms(result.script.layoutDurationMs)],
      ["nodes", String(result.script.nodes)],
      ["frames menu (p50/p95/max)", frame(result.frames.menuIdle)],
      ["frames gameplay (p50/p95/max)", frame(result.frames.gameplay)],
      ["frames reorder (p50/p95/max)", frame(result.frames.reorder)],
      ["long tasks >50ms", String(result.longTasks.length)],
      [
        "worst long task",
        ms(Math.max(0, ...result.longTasks.map((t) => t.duration))),
      ],
      [
        "input → paint",
        result.inputLatencyMs < 0 ? "n/a" : ms(result.inputLatencyMs),
      ],
      ["heap after load", bytes(result.heap.afterLoad)],
      ["heap after settings ×3", bytes(result.heap.afterSettingsCycles)],
      ["heap after game ×3", bytes(result.heap.afterGameCycles)],
    ],
  );
}

async function main(): Promise<void> {
  console.log(`\nBrowser perf → ${BASE}`);
  console.log(
    `Profiles: ${PROFILE_NAMES.join(", ")}  (host load ${loadAverage1m().toFixed(2)})\n`,
  );

  const all: ProfileResult[] = [];

  for (const name of PROFILE_NAMES) {
    const profile = PROFILES[name];
    if (!profile) {
      console.warn(`Unknown profile "${name}" — skipping`);
      continue;
    }

    const launch = await Chromium.launch({
      allowSoftwareFallback: true,
      windowSize: "1920,1080",
    });

    try {
      const result = await runProfile(profile, launch);
      all.push(result);
      report(result);
    } catch (err) {
      console.error(`\n${name} failed: ${(err as Error).message}`);
      all.push({
        profile: name,
        software: launch.software,
        renderer: launch.browser.renderer,
        nav: {},
        milestones: {},
        script: {},
        frames: {},
        longTasks: [],
        inputLatencyMs: -1,
        heap: { afterLoad: 0, afterSettingsCycles: 0, afterGameCycles: 0 },
        sceneListeners: [],
        hostLoad: { before: 0, after: 0 },
        browserCpuSeconds: 0,
        error: (err as Error).message,
      });
    } finally {
      await launch.browser.close().catch(() => {});
      killTree(launch.proc);
    }
  }

  const file = writeResults("browser", all);
  console.log(`\nResults written to ${file}\n`);

  if (all.some((r) => r.error)) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
