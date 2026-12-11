// client/lib/backdrop-2d.ts
//
// The menu backdrop, rendered with Canvas 2D instead of Phaser.
//
// Why this exists: the menu is DOM (menu-shell.ts) and paints in ~300ms, but the
// backdrop lived in the Phaser scene and only appeared once the 1.2MB engine had
// parsed (~2.6s). That left a starless gap. Everything the backdrop draws —
// gradient, radial glow, twinkling stars, drifting ambience — is plain 2D work,
// so it moves here and the menu looks finished immediately.
//
// Deliberately Phaser-free. The recipes come from ambience-spec.ts, shared with
// the Phaser renderer (theme-background.ts) so the two cannot drift.
import {
  BACKDROP_MOTION,
  MOODS,
  type MoodColorRole,
  type MoodShape,
  type MoodSpec,
} from "./ambience-spec";
import {
  getActivePalette,
  getLightModeAmount,
  hex,
  mix,
  rgbaCss,
} from "./palette";
import { themeIdentity, type Ambience } from "./theme-identity";
import { decorBudgetFactor, devicePerfTier } from "./utils";
import type { Pt } from "./pen";

/**
 * Extra content painted on top of the backdrop, in the same canvas and the same
 * CSS-pixel space. The menu uses it for the crest, gaze wisp, eyes and
 * companion, which keeps them on one surface (and below the engine's canvas).
 */
export interface Backdrop2DOverlay {
  resize?(width: number, height: number): void;
  /** `time` is the rAF clock in ms; `pointer` is in CSS px. */
  update?(time: number, delta: number, pointer: Pt): void;
  paint(ctx: CanvasRenderingContext2D, time: number): void;
}

export interface Backdrop2D {
  /** Resize to the viewport, in CSS px. */
  resize(width: number, height: number): void;
  /** Re-read the palette (theme or brightness change) and repaint. */
  refresh(): void;
  /** Feed the pointer position (viewport CSS px) for parallax. */
  pointer(x: number, y: number): void;
  /** Stop or resume the animation (e.g. when the menu is hidden). */
  setRunning(running: boolean): void;
  /**
   * Show or hide the canvas. Hidden while the menu is not on screen, so the
   * transparent game canvas never reveals this layer underneath.
   */
  setVisible(visible: boolean): void;
  /** Attach the menu's creatures; `null` detaches them. */
  setOverlay(overlay: Backdrop2DOverlay | null): void;
  destroy(): void;
}

export interface Backdrop2DOptions {
  /** Star count before the capability budget is applied. Default 54. */
  stars?: number;
  /** Override the active theme's ambience. `false` disables the layer. */
  mood?: Ambience | "auto" | false;
  /** Override the accent (defaults to the active palette's primary). */
  accent?: number;
  /** Drawn on top of the backdrop, same canvas. */
  overlay?: Backdrop2DOverlay;
}

/**
 * The backdrop currently attached to the page.
 *
 * Scenes need to refresh it when the theme or brightness changes (the theme
 * popup lives in Phaser), and importing Phaser here is forbidden, so it is
 * published through this module-level handle instead of being threaded through
 * the game config.
 */
let activeBackdrop: Backdrop2D | null = null;

export function getActiveBackdrop(): Backdrop2D | null {
  return activeBackdrop;
}

interface Star {
  nx: number;
  ny: number;
  radius: number;
  phase: number;
  speed: number;
  ampX: number;
  ampY: number;
  depth: number;
  alphaLow: number;
  alphaHigh: number;
  twinkleSpeed: number;
  twinklePhase: number;
}

interface Particle {
  nx: number;
  ny: number;
  vx: number;
  vy: number;
  depth: number;
  baseAlpha: number;
  phase: number;
  swayAmp: number;
  swayAmpY: number;
  swaySpeed: number;
  twinkle: boolean;
  twinkleSpeed: number;
  shape: MoodShape;
  fill: MoodColorRole;
  wrap: "y" | "xy";
  radius: number;
  rotation: number;
}

const rand = (min: number, max: number): number =>
  min + Math.random() * (max - min);
const randInt = (min: number, max: number): number =>
  Math.floor(rand(min, max + 1));

/** Resolve a mood particle's colour from the live theme accent. */
function moodColor(role: MoodColorRole, accent: number): number {
  switch (role) {
    case "white":
      return mix(0xffffff, accent, 0.22);
    case "warm":
      return mix(0xff9a3c, accent, 0.35);
    case "cool":
      return mix(0x9fe8ff, accent, 0.4);
    default:
      return accent;
  }
}

export function createBackdrop2D(
  host: HTMLElement,
  options: Backdrop2DOptions = {},
): Backdrop2D {
  const canvas = document.createElement("canvas");
  canvas.setAttribute("aria-hidden", "true");
  canvas.dataset.role = "menu-backdrop";
  Object.assign(canvas.style, {
    position: "fixed",
    inset: "0",
    width: "100%",
    height: "100%",
    pointerEvents: "none",
    // Below Phaser's canvas (which comes later in the DOM) but above the page
    // background, so the transparent menu scene shows this through.
    zIndex: "0",
  });
  // First child: Phaser appends its canvas after this, so it paints on top.
  host.prepend(canvas);

  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw new Error("2D canvas unavailable");

  const reducedMotion =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  let width = 0;
  let height = 0;
  let dpr = 1;

  let palette = getActivePalette();
  let accent = options.accent ?? palette.primary;
  let lightAmount = getLightModeAmount();

  let stars: Star[] = [];
  let particles: Particle[] = [];
  let spec: MoodSpec | null = null;

  let overlay: Backdrop2DOverlay | null = options.overlay ?? null;
  /** Last pointer position in CSS px, for the overlay. */
  const pointerCss: Pt = {
    x: window.innerWidth / 2,
    y: window.innerHeight / 2,
  };
  let moodSpecColor = accent;

  const parallax = { x: 0, y: 0 };
  const target = { x: 0, y: 0 };
  let raf: number | null = null;
  let elapsed = 0;
  let lastFrame = 0;
  let destroyed = false;
  let running = false;
  let visible = true;
  let wantedRunning = false;

  // Cached per-theme / per-size painting state so paintFrame avoids allocating
  // gradients, colour strings, and DOM style mutations every frame.
  let baseGradient: CanvasGradient | null = null;
  let starColorCss = hex(mix(0xffffff, accent, 0.3));
  let moodColorCss = hex(accent);
  let glowSprite: OffscreenCanvas | null = null;
  let glowSpriteAccent = -1;

  function rebuildThemeCaches(): void {
    starColorCss = hex(mix(0xffffff, accent, 0.3));
    moodColorCss = hex(moodSpecColor);
    canvas.style.backgroundColor = hex(mix(palette.base, accent, 0.07));
    rebuildBaseGradient();
    rebuildGlowSprite();
  }

  function rebuildBaseGradient(): void {
    if (width <= 0 || height <= 0) {
      baseGradient = null;
      return;
    }
    const gradient = ctx!.createLinearGradient(0, 0, 0, height);
    gradient.addColorStop(0, hex(mix(palette.base, accent, 0.1)));
    gradient.addColorStop(0.55, hex(mix(palette.base, accent, 0.32)));
    gradient.addColorStop(1, hex(mix(palette.base, accent, 0.06)));
    baseGradient = gradient;
  }

  function rebuildGlowSprite(): void {
    if (typeof OffscreenCanvas === "undefined") {
      glowSprite = null;
      return;
    }
    if (glowSprite && glowSpriteAccent === accent) return;
    const size = 256;
    const offscreen = new OffscreenCanvas(size, size);
    const octx = offscreen.getContext("2d");
    if (!octx) {
      glowSprite = null;
      return;
    }
    const radius = size / 2;
    const glow = octx.createRadialGradient(
      radius,
      radius,
      0,
      radius,
      radius,
      radius,
    );
    glow.addColorStop(0, rgbaCss(accent, 0.45));
    glow.addColorStop(0.45, rgbaCss(accent, 0.14));
    glow.addColorStop(1, "rgba(0, 0, 0, 0)");
    octx.fillStyle = glow;
    octx.fillRect(0, 0, size, size);
    glowSprite = offscreen;
    glowSpriteAccent = accent;
  }

  // ── Scene construction ────────────────────────────────────────────────────

  function buildStars(): void {
    const budget = decorBudgetFactor();
    const requested = options.stars ?? 54;
    const count = Math.max(
      Math.round(BACKDROP_MOTION.starCountMin * budget),
      Math.round(requested * budget),
    );

    stars = Array.from({ length: count }, () => {
      const alphaLow = rand(0.2, 0.45);
      const alphaHigh = rand(0.55, 1);
      return {
        nx: Math.random(),
        ny: Math.random(),
        radius: rand(1.4, 3.2),
        phase: rand(0, Math.PI * 2),
        speed: rand(0.05, 0.16),
        ampX: rand(6, 20),
        ampY: rand(5, 15),
        depth: rand(0.3, 1),
        alphaLow,
        alphaHigh,
        // Same curve the old Sine.easeInOut yoyo traced.
        twinkleSpeed: Math.PI / (randInt(1400, 3200) / 1000),
        twinklePhase: rand(0, Math.PI * 2),
      };
    });
  }

  function buildParticles(): void {
    const setting = options.mood ?? "auto";
    const kind: Ambience | null =
      setting === false
        ? null
        : setting === "auto"
          ? themeIdentity(palette.id).ambience
          : setting;

    spec = kind ? (MOODS[kind] ?? null) : null;
    if (!spec) {
      particles = [];
      return;
    }

    const budget = decorBudgetFactor();
    const count = Math.max(
      Math.round(BACKDROP_MOTION.moodCountMin * budget),
      Math.round(spec.count * budget),
    );
    moodSpecColor = moodColor(spec.fill, accent);

    particles = Array.from({ length: count }, () => {
      const radius = rand(spec!.radius[0], spec!.radius[1]);
      const rotation =
        spec!.shape === "streak"
          ? Math.atan2(spec!.vy[0], spec!.vx[0])
          : spec!.shape === "petal"
            ? rand(0, Math.PI)
            : 0;
      return {
        nx: Math.random(),
        ny: Math.random(),
        vx: rand(spec!.vx[0], spec!.vx[1]),
        vy: rand(spec!.vy[0], spec!.vy[1]),
        depth: rand(0.35, 1),
        baseAlpha: rand(spec!.alpha[0], spec!.alpha[1]),
        phase: rand(0, Math.PI * 2),
        swayAmp: spec!.sway ? rand(spec!.sway * 0.5, spec!.sway) : 0,
        swayAmpY: spec!.swayY ? rand(spec!.swayY * 0.5, spec!.swayY) : 0,
        swaySpeed: rand(spec!.swaySpeed[0], spec!.swaySpeed[1]),
        twinkle: spec!.twinkle,
        twinkleSpeed: rand(1.5, 3.5),
        shape: spec!.shape,
        fill: spec!.fill,
        wrap: spec!.wrap,
        radius,
        rotation,
      };
    });
  }

  // ── Painting ──────────────────────────────────────────────────────────────

  function paintBase(): void {
    if (!baseGradient) rebuildBaseGradient();
    if (baseGradient) {
      ctx!.fillStyle = baseGradient;
    } else {
      const gradient = ctx!.createLinearGradient(0, 0, 0, height);
      gradient.addColorStop(0, hex(mix(palette.base, accent, 0.1)));
      gradient.addColorStop(0.55, hex(mix(palette.base, accent, 0.32)));
      gradient.addColorStop(1, hex(mix(palette.base, accent, 0.06)));
      ctx!.fillStyle = gradient;
    }
    ctx!.fillRect(0, 0, width, height);
  }

  function paintGlow(t: number): void {
    const cycle = (Math.PI * 2) / (BACKDROP_MOTION.glowCycleMs / 1000);
    const wave = 0.5 - 0.5 * Math.cos(t * cycle);
    const alpha =
      BACKDROP_MOTION.glowAlphaMin +
      (BACKDROP_MOTION.glowAlphaMax - BACKDROP_MOTION.glowAlphaMin) * wave;

    const size = Math.max(width, height) * 0.95;
    const cx = width / 2;
    const cy = height * 0.42;
    const radius = size / 2;

    if (glowSprite) {
      ctx!.globalAlpha = alpha;
      ctx!.drawImage(glowSprite, cx - radius, cy - radius, size, size);
      ctx!.globalAlpha = 1;
      return;
    }

    const glow = ctx!.createRadialGradient(cx, cy, 0, cx, cy, radius);
    glow.addColorStop(0, rgbaCss(accent, 0.45 * alpha));
    glow.addColorStop(0.45, rgbaCss(accent, 0.14 * alpha));
    glow.addColorStop(1, "rgba(0, 0, 0, 0)");
    ctx!.fillStyle = glow;
    ctx!.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
  }

  function paintStars(t: number): void {
    // Fade the field out as the backdrop goes light, so it doesn't wash out.
    const layerAlpha = 1 - lightAmount * 0.9;
    ctx!.fillStyle = starColorCss;

    for (const s of stars) {
      const twinkle = 0.5 - 0.5 * Math.cos(t * s.twinkleSpeed + s.twinklePhase);
      const alpha = s.alphaLow + (s.alphaHigh - s.alphaLow) * twinkle;

      const driftX = Math.sin(t * s.speed + s.phase) * s.ampX;
      const driftY = Math.cos(t * s.speed * 0.8 + s.phase) * s.ampY;
      const x =
        s.nx * width +
        driftX -
        parallax.x * BACKDROP_MOTION.starParallax * s.depth;
      const y =
        s.ny * height +
        driftY -
        parallax.y * BACKDROP_MOTION.starParallax * s.depth;

      ctx!.globalAlpha = alpha * layerAlpha;
      ctx!.beginPath();
      ctx!.arc(x, y, s.radius, 0, Math.PI * 2);
      ctx!.fill();
    }
    ctx!.globalAlpha = 1;
  }

  function paintParticles(dt: number, t: number): void {
    ctx!.fillStyle = moodColorCss;
    ctx!.strokeStyle = moodColorCss;
    ctx!.lineWidth = 1.5;

    for (const p of particles) {
      p.nx = (((p.nx + p.vx * dt) % 1) + 1) % 1;
      if (p.wrap === "xy") {
        p.ny = (((p.ny + p.vy * dt) % 1) + 1) % 1;
      } else {
        p.ny += p.vy * dt;
        if (p.ny < -0.08) p.ny = 1.08;
        else if (p.ny > 1.08) p.ny = -0.08;
      }

      const swayX = p.swayAmp
        ? Math.sin(t * p.swaySpeed + p.phase) * p.swayAmp
        : 0;
      const swayY = p.swayAmpY
        ? Math.cos(t * p.swaySpeed * 0.8 + p.phase) * p.swayAmpY
        : 0;

      const x =
        p.nx * width +
        swayX -
        parallax.x * BACKDROP_MOTION.moodParallax * p.depth;
      const y =
        p.ny * height +
        swayY -
        parallax.y * BACKDROP_MOTION.moodParallax * p.depth;

      let alpha = p.baseAlpha;
      if (p.twinkle) {
        const w = 0.5 - 0.5 * Math.cos(t * p.twinkleSpeed + p.phase);
        alpha = p.baseAlpha * (0.35 + 0.65 * w);
      }

      ctx!.globalAlpha = alpha;

      switch (p.shape) {
        case "ring":
          ctx!.beginPath();
          ctx!.arc(x, y, p.radius, 0, Math.PI * 2);
          ctx!.stroke();
          break;
        case "glyph":
          ctx!.fillRect(x, y, Math.max(2, p.radius * 1.5), p.radius * 5);
          break;
        case "streak":
        case "cloud":
        case "petal": {
          const [rx, ry] =
            p.shape === "streak"
              ? [p.radius * 4, p.radius * 0.8]
              : p.shape === "cloud"
                ? [p.radius * 1.5, p.radius * 0.675]
                : [p.radius * 0.65, p.radius * 1.15];
          ctx!.beginPath();
          ctx!.ellipse(x, y, rx, ry, p.rotation, 0, Math.PI * 2);
          ctx!.fill();
          break;
        }
        default:
          ctx!.beginPath();
          ctx!.arc(x, y, p.radius, 0, Math.PI * 2);
          ctx!.fill();
      }
    }
    ctx!.globalAlpha = 1;
  }

  function paintFrame(t: number, dt: number, now: number): void {
    ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);
    paintBase();
    paintGlow(t);
    paintStars(t);
    if (spec) paintParticles(dt, t);
    // Same surface, so the menu's creatures share the backdrop's z-layer and
    // can never end up above the engine's canvas.
    overlay?.paint(ctx!, now);
  }

  // ── Loop ──────────────────────────────────────────────────────────────────

  function loop(now: number): void {
    if (destroyed || !running) return;
    // Cap decorative rendering around 60fps on 120/144Hz displays.
    if (lastFrame > 0 && now - lastFrame < 14.5) {
      raf = requestAnimationFrame(loop);
      return;
    }
    const dt = lastFrame ? Math.min((now - lastFrame) / 1000, 0.05) : 0.016;
    lastFrame = now;
    elapsed += dt;

    // Ease toward the pointer so the shift never snaps; frame-rate aware.
    const k = Math.min(1, dt * 6);
    parallax.x += (target.x - parallax.x) * k;
    parallax.y += (target.y - parallax.y) * k;

    overlay?.update?.(now, dt * 1000, pointerCss);
    paintFrame(elapsed, dt, now);
    raf = requestAnimationFrame(loop);
  }

  function start(): void {
    if (destroyed || running || !visible) return;
    running = true;
    lastFrame = 0;
    if (reducedMotion) {
      // Static field: one frame, no loop.
      const now = performance.now();
      overlay?.update?.(now, 0, pointerCss);
      paintFrame(elapsed, 0, now);
      running = false;
      return;
    }
    raf = requestAnimationFrame(loop);
  }

  function stop(): void {
    running = false;
    if (raf !== null) cancelAnimationFrame(raf);
    raf = null;
  }

  const onVisibility = (): void => {
    if (document.hidden) stop();
    else if (!destroyed && visible && wantedRunning) start();
  };
  document.addEventListener("visibilitychange", onVisibility);

  // ── Public API ────────────────────────────────────────────────────────────

  function applySize(): void {
    const tier = devicePerfTier();
    const maxDpr = tier === "low" ? 1 : tier === "mid" ? 1.5 : 2;
    dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
    canvas.width = Math.max(1, Math.round(width * dpr));
    canvas.height = Math.max(1, Math.round(height * dpr));
    rebuildBaseGradient();
    overlay?.resize?.(width, height);
    paintFrame(elapsed, 0, performance.now());
  }

  buildStars();
  buildParticles();
  rebuildThemeCaches();
  width = window.innerWidth;
  height = window.innerHeight;
  applySize();

  const api: Backdrop2D = {
    resize(nextWidth: number, nextHeight: number): void {
      width = Math.max(1, nextWidth);
      height = Math.max(1, nextHeight);
      applySize();
    },

    refresh(): void {
      palette = getActivePalette();
      accent = options.accent ?? palette.primary;
      lightAmount = getLightModeAmount();
      // Recipes depend on the theme's ambience and accent, so rebuild them.
      buildParticles();
      rebuildThemeCaches();
      paintFrame(elapsed, 0, performance.now());
    },

    pointer(x: number, y: number): void {
      if (width <= 0 || height <= 0) return;
      pointerCss.x = x;
      pointerCss.y = y;
      target.x = Math.max(0, Math.min(1, x / width)) * 2 - 1;
      target.y = Math.max(0, Math.min(1, y / height)) * 2 - 1;
    },

    setRunning(next: boolean): void {
      wantedRunning = next;
      if (next) start();
      else stop();
    },

    setVisible(nextVisible: boolean): void {
      visible = nextVisible;
      canvas.style.display = nextVisible ? "block" : "none";
      if (!nextVisible) {
        stop();
        return;
      }
      wantedRunning = true;
      start();
      // Paint one frame now instead of waiting for the next rAF: the menu chrome
      // fades back in immediately after a match, and without this the canvas
      // would be blank for a frame first.
      paintFrame(elapsed, 0, performance.now());
    },

    setOverlay(next: Backdrop2DOverlay | null): void {
      overlay = next;
      overlay?.resize?.(width, height);
    },

    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
      canvas.remove();
      if (activeBackdrop === api) activeBackdrop = null;
    },
  };

  activeBackdrop = api;
  return api;
}
