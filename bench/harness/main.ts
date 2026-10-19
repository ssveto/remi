// bench/harness/main.ts
//
// Does the Canvas 2D port of the menu creatures match the Phaser rendering?
//
// The check is deliberately strict: the SAME recorded draw commands are replayed
// through two renderers. Phaser's `Graphics` receives them as method calls; the
// 2D context receives them through `paintPen`. So any difference in the result
// comes from rasterisation, not from different art.
//
// Results are exposed as `window.__results` for the CDP driver.
import Phaser from "phaser";
import { EYE_STYLES } from "../../client/lib/eyes";
import { createEyes } from "../../client/lib/eye-2d";
import { createFamiliar } from "../../client/lib/familiar-2d";
import { SPECIES } from "../../client/lib/familiar";
import { paintPen, setPenJoin, type Command } from "../../client/lib/pen";
import type { Familiar } from "../../client/lib/theme-identity";

const W = 160;
const H = 160;
const BG = 0x101820;

interface DiffStats {
  name: string;
  diffPixels: number;
  totalPixels: number;
  pct: number;
  maxDelta: number;
  meanDelta: number;
  /** Pixels that differ by more than 24/255 — i.e. plausibly visible. */
  strongPixels: number;
  strongPct: number;
  /** Bounding box of strong differences, in canvas px. */
  bbox: { x0: number; y0: number; x1: number; y1: number } | null;
  /**
   * Strong differences that are not explained by a 1px edge shift: for each
   * such pixel, the 3×3 neighbourhood is checked for a matching colour. A
   * non-zero count means an actual shape/colour difference, not antialiasing.
   */
  residualPixels: number;
  /** Canvas `lineJoin` that best reproduces Phaser's stroke for this art. */
  bestJoin?: string;
  /**
   * The same comparison after a 3×3 box blur. Antialiasing differences are
   * sub-pixel and disappear here; a real shape, size or colour difference
   * survives. `blurredMax` is therefore the honest "would a player see it".
   */
  blurredMax: number;
  blurredMean: number;
  /** Pixels whose blurred value differs by more than 8/255 — i.e. noticeable. */
  visiblePixels: number;
}

function paintToPhaser(
  g: Phaser.GameObjects.Graphics,
  commands: readonly Command[],
): void {
  for (const c of commands) {
    switch (c.op) {
      case "fillStyle":
        g.fillStyle(c.color, c.alpha);
        break;
      case "lineStyle":
        g.lineStyle(c.width, c.color, c.alpha);
        break;
      case "circle":
        if (c.mode === "fill") g.fillCircle(c.x, c.y, c.r);
        else g.strokeCircle(c.x, c.y, c.r);
        break;
      case "ellipse":
        g.fillEllipse(c.x, c.y, c.w, c.h);
        break;
      case "rect":
        g.fillRect(c.x, c.y, c.w, c.h);
        break;
      case "rrect":
        g.fillRoundedRect(c.x, c.y, c.w, c.h, c.radius as never);
        break;
      case "triangle":
        g.fillTriangle(c.x1, c.y1, c.x2, c.y2, c.x3, c.y3);
        break;
      case "points":
        if (c.mode === "fill") g.fillPoints(c.pts as never, c.close);
        else g.strokePoints(c.pts as never, c.close, true);
        break;
      case "begin":
        g.beginPath();
        break;
      case "move":
        g.moveTo(c.x, c.y);
        break;
      case "line":
        g.lineTo(c.x, c.y);
        break;
      case "strokePath":
        g.strokePath();
        break;
    }
  }
}

function diff(
  name: string,
  a: Uint8ClampedArray,
  b: Uint8ClampedArray,
): DiffStats {
  let diffPixels = 0;
  let maxDelta = 0;
  let sum = 0;
  let strongPixels = 0;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -1;
  let y1 = -1;
  for (let i = 0; i < a.length; i += 4) {
    let px = 0;
    for (let ch = 0; ch < 3; ch++) {
      const d = Math.abs(a[i + ch] - b[i + ch]);
      sum += d;
      if (d > px) px = d;
    }
    if (px > 0) diffPixels++;
    if (px > 24) {
      strongPixels++;
      const idx = i / 4;
      const x = idx % W;
      const y = Math.floor(idx / W);
      if (x < x0) x0 = x;
      if (y < y0) y0 = y;
      if (x > x1) x1 = x;
      if (y > y1) y1 = y;
    }
    if (px > maxDelta) maxDelta = px;
  }
  const totalPixels = a.length / 4;

  // Second pass: is every strong difference just an edge one pixel out of place?
  const THRESHOLD = 24;
  let residualPixels = 0;
  const pixelDiff = (i: number, j: number): number => {
    let px = 0;
    for (let ch = 0; ch < 3; ch++) {
      const d = Math.abs(a[i + ch] - b[j + ch]);
      if (d > px) px = d;
    }
    return px;
  };
  for (let i = 0; i < a.length; i += 4) {
    if (pixelDiff(i, i) <= THRESHOLD) continue;
    const idx = i / 4;
    const x = idx % W;
    const y = Math.floor(idx / W);
    let matched = false;
    for (let dy = -1; dy <= 1 && !matched; dy++) {
      const ny = y + dy;
      if (ny < 0 || ny >= H) continue;
      for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx;
        if (nx < 0 || nx >= W) continue;
        if (pixelDiff(i, (ny * W + nx) * 4) <= THRESHOLD) {
          matched = true;
          break;
        }
      }
    }
    if (!matched) residualPixels++;
  }

  return {
    name,
    diffPixels,
    totalPixels,
    pct: +((diffPixels / totalPixels) * 100).toFixed(2),
    maxDelta,
    meanDelta: +(sum / totalPixels / 3).toFixed(3),
    strongPixels,
    strongPct: +((strongPixels / totalPixels) * 100).toFixed(2),
    bbox: x1 >= 0 ? { x0, y0, x1, y1 } : null,
    residualPixels,
    ...blurredDiff(a, b),
  };
}

/** 3×3 box blur per channel, then compare. */
function blurredDiff(
  a: Uint8ClampedArray,
  b: Uint8ClampedArray,
): { blurredMax: number; blurredMean: number; visiblePixels: number } {
  const blur = (src: Uint8ClampedArray): Float32Array => {
    const out = new Float32Array(src.length / 4);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        let r = 0;
        let g = 0;
        let bl = 0;
        let n = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= H) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx;
            if (nx < 0 || nx >= W) continue;
            const i = (ny * W + nx) * 4;
            r += src[i];
            g += src[i + 1];
            bl += src[i + 2];
            n++;
          }
        }
        const o = y * W + x;
        out[o * 3] = r / n;
        out[o * 3 + 1] = g / n;
        out[o * 3 + 2] = bl / n;
      }
    }
    return out;
  };

  const ba = blur(a);
  const bb = blur(b);
  let max = 0;
  let sum = 0;
  let visiblePixels = 0;
  for (let i = 0; i < ba.length; i++) {
    const d = Math.abs(ba[i] - bb[i]);
    sum += d;
    if (d > max) max = d;
    if (d > 8) visiblePixels++;
  }
  return {
    blurredMax: +max.toFixed(1),
    blurredMean: +(sum / ba.length).toFixed(3),
    visiblePixels: Math.round(visiblePixels / 3),
  };
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

class HarnessScene extends Phaser.Scene {
  constructor() {
    super({ key: "harness" });
  }
}

async function main(): Promise<void> {
  const canvas2d = document.getElementById("canvas2d") as HTMLCanvasElement;
  const diffCanvas = document.getElementById("diff") as HTMLCanvasElement;
  const ctx = canvas2d.getContext("2d", { willReadFrequently: true })!;
  const dctx = diffCanvas.getContext("2d")!;

  const game = new Phaser.Game({
    type: Phaser.WEBGL,
    width: W,
    height: H,
    backgroundColor: BG,
    banner: false,
    parent: "phaser-host",
    render: {
      preserveDrawingBuffer: true,
      antialias: true,
      roundPixels: false,
    },
    scale: { mode: Phaser.Scale.NONE },
    scene: [HarnessScene],
  });

  await new Promise<void>((resolve) =>
    game.events.once("ready", () => resolve()),
  );

  // Wait for the scene to finish `create` — the game is ready a tick earlier.
  let scene: Phaser.Scene | undefined;
  for (let i = 0; i < 200; i++) {
    scene = game.scene?.scenes?.[0];
    if (scene && scene.sys.settings.status === Phaser.Scenes.RUNNING) break;
    await sleep(50);
  }
  if (!scene) throw new Error("scene never started");

  const container = scene.add.container(W / 2, H / 2);

  /** Rebuild the Phaser side from recorded commands, then let it render. */
  const renderPhaser = async (
    layers: ReturnType<ReturnType<typeof createEyes>[number]["layers"]>,
  ): Promise<void> => {
    container.removeAll(true);
    for (const layer of layers) {
      const g = scene.add.graphics();
      paintToPhaser(g, layer.commands);
      g.setPosition(layer.x, layer.y)
        .setRotation(layer.rotation)
        .setScale(layer.scale)
        .setAlpha(layer.alpha);
      container.add(g);
    }
    await sleep(80);
  };

  const readPhaser = (): Uint8ClampedArray => {
    const grab = document.createElement("canvas");
    grab.width = W;
    grab.height = H;
    const g = grab.getContext("2d", { willReadFrequently: true })!;
    g.drawImage(game.canvas, 0, 0, W, H);
    return g.getImageData(0, 0, W, H).data;
  };

  const readCanvas = (): Uint8ClampedArray => ctx.getImageData(0, 0, W, H).data;

  const results: DiffStats[] = [];
  const out = document.getElementById("out")!;

  /** Which Canvas lineJoin best matches Phaser for this art? */
  const bestJoin = async (
    art: {
      draw: (
        c: CanvasRenderingContext2D,
        x: number,
        y: number,
        s?: number,
      ) => void;
    },
    phaserPixels: Uint8ClampedArray,
  ): Promise<string> => {
    let best = "bevel";
    let bestScore = Infinity;
    for (const join of ["miter", "bevel", "round"] as CanvasLineJoin[]) {
      setPenJoin(join);
      ctx.fillStyle = "#101820";
      ctx.fillRect(0, 0, W, H);
      art.draw(ctx, W / 2, H / 2, 1);
      const d = diff("tmp", phaserPixels, readCanvas());
      if (d.residualPixels < bestScore) {
        bestScore = d.residualPixels;
        best = join;
      }
    }
    setPenJoin("bevel");
    return best;
  };

  // ── eyes ────────────────────────────────────────────────────────────────
  for (const style of EYE_STYLES) {
    const [eye] = createEyes({ style, radius: 43, lidColor: 0x151a2b });
    const layers = eye.layers();

    await renderPhaser(layers);
    const phaserPixels = readPhaser();

    ctx.fillStyle = "#101820";
    ctx.fillRect(0, 0, W, H);
    eye.draw(ctx, W / 2, H / 2, 1);
    const canvasPixels = readCanvas();

    const d = diff(style.id, phaserPixels, canvasPixels);
    d.bestJoin = await bestJoin(eye, phaserPixels);
    results.push(d);

    const img = new ImageData(new Uint8ClampedArray(canvasPixels), W, H);
    diffCanvas.width = W;
    const amp = new Uint8ClampedArray(phaserPixels.length);
    for (let i = 0; i < amp.length; i += 4) {
      for (let ch = 0; ch < 3; ch++) {
        amp[i + ch] = Math.min(
          255,
          Math.abs(phaserPixels[i + ch] - canvasPixels[i + ch]) * 8,
        );
      }
      amp[i + 3] = 255;
    }
    dctx.putImageData(new ImageData(amp, W, H), 0, 0);
    void img;

    out.textContent =
      `eyes: ${style.id} …\n` +
      results
        .map(
          (r) =>
            `${r.name.padEnd(14)} ${r.pct.toFixed(2)}% diff, max ${r.maxDelta}`,
        )
        .join("\n");
  }

  // ── companions ──────────────────────────────────────────────────────────
  for (const species of Object.keys(SPECIES) as Familiar[]) {
    const pet = createFamiliar({ species, radius: 26 });
    const layers = pet.layers();

    await renderPhaser(layers);
    const phaserPixels = readPhaser();

    ctx.fillStyle = "#101820";
    ctx.fillRect(0, 0, W, H);
    pet.draw(ctx, W / 2, H / 2, 1);
    const canvasPixels = readCanvas();

    const d = diff(`pet:${species}`, phaserPixels, canvasPixels);
    d.bestJoin = await bestJoin(pet, phaserPixels);
    results.push(d);
  }

  ctx.fillStyle = "#101820";
  ctx.fillRect(0, 0, W, H);

  const summary = {
    renderer: (() => {
      const gl = (game.renderer as Phaser.Renderer.WebGL.WebGLRenderer).gl;
      const ext = gl.getExtension("WEBGL_debug_renderer_info");
      return ext
        ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL))
        : "unknown";
    })(),
    eyeStyles: EYE_STYLES.length,
    species: Object.keys(SPECIES).length,
    results,
    worstPct: Math.max(...results.map((r) => r.pct)),
    worstMaxDelta: Math.max(...results.map((r) => r.maxDelta)),
    worstStrongPct: Math.max(...results.map((r) => r.strongPct)),
    worstStrong: Math.max(...results.map((r) => r.strongPixels)),
    joinTally: results.reduce<Record<string, number>>((acc, r) => {
      const j = r.bestJoin ?? "?";
      acc[j] = (acc[j] ?? 0) + 1;
      return acc;
    }, {}),
    totalResidual: results.reduce((n, r) => n + r.residualPixels, 0),
    worstResidual: Math.max(...results.map((r) => r.residualPixels)),
    worstBlurredMax: Math.max(...results.map((r) => r.blurredMax)),
    worstBlurredMean: Math.max(...results.map((r) => r.blurredMean)),
    totalVisible: results.reduce((n, r) => n + r.visiblePixels, 0),
    worstVisible: Math.max(...results.map((r) => r.visiblePixels)),
  };

  (window as unknown as { __results: unknown }).__results = summary;
  out.textContent =
    `renderer: ${summary.renderer}\n` +
    `worst: ${summary.worstPct}% pixels, max channel delta ${summary.worstMaxDelta}\n` +
    `worst strong: ${summary.worstStrong} px (>24 delta)\n` +
    `unexplained after 1px tolerance: ${summary.totalResidual} px total, ` +
    `worst ${summary.worstResidual} in one style\n` +
    `after 3x3 blur: worst max ${summary.worstBlurredMax}/255, ` +
    `worst mean ${summary.worstBlurredMean}\n\n` +
    results
      .map(
        (r) =>
          `${r.name.padEnd(14)} ${r.pct.toFixed(2).padStart(6)}% px  ` +
          `residual ${String(r.residualPixels).padStart(3)}  ` +
          `join ${String(r.bestJoin).padEnd(6)}  ` +
          `visible ${String(r.visiblePixels).padStart(4)}  ` +
          `blur max ${String(r.blurredMax).padStart(5)}  ` +
          `blur mean ${r.blurredMean.toFixed(3)}`,
      )
      .join("\n");
}

void main().catch((err) => {
  const detail =
    err instanceof Error ? (err.stack ?? err.message) : String(err);
  (window as unknown as { __error: string }).__error = detail;
  document.getElementById("out")!.textContent = `ERROR: ${detail}`;
});
