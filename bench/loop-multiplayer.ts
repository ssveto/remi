// bench/loop-multiplayer.ts
//
// The socket half of the loop question: does processing server state cause
// long tasks during play?
//
// Two real browser clients log in through the dev endpoint, one creates a room
// and the other joins it, then a match is started. Frame metrics and long tasks
// are sampled in the host client while state updates flow.
//
//   BROWSER_URL=http://127.0.0.1:3311 npx tsx bench/loop-multiplayer.ts
import { Chromium, loadAverage1m } from "./lib/cdp";

const BASE = (process.env.BROWSER_URL ?? "http://127.0.0.1:3000").replace(
  /\/$/,
  "",
);
const SAMPLE_MS = Number(process.env.LOOP_SAMPLE_MS ?? 8000);
/**
 * Unique per run. Dev login keys the player on its name, so a name reused from
 * an earlier run is still "in another room" until the idle-room sweep removes
 * it — which silently breaks the join.
 */
const RUN_ID = Date.now().toString(36).slice(-5);
const HOST_NAME = `Host${RUN_ID}`;
const GUEST_NAME = `Guest${RUN_ID}`;

const INIT_SCRIPT = `
(() => {
  const p = window.__loop = {
    frames: 0, sampling: false, longTasks: [], longFrames: [], socketMsgs: [],
  };
  const tick = () => { if (p.sampling) p.frames++; requestAnimationFrame(tick); };
  requestAnimationFrame(tick);

  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries())
        p.longTasks.push({ start: Math.round(e.startTime), duration: Math.round(e.duration) });
    }).observe({ entryTypes: ['longtask'] });
  } catch (e) {}

  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries())
        p.longFrames.push({ duration: Math.round(e.duration),
                            scriptMs: Math.round((e.scripts || []).reduce((n, s) => n + (s.duration || 0), 0)) });
    }).observe({ entryTypes: ['long-animation-frame'] });
  } catch (e) {}

  // Time each inbound server message.
  //
  // socket.io binds its own onpacket handler when the socket is constructed, so
  // patching onpacket later is ignored. onevent is looked up dynamically from
  // onpacket, so shadowing it works. The manager is also re-pointed when the
  // lobby hands the socket to the game scene, so watch for the socket instance
  // changing rather than patching once.
  let patched = null;
  const attach = () => {
    const nm = window.__nm;
    const sock = nm && nm.socket;
    if (sock && sock !== patched) {
      patched = sock;
      const orig = sock.onevent.bind(sock);
      sock.onevent = (packet) => {
        const t0 = performance.now();
        orig(packet);
        if (window.__loop.sampling) {
          window.__loop.socketMsgs.push({
            event: packet && packet.data ? String(packet.data[0]) : '?',
            ms: +(performance.now() - t0).toFixed(2),
          });
        }
      };
      window.__loop.wrapped = true;
    }
    setTimeout(attach, 100);
  };
  attach();

})();
`;

const sleep = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));

async function waitForSelector(
  browser: Chromium,
  selector: string,
  timeoutMs = 20_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await browser
      .evaluate<boolean>(
        `!!document.querySelector(${JSON.stringify(selector)})`,
      )
      .catch(() => false);
    if (ok) return;
    await sleep(50);
  }
  throw new Error(`selector "${selector}" never appeared`);
}

async function waitForScene(
  browser: Chromium,
  key: string,
  timeoutMs = 25_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await browser
      .evaluate<boolean>(
        `(() => { const s = window.game && window.game.scene.getScene('${key}');
               return !!s && s.scene.isActive(); })()`,
      )
      .catch(() => false);
    if (ok) return;
    await sleep(100);
  }
  throw new Error(`scene "${key}" never became active`);
}

async function devLogin(browser: Chromium, name: string): Promise<void> {
  await browser.evaluate(`(async () => {
    const r = await fetch('/api/auth/dev/login', {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ name: ${JSON.stringify(name)} }),
    });
    const d = await r.json();
    if (d.accessToken) localStorage.setItem('accessToken', d.accessToken);
    return r.status;
  })()`);
}

async function main(): Promise<void> {
  console.log(
    `\nMultiplayer loop → ${BASE}  (host load ${loadAverage1m().toFixed(2)})\n`,
  );

  const launches = await Promise.all([
    Chromium.launch({ allowSoftwareFallback: true, windowSize: "1920,1080" }),
    Chromium.launch({ allowSoftwareFallback: true, windowSize: "1280,720" }),
  ]);
  const [host, guest] = launches;

  try {
    for (const l of launches) {
      await l.browser.send("Network.enable");
      await l.browser.send("Performance.enable");
      await l.browser.send("Page.enable");
      await l.browser.send("Runtime.enable");
      await l.browser.addInitScript(INIT_SCRIPT);
    }

    await host.browser.navigate(`${BASE}/`);
    await guest.browser.navigate(`${BASE}/`);
    await sleep(2500);

    await devLogin(host.browser, HOST_NAME);
    await devLogin(guest.browser, GUEST_NAME);

    // Both clients reload so the socket connects with the dev credentials.
    await host.browser.navigate(`${BASE}/`);
    await guest.browser.navigate(`${BASE}/`);
    await waitForScene(host.browser, "MenuScene");
    await waitForScene(guest.browser, "MenuScene");

    // Enter the lobby on both (it is a DOM screen now).
    for (const l of launches) {
      await l.browser.evaluate(
        `(() => { const b = document.querySelector('.shell-btn--online'); if (b) b.click(); return true; })()`,
      );
    }
    await waitForSelector(host.browser, ".lobby-screen");
    await waitForSelector(guest.browser, ".lobby-screen");
    await sleep(1200);

    // Host creates a room through the real form.
    await host.browser.evaluate(`
      (() => {
        const create = [...document.querySelectorAll('.lobby-btn')]
          .find((b) => b.textContent.includes('Kreiraj sobu'));
        if (create) create.click();
        return true;
      })()
    `);
    await waitForSelector(host.browser, "#playerNameInput");
    await sleep(300);
    await host.browser.evaluate(`
      (() => {
        const submit = [...document.querySelectorAll('.lobby-btn')]
          .find((b) => b.textContent.trim() === 'Kreiraj sobu' && b.closest('.lobby-form'));
        if (submit) submit.click();
        return true;
      })()
    `);

    // The room code on screen is the authoritative id.
    let code = "";
    for (let i = 0; i < 60; i++) {
      code = await host.browser
        .evaluate<string>(
          `(() => document.querySelector('.lobby-roomcode__value')?.textContent?.trim() ?? '')()`,
        )
        .catch(() => "");
      if (code && code !== "—") break;
      await sleep(200);
    }
    if (!code || code === "—") throw new Error("host never got a room code");
    console.log(`room code: ${code}`);

    // Guest joins by code.
    await guest.browser.evaluate(`
      (() => {
        const join = [...document.querySelectorAll('.lobby-btn')]
          .find((b) => b.textContent.includes('Pridruži se sobi'));
        if (join) join.click();
        return true;
      })()
    `);
    await waitForSelector(guest.browser, "#roomCodeInput");
    await guest.browser.evaluate(`
      (() => {
        const input = document.querySelector('#roomCodeInput');
        if (input) {
          input.value = ${JSON.stringify(code)};
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }
        const submit = [...document.querySelectorAll('.lobby-btn')]
          .find((b) => b.textContent.trim() === 'Pridruži se sobi' && b.closest('.lobby-form'));
        if (submit) submit.click();
        return true;
      })()
    `);

    // Wait until the host sees both players seated.
    for (let i = 0; i < 60; i++) {
      const count = await host.browser
        .evaluate<number>(`document.querySelectorAll('.lobby-player').length`)
        .catch(() => 0);
      if (count >= 2) break;
      await sleep(200);
    }

    // Both must be seated before the host can start.
    await sleep(600);
    await host.browser.evaluate(`
      (() => {
        const start = document.querySelector('.lobby-btn--start');
        if (start) start.click();
        return true;
      })()
    `);

    const started = await (async () => {
      for (let i = 0; i < 100; i++) {
        const inGame = await host.browser
          .evaluate<boolean>(
            `(() => { const s = window.game.scene.getScene('GameScene');
                   return !!s && s.scene.isActive(); })()`,
          )
          .catch(() => false);
        if (inGame) return true;
        await sleep(200);
      }
      return false;
    })();
    if (!started) {
      console.log(
        `host after start: ${JSON.stringify(await host.browser.evaluate(`window.__diag`))}`,
      );
      throw new Error("host never reached GameScene");
    }

    await waitForScene(guest.browser, "GameScene");
    await sleep(2500);

    // The socket hook lives on the lobby's manager, which the game scene keeps
    // using, but re-point it in case the scene swapped instances.
    await host.browser.evaluate(`(() => {
      const gs = window.game.scene.getScene('GameScene');
      const nm = gs.multiplayerHandler && gs.multiplayerHandler.networkManager
        ? gs.multiplayerHandler.networkManager
        : gs.networkManager;
      if (nm) window.__nm = nm;
      return !!window.__nm;
    })()`);

    const players = await host.browser.evaluate<number>(`
      (() => {
        const gs = window.game.scene.getScene('GameScene');
        const h = gs.multiplayerHandler;
        const st = h && h.getServerState ? h.getServerState() : null;
        return st && st.players ? st.players.length : -1;
      })()
    `);
    console.log(`players in match: ${players}`);
    console.log(
      `socket hook active: ${await host.browser.evaluate(`!!(window.__loop && window.__loop.wrapped)`)}`,
    );

    // --- drive moves so the server actually broadcasts -----------------------
    // Two idle human players generate no traffic; every broadcast under test
    // comes from a real action going through the server and back.
    let actions = 0;
    for (let i = 0; i < 12; i++) {
      const ok = await host.browser
        .evaluate<boolean>(
          `(() => {
          const nm = window.__nm;
          if (!nm) return false;
          try { nm.drawCard(); return true; } catch (e) { return false; }
        })()`,
        )
        .catch(() => false);
      if (ok) actions++;
      await sleep(400);
    }
    console.log(`actions driven: ${actions}`);

    // --- sample the host while the match runs -------------------------------
    const before = await host.browser.performanceMetrics();
    await host.browser.evaluate(
      `(() => { const p = window.__loop;
         p.frames = 0; p.longTasks = []; p.longFrames = []; p.socketMsgs = [];
         p.sampling = true; return true; })()`,
    );
    await sleep(SAMPLE_MS);
    const after = await host.browser.performanceMetrics();
    const sampled = await host.browser.evaluate<{
      frames: number;
      longTasks: Array<{ duration: number }>;
      longFrames: Array<{ duration: number; scriptMs: number }>;
      socketMsgs: Array<{ event: string; ms: number }>;
    }>(
      `(() => { const p = window.__loop; p.sampling = false;
         return { frames: p.frames, longTasks: p.longTasks.slice(),
                  longFrames: p.longFrames.slice(), socketMsgs: p.socketMsgs.slice() }; })()`,
    );

    const frames = Math.max(1, sampled.frames);
    const scriptMs =
      ((after.ScriptDuration ?? 0) - (before.ScriptDuration ?? 0)) * 1000;

    const byEvent = new Map<
      string,
      { n: number; total: number; max: number }
    >();
    for (const m of sampled.socketMsgs) {
      const e = byEvent.get(m.event) ?? { n: 0, total: 0, max: 0 };
      e.n++;
      e.total += m.ms;
      e.max = Math.max(e.max, m.ms);
      byEvent.set(m.event, e);
    }

    console.log(`\nframes rendered          ${sampled.frames}`);
    console.log(`script per frame (mean)  ${(scriptMs / frames).toFixed(2)}ms`);
    console.log(`long tasks > 50ms        ${sampled.longTasks.length}`);
    console.log(`frames over 50ms         ${sampled.longFrames.length}`);
    console.log(`socket messages          ${sampled.socketMsgs.length}\n`);

    if (sampled.socketMsgs.length) {
      console.log("socket dispatch cost:");
      console.log("  event                        n     mean      max");
      for (const [event, e] of [...byEvent.entries()].sort(
        (a, b) => b[1].total - a[1].total,
      )) {
        console.log(
          `  ${event.padEnd(28)} ${String(e.n).padStart(3)}  ${(e.total / e.n).toFixed(2).padStart(7)}ms ${e.max.toFixed(2).padStart(7)}ms`,
        );
      }
    } else {
      console.log("(no socket messages observed during the window)");
    }

    // --- payload + decode cost, independent of the dispatch hook -------------
    // The host already holds the latest server state, so the real payload can
    // be measured directly: its size, and what decoding it costs on the main
    // thread (socket.io parses JSON there before any handler runs).
    const payload = await host.browser.evaluate<{
      bytes: number;
      parseMs: number;
      handlerMs: number;
      samples: number[];
    }>(`
      (() => {
        const gs = window.game.scene.getScene('GameScene');
        const h = gs && gs.multiplayerHandler;
        const st = h && h.getServerState ? h.getServerState() : null;
        if (!st) return { bytes: 0, parseMs: 0, handlerMs: 0 };
        const json = JSON.stringify(st);
        const bytes = json.length;

        // Decode: what socket.io does per message, before handlers.
        const N = 40;
        const t0 = performance.now();
        for (let i = 0; i < N; i++) JSON.parse(json);
        const parseMs = (performance.now() - t0) / N;

        // Handler: the real state-update path. Report the MINIMUM across calls
        // rather than the mean — a loaded host inflates individual samples
        // wildly, and the minimum is the closest to the true cost.
        const fn = h.handleGameStateUpdate || h.applyServerState;
        let handlerMs = 0;
        let samples = [];
        if (typeof fn === 'function') {
          for (let i = 0; i < 8; i++) {
            const obj = JSON.parse(json);
            const t1 = performance.now();
            fn.call(h, obj);
            samples.push(+(performance.now() - t1).toFixed(2));
          }
          handlerMs = Math.min(...samples);
        }
        return { bytes, parseMs: +parseMs.toFixed(3), handlerMs: +handlerMs.toFixed(3), samples };
      })()
    `);

    console.log(
      `\nstate payload            ${(payload.bytes / 1024).toFixed(1)} KB`,
    );
    console.log(`JSON decode (per msg)    ${payload.parseMs}ms`);
    console.log(
      `state handler (per msg)  ${payload.handlerMs}ms  (min of ${payload.samples.length}; ` +
        `all: ${payload.samples.join(", ")})`,
    );
  } finally {
    for (const l of launches) {
      await l.browser.close().catch(() => {});
      l.proc.kill("SIGKILL");
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
