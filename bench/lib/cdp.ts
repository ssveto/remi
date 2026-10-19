// bench/lib/cdp.ts
//
// Minimal Chrome DevTools Protocol client for the browser perf tier.
//
// Deliberately dependency-free: it launches the system Chromium, waits for the
// "DevTools listening on ws://..." line, attaches to the blank page target and
// speaks plain CDP over a WebSocket.
//
// CPU hygiene: callers must always `close()` in a finally block. `launch()`
// also watches for the child exiting so a failed run cannot leave it orphaned.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface ChromiumOptions {
  /** Prefer hardware GL; fall back to SwiftShader when it fails. */
  allowSoftwareFallback?: boolean;
  windowSize?: string;
  /** Extra Chromium flags (advanced). */
  extraArgs?: string[];
  /** Port for remote debugging (0 = let Chromium choose). */
  port?: number;
}

export interface LaunchResult {
  browser: Chromium;
  proc: ChildProcess;
  port: number;
  /** True when SwiftShader had to be used (results are CPU-bound). */
  software: boolean;
  args: string[];
}

interface Pending {
  resolve: (value: any) => void;
  reject: (reason: Error) => void;
}

const LAUNCH_TIMEOUT_MS = 20_000;
/** Hard cap on a browser's lifetime so a stuck run cannot leak a tree. */
const MAX_LIFETIME_MS = Number(process.env.CHROMIUM_MAX_LIFETIME_MS ?? 600_000);

const liveChildren = new Set<ChildProcess>();
const tempDirs = new Set<string>();

process.once("exit", () => {
  for (const proc of liveChildren) killTree(proc);
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

/** Kill the browser and every renderer/utility it spawned. */
export function killTree(proc: ChildProcess): void {
  if (!proc.pid) return;
  try {
    process.kill(-proc.pid, "SIGKILL");
  } catch {
    /* group already gone */
  }
  try {
    proc.kill("SIGKILL");
  } catch {
    /* already gone */
  }
}

function cleanupProfile(dir: string): void {
  tempDirs.delete(dir);
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
}

function baseArgs(
  port: number,
  windowSize: string,
  profileDir: string,
  extra: string[],
): string[] {
  return [
    "--headless=new",
    `--remote-debugging-port=${port}`,
    // Unique per launch: a shared profile dir means a second run attaches to
    // the first browser (and both fight over the same debugging port).
    `--user-data-dir=${profileDir}`,
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-background-networking",
    "--disable-component-update",
    // Cap renderer processes; each one is ~200MB on SwiftShader.
    "--renderer-process-limit=2",
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows",
    "--mute-audio",
    // Let the harness force GC before heap samples (bench/browser-perf.ts).
    "--js-flags=--expose-gc",
    `--window-size=${windowSize}`,
    ...extra,
    "about:blank",
  ];
}

/** True when the renderer runs on the CPU rather than a GPU. */
export function isSoftwareRenderer(renderer: string): boolean {
  return /swiftshader|llvmpipe|software|no-webgl|unknown/i.test(renderer);
}

/** Ask the browser which renderer it actually got. */
async function detectRenderer(browser: Chromium): Promise<string> {
  const result = await browser.evaluate(
    `(() => {
    try {
      const canvas = document.createElement('canvas');
      const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
      if (!gl) return 'no-webgl';
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      return ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : 'unknown';
    } catch (e) { return 'error: ' + e.message; }
  })()`,
    { awaitPromise: false },
  );
  return String(result ?? "unknown");
}

export class Chromium {
  private nextId = 0;
  private pending = new Map<number, Pending>();
  private ws: WebSocket;
  private closed = false;
  /** Renderer string reported by WebGL, e.g. "ANGLE (…)" or "SwiftShader". */
  renderer = "unknown";

  constructor(
    private wsUrl: string,
    private profileDir?: string,
  ) {
    this.ws = new WebSocket(wsUrl);
  }

  static async launch(options: ChromiumOptions = {}): Promise<LaunchResult> {
    const windowSize = options.windowSize ?? "1920,1080";
    const port = options.port ?? 0;

    /**
     * GL backends to try, best first. Headless Chromium defaults to SwiftShader
     * (software) even when a GPU exists; ANGLE/Vulkan reaches the real device.
     */
    const GL_CANDIDATES: string[][] = [
      ["--use-gl=angle", "--use-angle=vulkan"],
      ["--use-gl=angle", "--use-angle=gl-egl"],
      [],
      ["--use-gl=angle", "--use-angle=swiftshader"],
    ];

    const attempt = (glArgs: string[]): Promise<LaunchResult> =>
      new Promise((resolve, reject) => {
        const profileDir = mkdtempSync(join(tmpdir(), "remi-cdp-"));
        tempDirs.add(profileDir);

        const args = baseArgs(port, windowSize, profileDir, glArgs).concat(
          options.extraArgs ?? [],
        );

        const proc = spawn("chromium", args, {
          stdio: ["ignore", "ignore", "pipe"],
          // Own process group, so killTree() can take renderers down with it.
          detached: true,
        });

        let lifetime: ReturnType<typeof setTimeout> | undefined;
        liveChildren.add(proc);
        proc.once("exit", () => {
          liveChildren.delete(proc);
          if (lifetime) clearTimeout(lifetime);
          cleanupProfile(profileDir);
        });

        let settled = false;
        let stderr = "";
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          killTree(proc);
          reject(new Error(`Chromium did not start in time.\n${stderr}`));
        }, LAUNCH_TIMEOUT_MS);

        proc.stderr?.on("data", (chunk: Buffer) => {
          const text = chunk.toString();
          stderr += text;
          const match = /DevTools listening on (ws:\/\/\S+)/.exec(text);
          if (!match || settled) return;
          settled = true;
          clearTimeout(timer);

          const browserPort = Number(new URL(match[1]).port);
          // The browser-level socket can drive targets, but attaching to the
          // page directly gives us Runtime/Page without an extra hop.
          fetch(`http://127.0.0.1:${browserPort}/json/list`)
            .then((res) => res.json())
            .then(
              async (
                targets: Array<{ type: string; webSocketDebuggerUrl: string }>,
              ) => {
                const page = targets.find((t) => t.type === "page");
                if (!page) throw new Error("No page target found");
                const browser = new Chromium(
                  page.webSocketDebuggerUrl,
                  profileDir,
                );
                await browser.connect();
                browser.renderer = await detectRenderer(browser);
                lifetime = setTimeout(() => killTree(proc), MAX_LIFETIME_MS);
                lifetime.unref();
                resolve({
                  browser,
                  proc,
                  port: browserPort,
                  software: isSoftwareRenderer(browser.renderer),
                  args,
                });
              },
            )
            .catch(reject);
        });

        proc.on("error", (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          killTree(proc);
          reject(err);
        });

        proc.on("exit", (code) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(new Error(`Chromium exited early (${code}).\n${stderr}`));
        });
      });

    let lastResult: LaunchResult | null = null;

    for (const glArgs of GL_CANDIDATES) {
      let result: LaunchResult;
      try {
        result = await attempt(glArgs);
      } catch {
        // Backend unavailable (e.g. no Vulkan); try the next one.
        continue;
      }

      if (!result.software) return result;

      // Keep the software result in case nothing better is available.
      if (lastResult) {
        await lastResult.browser.close().catch(() => {});
        killTree(lastResult.proc);
      }
      lastResult = result;
    }

    if (!lastResult)
      throw new Error("Chromium could not start with any GL backend");

    if (options.allowSoftwareFallback === false) {
      await lastResult.browser.close().catch(() => {});
      killTree(lastResult.proc);
      throw new Error(
        `No hardware WebGL available (renderer: ${lastResult.browser.renderer}). ` +
          `Pass allowSoftwareFallback: true to accept CPU-bound results.`,
      );
    }
    return lastResult;
  }

  private connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const onError = (): void => reject(new Error("CDP socket failed"));
      this.ws.addEventListener("open", () => {
        this.ws.removeEventListener("error", onError);
        resolve();
      });
      this.ws.addEventListener("error", onError);
      this.ws.addEventListener("message", (event) => {
        let msg: any;
        try {
          msg = JSON.parse(String(event.data));
        } catch {
          return;
        }
        if (typeof msg.id !== "number") return;
        const pending = this.pending.get(msg.id);
        if (!pending) return;
        this.pending.delete(msg.id);
        if (msg.error) pending.reject(new Error(JSON.stringify(msg.error)));
        else pending.resolve(msg.result);
      });
    });
  }

  send<T = any>(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<T> {
    if (this.closed) return Promise.reject(new Error("CDP is closed"));
    const id = ++this.nextId;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  /** Evaluate an expression in the page and return its value. */
  async evaluate<T = unknown>(
    expression: string,
    options: { awaitPromise?: boolean } = {},
  ): Promise<T> {
    let result: {
      result: { value?: T; description?: string };
      exceptionDetails?: { text: string; exception?: { description?: string } };
    };
    try {
      result = await this.send("Runtime.evaluate", {
        expression,
        returnByValue: true,
        awaitPromise: options.awaitPromise ?? true,
      });
    } catch (err) {
      const snippet = expression.replace(/\s+/g, " ").slice(0, 100);
      throw new Error(`CDP evaluate failed near: ${snippet}\ncause: ${err}`);
    }
    if (result.exceptionDetails) {
      throw new Error(
        result.exceptionDetails.exception?.description ??
          result.exceptionDetails.text,
      );
    }
    return result.result.value as T;
  }

  /** Inject a script that runs before every navigation. */
  async addInitScript(source: string): Promise<void> {
    await this.send("Page.addScriptToEvaluateOnNewDocument", { source });
  }

  async navigate(url: string): Promise<void> {
    await this.send("Page.navigate", { url });
  }

  /** CDP Performance metrics (ScriptDuration etc.), in seconds. */
  async performanceMetrics(): Promise<Record<string, number>> {
    const { metrics } = await this.send<{
      metrics: Array<{ name: string; value: number }>;
    }>("Performance.getMetrics");
    return Object.fromEntries(metrics.map((m) => [m.name, m.value]));
  }

  /**
   * CPU seconds consumed by the browser **process tree**.
   *
   * Chromium spawns renderer/GPU/utility children; measuring only the parent
   * under-reports by an order of magnitude (the renderer does the work).
   */
  cpuSeconds(proc: ChildProcess): number {
    if (!proc.pid) return 0;

    const ticks = (pid: number): number => {
      try {
        const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
        const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
        // utime/stime are fields 14/15 in proc(5); 0-indexed after `comm`.
        const utime = Number(fields[11]) || 0;
        const stime = Number(fields[12]) || 0;
        return utime + stime;
      } catch {
        return 0;
      }
    };

    const children = (pid: number): number[] => {
      const pids: number[] = [];
      try {
        const tasks = readdirSync(`/proc/${pid}/task`);
        for (const task of tasks) {
          try {
            const raw = readFileSync(
              `/proc/${pid}/task/${task}/children`,
              "utf8",
            ).trim();
            if (!raw) continue;
            for (const child of raw.split(/\s+/)) {
              const value = Number(child);
              if (Number.isFinite(value)) pids.push(value);
            }
          } catch {
            /* task vanished */
          }
        }
      } catch {
        /* process gone */
      }
      return pids;
    };

    const walk = (pid: number, depth: number): number => {
      if (depth > 6) return 0;
      let total = ticks(pid);
      for (const child of children(pid)) total += walk(child, depth + 1);
      return total;
    };

    return walk(proc.pid, 0) / 100; // USER_HZ is 100 on Linux
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    try {
      this.ws.close();
    } catch {
      /* already gone */
    }
    for (const [, pending] of this.pending) {
      pending.reject(new Error("CDP closed"));
    }
    this.pending.clear();
    if (this.profileDir) cleanupProfile(this.profileDir);
  }
}

/** Host load average (1 minute), for annotating results. */
export function loadAverage1m(): number {
  try {
    const raw = readFileSync("/proc/loadavg", "utf8").trim().split(" ");
    return Number(raw[0]) || 0;
  } catch {
    return 0;
  }
}
