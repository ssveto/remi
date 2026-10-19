// bench/menu-engine-cost.ts
//
// "Test first" for taking the menu off Phaser's critical path.
//
// Answers three questions with measurements rather than estimates:
//
//   1. How long does the engine take to fetch + parse, and how much does the
//      page currently hide that cost by prefetching on idle?
//   2. What breaks if the engine is not started until the player asks for a
//      game? (The OAuth hash capture lives in PreloadScene.)
//   3. Which menu destinations still require the engine today?
//
//   BROWSER_URL=http://127.0.0.1:3311 npx tsx bench/menu-engine-cost.ts
import { Chromium, loadAverage1m, type LaunchResult } from "./lib/cdp";

const BASE = (process.env.BROWSER_URL ?? "http://127.0.0.1:3000").replace(
  /\/$/,
  "",
);

const sleep = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));

const MENU_READY = `(() => {
  const m = performance.getEntriesByName('menu-shell-ready')[0];
  return m ? Math.round(m.startTime) : -1;
})()`;

const ENGINE_READY = `(() => (window.__engineAt > 0 ? window.__engineAt : -1))()`;

/**
 * Records when the engine actually became usable. Polling from Node would
 * measure our own detection latency instead.
 */
const WATCH_SCRIPT = `
(() => {
  window.__engineAt = -1;
  const tick = () => {
    if (window.__engineAt < 0 && window.game && window.game.scene) {
      try {
        const s = window.game.scene.getScene('MenuScene');
        if (s && s.scene.isActive()) window.__engineAt = Math.round(performance.now());
      } catch (e) {}
    }
    if (window.__engineAt < 0) setTimeout(tick, 16);
  };
  tick();
})();
`;

/**
 * Resource timing for the engine. The build emits a tiny `phaser-*.js` stub for
 * the dynamic-import map alongside the real bundle, so report the largest.
 */
const ENGINE_RESOURCE = `(() => {
  const all = performance.getEntriesByType('resource')
    .filter((r) => /phaser-.*\\.js/.test(r.name))
    .sort((a, b) => (b.decodedBodySize || b.transferSize) - (a.decodedBodySize || a.transferSize));
  if (!all.length) return null;
  const e = all[0];
  return {
    name: String(e.name).split('/').pop(),
    start: Math.round(e.startTime),
    duration: Math.round(e.duration),
    transferKB: +(e.transferSize / 1024).toFixed(0),
    decodedKB: +(e.decodedBodySize / 1024).toFixed(0),
    count: all.length,
  };
})()`;

async function boot(
  launch: LaunchResult,
  opts: { blockEngine?: boolean; hash?: string } = {},
): Promise<Chromium> {
  const { browser } = launch;
  await browser.send("Network.enable");
  await browser.send("Performance.enable");
  await browser.send("Page.enable");
  await browser.send("Runtime.enable");
  if (opts.blockEngine) {
    // Block the engine chunk family. Matching a hashed filename would silently
    // stop blocking after any rebuild, which invalidates the whole test.
    await browser.send("Network.setBlockedURLs", {
      urls: ["*phaser-*.js*"],
    });
  }
  await browser.addInitScript(WATCH_SCRIPT);
  await browser.navigate(`${BASE}/${opts.hash ?? ""}`);
  return browser;
}

async function waitMenu(
  browser: Chromium,
  timeoutMs = 15_000,
): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const t = await browser.evaluate<number>(MENU_READY).catch(() => -1);
    if (t > 0) return t;
    await sleep(50);
  }
  return -1;
}

async function waitEngine(
  browser: Chromium,
  timeoutMs = 20_000,
): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const t = await browser.evaluate<number>(ENGINE_READY).catch(() => -1);
    if (t > 0) return t;
    await sleep(50);
  }
  return -1;
}

async function withBrowser<T>(
  fn: (launch: LaunchResult) => Promise<T>,
): Promise<T> {
  const launch = await Chromium.launch({
    allowSoftwareFallback: true,
    windowSize: "1920,1080",
  });
  try {
    return await fn(launch);
  } finally {
    await launch.browser.close().catch(() => {});
    launch.proc.kill("SIGKILL");
  }
}

interface LoadRun {
  menuReady: number;
  engineReady: number;
  chunk: {
    name: string;
    start: number;
    duration: number;
    transferKB: number;
    decodedKB: number;
    count: number;
  } | null;
}

interface WarmResult {
  cold: LoadRun;
  warm: LoadRun;
  clickToSetup: number;
}

/**
 * Engine load, cold then warm, in ONE browser.
 *
 * Each `withBrowser` call starts a new Chromium with its own profile, so
 * comparing "fresh launch" against "fresh launch with cache disabled" measures
 * nothing — both are cold. The honest comparison is a first load followed by a
 * reload in the same profile.
 */
async function scenarioWarm(): Promise<WarmResult> {
  return withBrowser(async (launch) => {
    const browser = await boot(launch);

    const measure = async (): Promise<LoadRun> => {
      // Reset the in-page watcher for the next document.
      const menuReady = await waitMenu(browser);
      const engineReady = await waitEngine(browser);
      const chunk = await browser.evaluate<LoadRun["chunk"]>(ENGINE_RESOURCE);
      return { menuReady, engineReady, chunk };
    };

    const cold = await measure();

    // Reload: the same profile now has the engine in its HTTP cache.
    await browser.send("Page.enable");
    await browser.navigate(`${BASE}/`);
    const warm = await measure();

    // Solo opens a DOM screen now, so this measures the cost of that screen
    // appearing — no engine involved.
    const clickAt = Date.now();
    await browser.evaluate(
      `(() => { document.querySelector('.shell-btn--solo').click(); return true; })()`,
    );
    let clickToSetup = -1;
    for (let i = 0; i < 200; i++) {
      const open = await browser
        .evaluate<boolean>(`!!document.querySelector('.setup-screen')`)
        .catch(() => false);
      if (open) {
        clickToSetup = Date.now() - clickAt;
        break;
      }
      await sleep(10);
    }
    // Leaving it open would affect nothing, but close for a clean state.
    await browser.evaluate(
      `(() => { const b = document.querySelector('.setup-btn--back'); if (b) b.click(); return true; })()`,
    );

    return { cold, warm, clickToSetup };
  });
}

/**
 * Does the OAuth redirect get processed without the engine?
 *
 * Checking that the token *persists* is not a valid probe: a fake token fails
 * `/auth/me`, and the failed-refresh cleanup removes it either way. What the
 * handler uniquely does is consume the hash — `PreloadScene` reads
 * `#accessToken=…` and then strips it from the URL. So the hash surviving is the
 * signal that nobody processed it.
 */
async function scenarioOAuth(blockEngine: boolean): Promise<{
  hashConsumed: boolean;
  hashAtEnd: string;
  menuReady: number;
  engineReady: number;
}> {
  return withBrowser(async (launch) => {
    const browser = await boot(launch, {
      blockEngine,
      hash: "#accessToken=header.payload.signature",
    });
    const menuReady = await waitMenu(browser);
    const engineReady = await waitEngine(browser, blockEngine ? 5000 : 25_000);
    // Give any hash handler every chance to run.
    await sleep(1500);
    const hashAtEnd = await browser.evaluate<string>(`window.location.hash`);
    return {
      hashConsumed: hashAtEnd === "",
      hashAtEnd,
      menuReady,
      engineReady,
    };
  });
}

/** Which menu destinations still need the engine? */
async function scenarioDestinations(): Promise<
  Array<{ name: string; reached: boolean; scene: string }>
> {
  return withBrowser(async (launch) => {
    const browser = await boot(launch, { blockEngine: true });
    await waitMenu(browser);
    // Let the queued engine boot fail so the gate never opens.
    await sleep(1500);

    // Every menu destination is DOM now: each screen must open with the engine
    // blocked, and only starting a match needs it.
    const targets: Array<{
      name: string;
      selector: string;
      /** DOM selector that proves the screen opened, or "" for a scene. */
      dom?: string;
      scene?: string;
    }> = [
      { name: "Solo", selector: ".shell-btn--solo", dom: ".setup-screen" },
      { name: "Online", selector: ".shell-btn--online", dom: ".lobby-screen" },
      {
        name: "Nalog",
        selector: ".shell-btn--settings",
        dom: ".settings-screen",
      },
    ];

    const out: Array<{ name: string; reached: boolean; scene: string }> = [];
    for (const t of targets) {
      await browser.evaluate(
        `(() => { const b = document.querySelector(${JSON.stringify(t.selector)});
               if (b) { b.removeAttribute('data-pending'); b.click(); } return true; })()`,
      );
      let reached = false;
      for (let i = 0; i < 40; i++) {
        reached = await browser
          .evaluate<boolean>(
            t.dom
              ? `!!document.querySelector(${JSON.stringify(t.dom)})`
              : `(() => { const s = window.game && window.game.scene.getScene(${JSON.stringify(t.scene)});
                     return !!s; })()`,
          )
          .catch(() => false);
        if (reached) break;
        await sleep(100);
      }
      out.push({ name: t.name, reached, scene: t.dom ?? t.scene ?? "" });
    }
    return out;
  });
}

async function main(): Promise<void> {
  console.log(
    `\nMenu ↔ engine cost → ${BASE}  (host load ${loadAverage1m().toFixed(2)})\n`,
  );

  // --- 1. cold vs warm engine -----------------------------------------------
  const run = await scenarioWarm();

  // -1 means the engine never became ready: expected now that the menu is DOM
  // and the engine only loads when a match starts.
  const fmt = (v: number): string =>
    v < 0 ? "not loaded (expected)" : `${v}ms`;
  const chunkLine = (c: LoadRun["chunk"]): string =>
    c
      ? `${c.name}: ${c.transferKB}KB transferred / ${c.decodedKB}KB decoded, ${c.duration}ms`
      : "n/a";

  console.log("engine load cost (one browser, cold then reload)");
  console.log(`  menu interactive            ${fmt(run.cold.menuReady)}`);
  console.log(
    `  engine ready (cold cache)   ${fmt(run.cold.engineReady)}  chunk ${chunkLine(run.cold.chunk)}`,
  );
  console.log(
    `  engine ready (warm cache)   ${fmt(run.warm.engineReady)}  chunk ${chunkLine(run.warm.chunk)}`,
  );
  console.log(`  Solo click → setup screen   ${fmt(run.clickToSetup)}`);
  if (run.cold.engineReady < 0) {
    console.log(
      "  → the menu never fetches the engine; it loads when a match starts",
    );
  }
  console.log("");

  // --- 2. OAuth token capture ------------------------------------------------
  const oauthWithEngine = await scenarioOAuth(false);
  const oauthNoEngine = await scenarioOAuth(true);
  console.log("\nOAuth redirect (#accessToken=… in the URL hash)");
  console.log(
    `  engine allowed              hash consumed: ${oauthWithEngine.hashConsumed}`,
  );
  console.log(
    `  engine blocked              hash consumed: ${oauthNoEngine.hashConsumed}`,
  );
  if (!oauthNoEngine.hashConsumed) {
    console.log(
      `                              hash left as ${JSON.stringify(oauthNoEngine.hashAtEnd)}`,
    );
  }

  // --- 3. which destinations need the engine ---------------------------------
  const dests = await scenarioDestinations();
  console.log("\nmenu destinations with the engine blocked");
  for (const d of dests) {
    console.log(
      `  ${d.name.padEnd(8)} → ${d.scene.padEnd(24)} ${d.reached ? "REACHED" : "unreachable"}`,
    );
  }
  console.log("");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
