// bench/icon-graphics-cost.ts
//
// What do the in-game player icons actually cost per frame?
//
// This replaces an earlier, flawed attempt: that one hid object types
// cumulatively (hide A, sample, hide B, sample…) so every delta after the first
// measured "A and B", not "B". Here every variant is measured from the same
// baseline with the previous change restored first.
//
// Nothing in the game is modified: visibility is toggled at runtime and put
// back, so this measures the existing build.
import { Chromium, loadAverage1m } from "./lib/cdp";

const BASE = (process.env.BROWSER_URL ?? "http://127.0.0.1:3000").replace(
  /\/$/,
  "",
);
const SAMPLE_MS = Number(process.env.LOOP_SAMPLE_MS ?? 3500);

const INIT_SCRIPT = `
(() => {
  const p = window.__loop = { frames: 0, sampling: false };
  const tick = () => { if (p.sampling) p.frames++; requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
})();
`;

const sleep = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));

async function waitForScene(browser: Chromium, key: string): Promise<void> {
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    const ok = await browser
      .evaluate<boolean>(
        `(() => { const s = window.game && window.game.scene.getScene('${key}');
               return !!s && s.scene.isActive(); })()`,
      )
      .catch(() => false);
    if (ok) return;
    await sleep(80);
  }
  throw new Error(`scene "${key}" never became active`);
}

async function sample(
  browser: Chromium,
  label: string,
): Promise<{ label: string; script: number; frames: number }> {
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
    script: +(
      (((after.ScriptDuration ?? 0) - (before.ScriptDuration ?? 0)) * 1000) /
      n
    ).toFixed(2),
  };
}

async function main(): Promise<void> {
  console.log(
    `\nIcon Graphics cost → ${BASE}  host load ${loadAverage1m().toFixed(2)}\n`,
  );

  const launch = await Chromium.launch({
    allowSoftwareFallback: true,
    windowSize: "1920,1080",
  });
  const { browser, proc } = launch;

  try {
    await browser.send("Network.enable");
    await browser.send("Performance.enable");
    await browser.send("Page.enable");
    await browser.send("Runtime.enable");
    await browser.addInitScript(INIT_SCRIPT);

    await browser.navigate(`${BASE}/`);
    await sleep(2500);
    // Solo match through the DOM flow.
    await browser.evaluate(
      `(() => { const b = document.querySelector('.shell-btn--solo'); if (b) b.click(); return true; })()`,
    );
    for (let i = 0; i < 100; i++) {
      if (
        await browser.evaluate<boolean>(
          `!!document.querySelector('.setup-btn--start')`,
        )
      )
        break;
      await sleep(100);
    }
    await browser.evaluate(
      `(() => { const b = document.querySelector('.setup-btn--start'); if (b) b.click(); return true; })()`,
    );
    await waitForScene(browser, "GameScene");
    await sleep(2000);

    // ---- inventory: what needs re-tessellating, and how much -------------
    const inventory = await browser.evaluate<{
      graphics: Array<{
        commands: number;
        insideContainer: boolean;
        scene: string;
      }>;
      byType: Record<string, number>;
    }>(`
      (() => {
        const out = [];
        const byType = {};
        for (const scene of window.game.scene.scenes) {
          if (!scene.scene.isActive() || !scene.children) continue;
          const walk = (list, inContainer) => {
            for (const o of list) {
              byType[o.type] = (byType[o.type] || 0) + 1;
              if (o.type === 'Graphics') {
                out.push({
                  commands: o.commandBuffer ? o.commandBuffer.length : 0,
                  insideContainer: inContainer,
                  scene: scene.scene.key,
                });
              }
              if (o.type === 'Container' && o.list) walk(o.list, true);
            }
          };
          walk(scene.children.list, false);
        }
        return { graphics: out, byType };
      })()
    `);

    const totalCommands = inventory.graphics.reduce(
      (n, g) => n + g.commands,
      0,
    );
    console.log("graphics objects in the live display list:");
    for (const g of inventory.graphics) {
      console.log(
        `  ${g.scene.padEnd(10)} ${String(g.commands).padStart(4)} commands${g.insideContainer ? "  (inside a container)" : ""}`,
      );
    }
    console.log(`  → ${totalCommands} commands total, every frame\n`);

    // ---- clean A/B: restore between every variant -------------------------
    const rows = [];

    rows.push(await sample(browser, "baseline (everything)"));

    // Only the Graphics, everything else untouched.
    await browser.evaluate(`
      (() => {
        const hide = (list) => { for (const o of list) {
          if (o.type === 'Graphics') o.setVisible(false);
          if (o.type === 'Container' && o.list) hide(o.list);
        }};
        for (const s of window.game.scene.scenes)
          if (s.scene.isActive() && s.children) hide(s.children.list);
        return true;
      })()
    `);
    rows.push(await sample(browser, "Graphics hidden"));

    await browser.evaluate(`
      (() => {
        const show = (list) => { for (const o of list) {
          if (o.type === 'Graphics') o.setVisible(true);
          if (o.type === 'Container' && o.list) show(o.list);
        }};
        for (const s of window.game.scene.scenes)
          if (s.scene.isActive() && s.children) show(s.children.list);
        return true;
      })()
    `);

    // Only the top-level containers (this is where the player icons live).
    await browser.evaluate(`
      (() => {
        for (const s of window.game.scene.scenes) {
          if (!s.scene.isActive() || !s.children) continue;
          for (const o of s.children.list) if (o.type === 'Container') o.setVisible(false);
        }
        return true;
      })()
    `);
    rows.push(await sample(browser, "top-level containers hidden"));

    await browser.evaluate(`
      (() => {
        for (const s of window.game.scene.scenes) {
          if (!s.scene.isActive() || !s.children) continue;
          for (const o of s.children.list) if (o.type === 'Container') o.setVisible(true);
        }
        return true;
      })()
    `);

    // Floor: the whole display list gone.
    await browser.evaluate(`
      (() => {
        for (const s of window.game.scene.scenes) {
          if (!s.scene.isActive() || !s.children) continue;
          for (const o of s.children.list) if (o.setVisible) o.setVisible(false);
        }
        return true;
      })()
    `);
    rows.push(await sample(browser, "everything hidden (floor)"));

    const base = rows[0];
    console.log("frame cost attribution (each measured against the baseline):");
    console.log(
      "  variant                          frames   script/frame    delta",
    );
    console.log("  " + "─".repeat(70));
    for (const r of rows) {
      const d = r.script - base.script;
      console.log(
        `  ${r.label.padEnd(32)} ${String(r.frames).padStart(4)}   ` +
          `${String(r.script).padStart(8)} ms   ` +
          (r === base ? "—" : `${d >= 0 ? "+" : ""}${d.toFixed(2)} ms`),
      );
    }
    console.log("");
  } finally {
    await browser.close().catch(() => {});
    proc.kill("SIGKILL");
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
