// client/lib/theme-background.ts
import * as Phaser from "phaser";
import {
  getActivePalette,
  getLightModeAmount,
  mix,
  hex,
  rgbaCss,
} from "./palette";
import { themeIdentity, type Ambience } from "./theme-identity";
import { decorBudgetFactor } from "./utils";
import {
  BACKDROP_MOTION,
  MOODS,
  moodColor,
  type MoodColorRole,
  type MoodShape,
  type MoodSpec,
} from "./ambience-spec";

/**
 * One backdrop for the whole game: a deep vertical gradient, a soft radial
 * glow, and a scatter of twinkling stars. The whole backdrop is tinted from
 * the active theme's palette so it stays in sync with the eye style and the
 * rest of the UI.
 *
 * The menu renders the same backdrop with Canvas 2D (lib/backdrop-2d.ts) so it
 * can paint before this engine loads; both read their recipes from
 * ambience-spec.ts.
 */
const GRADIENT_PREFIX = "theme-bg-gradient-";
const GLOW_PREFIX = "theme-bg-glow-";

const gradientKey = (accent: number): string =>
  `${GRADIENT_PREFIX}${(accent & 0xffffff).toString(16)}`;
const glowKey = (accent: number): string =>
  `${GLOW_PREFIX}${(accent & 0xffffff).toString(16)}`;

const STAR_PARALLAX = BACKDROP_MOTION.starParallax;
const GLOW_ALPHA_MIN = BACKDROP_MOTION.glowAlphaMin;
const GLOW_ALPHA_MAX = BACKDROP_MOTION.glowAlphaMax;
const GLOW_CYCLE_MS = BACKDROP_MOTION.glowCycleMs;
const STAR_COUNT_MIN = BACKDROP_MOTION.starCountMin;
const MOOD_PARALLAX = BACKDROP_MOTION.moodParallax;
const MOOD_COUNT_MIN = BACKDROP_MOTION.moodCountMin;

/**
 * Mood particle recipes and the shared motion constants live in
 * `ambience-spec.ts`, so the Canvas 2D menu backdrop and this Phaser
 * renderer cannot drift apart.
 */

/** One live mood particle (transform-only — position + alpha each frame). */
interface MoodParticle {
  obj: Phaser.GameObjects.GameObject;
  /** Normalized position within the visible area (0..1). */
  nx: number;
  ny: number;
  /** Normalized velocity (fractions of the area per second). */
  vx: number;
  vy: number;
  /** Parallax factor (0..1) — nearer particles shift more with the pointer. */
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
}

/** One twinkling, drifting star. */
interface StarState {
  star: Phaser.GameObjects.Arc;
  /** Normalised position within the visible area (0..1). */
  nx: number;
  ny: number;
  /** Drift phase, speed, and amplitude (design px) for its idle wander. */
  phase: number;
  speed: number;
  ampX: number;
  ampY: number;
  /** Parallax factor (0..1) — nearer stars shift more with the pointer. */
  depth: number;
  /** Twinkle alpha range, angular speed (rad/s) and phase offset. */
  alphaLow: number;
  alphaHigh: number;
  twinkleSpeed: number;
  twinklePhase: number;
}

/** Matches LayoutMetrics.visibleArea. */
export interface ThemeArea {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
}

export interface ThemeBackgroundOptions {
  /** Number of twinkling stars (0 disables them). Default 54; reduced on phones. */
  stars?: number;
  /**
   * Drifting particle mood layered over the backdrop. "auto" (default) reads
   * the active theme's ambience; `false` disables the layer entirely.
   */
  mood?: Ambience | "auto" | false;
  /** Draw the soft radial glow behind the content. Default true. */
  glow?: boolean;
  /** Override the accent for this backdrop. Defaults to the global accent. */
  accent?: number;
  /** Override layer depths. Defaults sit behind the game's BACKGROUND depth (0). */
  depths?: { base?: number; glow?: number; stars?: number };
}

export interface ThemeBackground {
  resize(area: ThemeArea): void;
  /** Re-read the active palette (e.g. after a brightness change) and redraw. */
  refresh(): void;
  destroy(): void;
}

/** Textures are game-global, so build them once per accent and share. */
function ensureTextures(
  scene: Phaser.Scene,
  baseColor: number,
  accent: number,
): void {
  const gKey = gradientKey(accent);
  // Redraw in place when the texture already exists: `baseColor` shifts with
  // the player's brightness slider, and reusing the canvas avoids accumulating
  // one texture per drag step.
  const grad = scene.textures.exists(gKey)
    ? (scene.textures.get(gKey) as Phaser.Textures.CanvasTexture)
    : scene.textures.createCanvas(gKey, 4, 256);
  if (grad) {
    const ctx = grad.context;
    const gradient = ctx.createLinearGradient(0, 0, 0, 256);
    // Dark at the edges, accent-tinted through the middle.
    gradient.addColorStop(0, hex(mix(baseColor, accent, 0.1)));
    gradient.addColorStop(0.55, hex(mix(baseColor, accent, 0.32)));
    gradient.addColorStop(1, hex(mix(baseColor, accent, 0.06)));
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 4, 256);
    grad.refresh();
  }

  const glowK = glowKey(accent);
  if (!scene.textures.exists(glowK)) {
    const size = 512;
    const glow = scene.textures.createCanvas(glowK, size, size);
    if (glow) {
      const ctx = glow.context;
      const gradient = ctx.createRadialGradient(
        size / 2,
        size / 2,
        0,
        size / 2,
        size / 2,
        size / 2,
      );
      gradient.addColorStop(0, rgbaCss(accent, 0.45));
      gradient.addColorStop(0.45, rgbaCss(accent, 0.14));
      gradient.addColorStop(1, "rgba(0, 0, 0, 0)");
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, size, size);
      glow.refresh();
    }
  }
}

export function createThemeBackground(
  scene: Phaser.Scene,
  options: ThemeBackgroundOptions = {},
): ThemeBackground {
  const palette = getActivePalette();
  const baseColor = palette.base;
  const accent = options.accent ?? palette.primary;
  const depths = {
    base: -20,
    glow: -19,
    stars: -18,
    ...options.depths,
  };

  ensureTextures(scene, baseColor, accent);
  scene.cameras.main.setBackgroundColor(hex(mix(baseColor, accent, 0.07)));

  const base = scene.add
    .image(0, 0, gradientKey(accent))
    .setOrigin(0.5)
    .setDepth(depths.base);

  let glow: Phaser.GameObjects.Image | null = null;
  if (options.glow !== false) {
    // Alpha is animated in `update`, not by a tween (see GLOW_* constants).
    glow = scene.add
      .image(0, 0, glowKey(accent))
      .setOrigin(0.5)
      .setDepth(depths.glow)
      .setAlpha((GLOW_ALPHA_MIN + GLOW_ALPHA_MAX) / 2);
  }

  const starColor = mix(0xffffff, accent, 0.3);
  const stars: StarState[] = [];
  // One container holds the whole field so the light-mode fade is a single
  // alpha change instead of touching every tweened star.
  const starLayer = scene.add.container(0, 0).setDepth(depths.stars);
  const requestedStars = options.stars ?? 54;
  // Decorative density follows measured capability (phones *and* weak desktop
  // hardware), not just the user agent. The floor keeps the sparser in-game
  // backdrop (30) from looking empty.
  const budget = decorBudgetFactor();
  const starCount = Math.max(
    Math.round(STAR_COUNT_MIN * budget),
    Math.round(requestedStars * budget),
  );
  for (let i = 0; i < starCount; i++) {
    // NB: the 5th arg is the *shape fill* alpha, not the GameObject alpha.
    // It must be > 0 or the per-frame twinkle in `update` scales to nothing
    // (the stars would stay invisible).
    const star = scene.add.circle(
      0,
      0,
      Phaser.Math.FloatBetween(1.4, 3.2),
      starColor,
      1,
    );
    starLayer.add(star);
    // Twinkle is computed in `update` rather than by a per-star infinite tween:
    // the update loop already walks every star each frame, and dozens of
    // never-ending tweens are pure idle CPU. The old tween's random `delay`
    // becomes a phase offset, so the field still twinkles out of step — and
    // without the old artefact where a star sat at full alpha during its delay
    // and then jumped down to its start value.
    const alphaLow = Phaser.Math.FloatBetween(0.2, 0.45);
    const alphaHigh = Phaser.Math.FloatBetween(0.55, 1);
    const twinkleDurationMs = Phaser.Math.Between(1400, 3200);
    const twinkleSpeed = Math.PI / (twinkleDurationMs / 1000);
    star.setAlpha(alphaLow);
    stars.push({
      star,
      nx: Math.random(),
      ny: Math.random(),
      phase: Phaser.Math.FloatBetween(0, Math.PI * 2),
      speed: Phaser.Math.FloatBetween(0.05, 0.16),
      ampX: Phaser.Math.FloatBetween(6, 20),
      ampY: Phaser.Math.FloatBetween(5, 15),
      depth: Phaser.Math.FloatBetween(0.3, 1),
      alphaLow,
      alphaHigh,
      twinkleSpeed,
      twinklePhase: Phaser.Math.FloatBetween(0, Math.PI * 2),
    });
  }
  // Fade the field out as the backdrop goes light, so it doesn't wash out.
  starLayer.setAlpha(1 - getLightModeAmount() * 0.9);

  // Ambient mood — the drifting particle weather for this theme. Resolved from
  // the theme identity unless overridden; `false` turns it off. Like the stars,
  // every particle is transform-only (position + alpha), so it stays cheap.
  const moodSetting = options.mood ?? "auto";
  const moodKind: Ambience | null =
    moodSetting === false
      ? null
      : moodSetting === "auto"
        ? themeIdentity(palette.id).ambience
        : moodSetting;
  const moodParticles: MoodParticle[] = [];
  // Look up at runtime (not just via the type): during a hot reload the theme
  // identity can briefly outrun this table, and a missing recipe must never
  // crash the whole scene.
  const spec: MoodSpec | undefined = moodKind ? MOODS[moodKind] : undefined;
  if (spec) {
    const specColor = moodColor(spec.fill, accent);
    const moodCount = Math.max(
      Math.round(MOOD_COUNT_MIN * budget),
      Math.round(spec.count * budget),
    );
    for (let i = 0; i < moodCount; i++) {
      const r = Phaser.Math.FloatBetween(spec.radius[0], spec.radius[1]);
      let obj: Phaser.GameObjects.GameObject;
      if (spec.shape === "glyph") {
        obj = scene.add
          .rectangle(0, 0, Math.max(2, r * 1.5), r * 5, specColor, 1)
          .setDepth(depths.stars);
      } else if (spec.shape === "streak") {
        obj = scene.add
          .ellipse(0, 0, r * 8, r * 1.6, specColor, 1)
          .setDepth(depths.stars);
      } else if (spec.shape === "cloud") {
        obj = scene.add
          .ellipse(0, 0, r * 3, r * 1.35, specColor, 1)
          .setDepth(depths.stars);
      } else if (spec.shape === "petal") {
        obj = scene.add
          .ellipse(0, 0, r * 1.3, r * 2.3, specColor, 1)
          .setDepth(depths.stars);
      } else if (spec.shape === "ring") {
        obj = scene.add
          .circle(0, 0, r, specColor, 0)
          .setStrokeStyle(1.5, specColor, 1)
          .setDepth(depths.stars);
      } else {
        obj = scene.add.circle(0, 0, r, specColor, 1).setDepth(depths.stars);
      }
      const baseAlpha = Phaser.Math.FloatBetween(spec.alpha[0], spec.alpha[1]);
      (obj as Phaser.GameObjects.Arc).setAlpha(baseAlpha);
      // A streak is an elongated ellipse, so tilt it along its travel direction.
      if (spec.shape === "streak")
        (obj as Phaser.GameObjects.Ellipse).setRotation(
          Math.atan2(spec.vy[0], spec.vx[0]),
        );
      else if (spec.shape === "petal")
        (obj as Phaser.GameObjects.Ellipse).setRotation(
          Phaser.Math.FloatBetween(0, Math.PI),
        );
      moodParticles.push({
        obj,
        nx: Math.random(),
        ny: Math.random(),
        vx: Phaser.Math.FloatBetween(spec.vx[0], spec.vx[1]),
        vy: Phaser.Math.FloatBetween(spec.vy[0], spec.vy[1]),
        depth: Phaser.Math.FloatBetween(0.35, 1),
        baseAlpha,
        phase: Phaser.Math.FloatBetween(0, Math.PI * 2),
        swayAmp: spec.sway
          ? Phaser.Math.FloatBetween(spec.sway * 0.5, spec.sway)
          : 0,
        swayAmpY: spec.swayY
          ? Phaser.Math.FloatBetween(spec.swayY * 0.5, spec.swayY)
          : 0,
        swaySpeed: Phaser.Math.FloatBetween(
          spec.swaySpeed[0],
          spec.swaySpeed[1],
        ),
        twinkle: spec.twinkle,
        twinkleSpeed: Phaser.Math.FloatBetween(1.5, 3.5),
        shape: spec.shape,
        fill: spec.fill,
        wrap: spec.wrap,
      });
    }
  }

  // Pointer parallax — a smoothed shift opposite the cursor makes the field
  // read as a 3-D layer. Combined with a slow per-star drift in `update`.
  const area: { current: ThemeArea | null } = { current: null };
  const parallax = { x: 0, y: 0 };
  const parallaxTarget = { x: 0, y: 0 };

  const reducedMotion =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const onPointerMove = (pointer: Phaser.Input.Pointer): void => {
    const cam = scene.cameras.main;
    if (cam.width <= 0 || cam.height <= 0) return;
    parallaxTarget.x = Phaser.Math.Clamp(pointer.x / cam.width, 0, 1) * 2 - 1;
    parallaxTarget.y = Phaser.Math.Clamp(pointer.y / cam.height, 0, 1) * 2 - 1;
  };

  const glowCycleSpeed = (Math.PI * 2) / (GLOW_CYCLE_MS / 1000);

  const update = (time: number, delta: number): void => {
    // Ease toward the pointer so the shift never snaps; frame-rate aware.
    const dt = Math.min(delta, 50) / 1000;
    const k = Math.min(1, dt * 6);
    parallax.x += (parallaxTarget.x - parallax.x) * k;
    parallax.y += (parallaxTarget.y - parallax.y) * k;
    const t = time / 1000;

    // Idle ambience is computed here instead of with per-object infinite tweens.
    if (glow) {
      const glowWave = 0.5 - 0.5 * Math.cos(t * glowCycleSpeed);
      glow.setAlpha(
        GLOW_ALPHA_MIN + (GLOW_ALPHA_MAX - GLOW_ALPHA_MIN) * glowWave,
      );
    }

    const a = area.current;
    for (const s of stars) {
      // Twinkle regardless of whether the area is known yet (the old tweens
      // also ran before the first resize).
      const twinkle = 0.5 - 0.5 * Math.cos(t * s.twinkleSpeed + s.twinklePhase);
      s.star.setAlpha(s.alphaLow + (s.alphaHigh - s.alphaLow) * twinkle);

      if (!a) continue;
      const driftX = Math.sin(t * s.speed + s.phase) * s.ampX;
      const driftY = Math.cos(t * s.speed * 0.8 + s.phase) * s.ampY;
      s.star.setPosition(
        a.left + s.nx * a.width + driftX - parallax.x * STAR_PARALLAX * s.depth,
        a.top + s.ny * a.height + driftY - parallax.y * STAR_PARALLAX * s.depth,
      );
    }

    if (!a) return;

    for (const p of moodParticles) {
      // Advance the normalized position, then wrap. Horizontal is always
      // toroidal; vertical wraps at the nearest edge (or both, for "xy").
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
      (p.obj as Phaser.GameObjects.Arc).setPosition(
        a.left + p.nx * a.width + swayX - parallax.x * MOOD_PARALLAX * p.depth,
        a.top + p.ny * a.height + swayY - parallax.y * MOOD_PARALLAX * p.depth,
      );
      if (p.twinkle) {
        const w = 0.5 - 0.5 * Math.cos(t * p.twinkleSpeed + p.phase);
        (p.obj as Phaser.GameObjects.Arc).setAlpha(
          p.baseAlpha * (0.35 + 0.65 * w),
        );
      }
    }
  };

  if (!reducedMotion) {
    scene.input.on(Phaser.Input.Events.POINTER_MOVE, onPointerMove);
    scene.events.on(Phaser.Scenes.Events.UPDATE, update);
  }

  const resize = (next: ThemeArea): void => {
    area.current = next;
    base
      .setPosition(next.centerX, next.centerY)
      .setDisplaySize(next.width, next.height);
    if (glow) {
      const glowSize = Math.max(next.width, next.height) * 0.95;
      glow
        .setPosition(next.centerX, next.top + next.height * 0.42)
        .setDisplaySize(glowSize, glowSize);
    }
    if (reducedMotion) {
      for (const s of stars) {
        s.star.setPosition(
          next.left + s.nx * next.width,
          next.top + s.ny * next.height,
        );
      }
      for (const p of moodParticles) {
        (p.obj as Phaser.GameObjects.Arc).setPosition(
          next.left + p.nx * next.width,
          next.top + p.ny * next.height,
        );
      }
    }
  };

  let destroyed = false;
  const destroy = (): void => {
    // Idempotent: scenes call this from shutdown(), and a rebuild may already
    // have torn the previous backdrop down.
    if (destroyed) return;
    destroyed = true;
    if (!reducedMotion) {
      scene.input.off(Phaser.Input.Events.POINTER_MOVE, onPointerMove);
      scene.events.off(Phaser.Scenes.Events.UPDATE, update);
    }
    base.destroy();
    glow?.destroy();
    starLayer.destroy();
    for (const p of moodParticles) p.obj.destroy();
  };

  // Re-read the palette and repaint the backdrop live. Handles both a
  // brightness change (same accent) and a theme change (new accent): the tinted
  // layers are swapped to the live accent and the base tint is refreshed.
  const refresh = (): void => {
    const live = getActivePalette();
    const liveAccent = options.accent ?? live.primary;
    ensureTextures(scene, live.base, liveAccent);

    const bw = base.displayWidth;
    const bh = base.displayHeight;
    base.setTexture(gradientKey(liveAccent)).setDisplaySize(bw, bh);

    if (glow) {
      const gw = glow.displayWidth;
      const gh = glow.displayHeight;
      glow.setTexture(glowKey(liveAccent)).setDisplaySize(gw, gh);
    }

    const liveStarColor = mix(0xffffff, liveAccent, 0.3);
    for (const { star } of stars) star.setFillStyle(liveStarColor, 1);
    starLayer.setAlpha(1 - getLightModeAmount() * 0.9);

    // Re-tint the mood to the live accent (rings are stroked, the rest filled).
    for (const p of moodParticles) {
      const c = moodColor(p.fill, liveAccent);
      if (p.shape === "ring")
        (p.obj as Phaser.GameObjects.Arc).setStrokeStyle(1.5, c, 1);
      else (p.obj as Phaser.GameObjects.Arc).setFillStyle(c, 1);
    }

    scene.cameras.main.setBackgroundColor(
      hex(mix(live.base, liveAccent, 0.07)),
    );
  };

  return { resize, refresh, destroy };
}
