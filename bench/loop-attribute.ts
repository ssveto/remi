// bench/loop-attribute.ts
//
// Where does the per-frame main-thread time actually go?
//
// Same measurement as `game-loop.ts`, but runs the sample window several times
// while switching parts of the frame off. The difference against the full run
// is that part's cost — measured, not inferred from reading the code.
//
//   BROWSER_URL=http://127.0.0.1:3311 npx tsx bench/loop-attribute.ts
import { Chromium, loadAverage1m } from "./lib/cdp";

const BASE = (process.env.BROWSER_URL ?? "http://127.0.0.1:3000").replace(
  /\/$/,
  "",
);
const SAMPLE_MS = Number(process.env.LOOP_SAMPLE_MS ?? 4000);
const SETTLE_MS = 1500;

const INIT_SCRIPT = `
(() => {
  const p = window.__loop = { frames: 0, sampling: false };
  const tick = () => { if (p.sampling) p.frames++; requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
})();
`;

const sleep = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));

async function waitForScene(
  browser: Chromium,
  key: string,
  timeoutMs = 20_000,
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

interface Sample {
  label: string;
  frames: number;
  scriptPerFrame: number;
  taskPerFrame: number;
}

async function sample(browser: Chromium, label: string): Promise<Sample> {
  const before = await browser.performanceMetrics();
  await browser.evaluate(
    `(() => { const p = window.__loop; p.frames = 0; p.sampling = true; return true; })()`,
  );
  await sleep(SAMPLE_MS);
  const after = await browser.performanceMetrics();
  const frames = await browser.evaluate<number>(
    `(() => { const p = window.__loop; p.sampling = false; return p.frames; })()`,
  );
  const n = Math.max(1, frames);
  return {
    label,
    frames,
    scriptPerFrame: +(
      (((after.ScriptDuration ?? 0) - (before.ScriptDuration ?? 0)) * 1000) /
      n
    ).toFixed(2),
    taskPerFrame: +(
      (((after.TaskDuration ?? 0) - (before.TaskDuration ?? 0)) * 1000) /
      n
    ).toFixed(2),
  };
}

async function main(): Promise<void> {
  console.log(
    `\nLoop attribution → ${BASE}  (host load ${loadAverage1m().toFixed(2)})\n`,
  );

  const launch = await Chromium.launch({
    allowSoftwareFallback: true,
    windowSize: "1920,1080",
  });
  const { browser, proc } = launch;

  const rows: Sample[] = [];

  try {
    await browser.send("Network.enable");
    await browser.send("Performance.enable");
    await browser.send("Page.enable");
    await browser.send("Runtime.enable");
    await browser.addInitScript(INIT_SCRIPT);

    await browser.navigate(`${BASE}/`);
    await waitForScene(browser, "MenuScene");
    await browser.evaluate(
      `(() => { const b = document.querySelector('.shell-btn--solo'); if (b) b.click(); return true; })()`,
    );
    await browser.evaluate(
      `(() => { const b = document.querySelector('.setup-btn--start'); if (b) b.click(); return true; })()`,
    );
    await waitForScene(browser, "GameScene");
    await sleep(SETTLE_MS);

    // 1. Full frame.
    rows.push(await sample(browser, "everything"));

    // 2. Backdrop off (star field + glow + mood particles).
    await browser.evaluate(
      `(() => { const gs = window.game.scene.getScene('GameScene');
             if (gs.themeBg) { gs.themeBg.destroy(); gs.themeBg = null; }
             return true; })()`,
    );
    rows.push(await sample(browser, "backdrop off"));

    // 3. Everything else off too: hide the game's display list. What remains is
    //    Phaser's own per-frame cost (loop, input, camera, WebGL clear).
    await browser.evaluate(
      `(() => { const gs = window.game.scene.getScene('GameScene');
             gs.children.list.forEach((c) => c.setVisible && c.setVisible(false));
             gs.cameras.main.setBackgroundColor('rgba(0,0,0,0)');
             return true; })()`,
    );
    rows.push(await sample(browser, "+ all visuals hidden"));

    // 4. Pause the scene entirely: Phaser keeps looping but runs nothing.
    await browser.evaluate(
      `(() => { window.game.scene.getScene('GameScene').scene.pause(); return true; })()`,
    );
    rows.push(await sample(browser, "scene paused"));

    // 5. Pause UIScene as well — the empty-loop floor.
    await browser.evaluate(
      `(() => { window.game.scene.getScene('UIScene').scene.pause(); return true; })()`,
    );
    rows.push(await sample(browser, "all scenes paused"));
  } finally {
    await browser.close().catch(() => {});
    proc.kill("SIGKILL");
  }

  const base = rows[0];
  console.log(
    ["step", "frames", "script ms/frame", "task ms/frame", "vs full"]
      .map((h, i) => h.padEnd(i === 0 ? 22 : 17))
      .join(""),
  );
  console.log("─".repeat(90));
  for (const r of rows) {
    const delta = r.scriptPerFrame - base.scriptPerFrame;
    console.log(
      r.label.padEnd(22) +
        String(r.frames).padEnd(17) +
        String(r.scriptPerFrame).padEnd(17) +
        String(r.taskPerFrame).padEnd(17) +
        (r === base ? "—" : `${delta >= 0 ? "+" : ""}${delta.toFixed(2)} ms`),
    );
  }
  console.log("");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
