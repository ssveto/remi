// bench/icon-bake-probe.ts
//
// How much would baking the static Graphics into textures actually save?
//
// Runtime-only experiment: hide every Graphics object and replace each one with
// a single textured quad of the same size, then re-measure. That is the render
// cost an equivalent baked build would pay (one quad instead of N tessellated
// commands). Nothing in the source is changed.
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
    `\nBake probe → ${BASE}  host load ${loadAverage1m().toFixed(2)}\n`,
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

    const rows = [];
    rows.push(await sample(browser, "baseline (Graphics)"));

    // Replace each Graphics with one textured quad of a similar size.
    const swapped = await browser.evaluate<{
      swapped: number;
      total: number;
      sizes: Array<{ w: number; h: number; cmds: number }>;
    }>(`
      (() => {
        const gs = window.game.scene.getScene('GameScene');
        let swapped = 0;
        let total = 0;
        const sizes = [];

        // Any existing texture works: we are measuring quad cost, not fidelity.
        const key = gs.textures.exists('human_avatar')
          ? 'human_avatar'
          : gs.textures.getTextureKeys().find((k) => {
              const t = gs.textures.get(k).getSourceImage();
              return t && t.width > 0;
            });
        if (!key) return { swapped: 0, total: -1 };

        const replace = (list) => {
          for (const o of list) {
            if (o.type === 'Graphics') {
              total++;
              const b = o.getBounds ? o.getBounds() : null;
              const w = b && b.width > 0 ? b.width : 40;
              const h = b && b.height > 0 ? b.height : 40;
              sizes.push({ w: Math.round(w), h: Math.round(h), cmds: o.commandBuffer ? o.commandBuffer.length : 0 });
              o.setVisible(false);
              const img = gs.add
                .image(o.x || 0, o.y || 0, key)
                .setDisplaySize(w, h)
                .setAlpha(o.alpha ?? 1);
              if (o.parentContainer) {
                o.parentContainer.add(img);
                img.setPosition(o.x || 0, o.y || 0);
              }
              swapped++;
            }
            if (o.type === 'Container' && o.list) replace(o.list);
          }
        };
        replace(gs.children.list);
        return { swapped, total, sizes };
      })()
    `);
    console.log(
      `replaced ${swapped.swapped} of ${swapped.total} Graphics with quads:`,
    );
    for (const s of swapped.sizes ?? []) {
      console.log(`  ${String(s.cmds).padStart(4)} cmds -> ${s.w}x${s.h} quad`);
    }
    console.log("");

    rows.push(await sample(browser, "baked-equivalent (quads)"));

    const base = rows[0];
    console.log("frame cost:");
    console.log("  variant                    frames   script/frame    delta");
    console.log("  " + "─".repeat(64));
    for (const r of rows) {
      const d = r.script - base.script;
      console.log(
        `  ${r.label.padEnd(26)} ${String(r.frames).padStart(4)}   ` +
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
