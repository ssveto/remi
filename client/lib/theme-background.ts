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
import { isMobileDevice } from "./utils";

/**
 * One backdrop for the whole game: a deep vertical gradient, a soft radial
 * glow, and a scatter of twinkling stars. The whole backdrop is tinted from
 * the active theme's palette so it stays in sync with the eye style and the
 * rest of the UI.
 */
const GRADIENT_PREFIX = "theme-bg-gradient-";
const GLOW_PREFIX = "theme-bg-glow-";

const gradientKey = (accent: number): string =>
  `${GRADIENT_PREFIX}${(accent & 0xffffff).toString(16)}`;
const glowKey = (accent: number): string =>
  `${GLOW_PREFIX}${(accent & 0xffffff).toString(16)}`;

/** Max pointer-parallax shift (design px) for a star on the nearest layer. */
const STAR_PARALLAX = 26;

/** Phones get this fraction of the requested stars, to stay cheap on mobile. */
const MOBILE_STAR_FACTOR = 0.6;
/** Never drop below this many stars on phones, so the field never looks bare. */
const MOBILE_STAR_MIN = 18;

/** Max pointer-parallax shift (design px) for a mood particle on the nearest layer. */
const MOOD_PARALLAX = 18;

/** Phones get this fraction of the requested mood particles, at a lower cost. */
const MOBILE_MOOD_FACTOR = 0.55;
/** Never drop below this many mood particles, so the mood never reads as broken. */
const MOBILE_MOOD_MIN = 8;

/** Which accent role a mood particle's colour is mixed from. */
type MoodColorRole = "accent" | "white" | "warm" | "cool";
/** How a mood particle is drawn. */
type MoodShape = "dot" | "ring" | "glyph" | "streak" | "cloud" | "petal";

/** Motion + look of one ambience kind. */
interface MoodSpec {
  /** Base particle count (reduced on phones). */
  count: number;
  /** Dot radius range in design px. */
  radius: [number, number];
  /** Normalized velocity — fractions of the area cycled per second. */
  vx: [number, number];
  vy: [number, number];
  /** Horizontal / vertical sway amplitude (design px) and its frequency range. */
  sway: number;
  swayY: number;
  swaySpeed: [number, number];
  /** Edges the particle wraps across: "y" keeps its column, "xy" is toroidal. */
  wrap: "y" | "xy";
  shape: MoodShape;
  fill: MoodColorRole;
  /** Per-particle alpha range. */
  alpha: [number, number];
  /** Flicker the alpha like a live spark. */
  twinkle: boolean;
}

/**
 * One recipe per ambience. Everything stays transform-only (position / alpha),
 * so the mood layer is cheap next to the star field it shares the backdrop with.
 */
const MOODS: Record<Ambience, MoodSpec> = {
  embers: {
    count: 46,
    radius: [1.3, 3],
    vx: [-0.012, 0.012],
    vy: [-0.12, -0.05],
    sway: 7,
    swayY: 4,
    swaySpeed: [0.4, 1.1],
    wrap: "y",
    shape: "dot",
    fill: "warm",
    alpha: [0.45, 1],
    twinkle: true,
  },
  snow: {
    count: 60,
    radius: [1.2, 2.6],
    vx: [-0.018, 0.018],
    vy: [0.03, 0.08],
    sway: 16,
    swayY: 3,
    swaySpeed: [0.3, 0.8],
    wrap: "y",
    shape: "dot",
    fill: "white",
    alpha: [0.5, 0.95],
    twinkle: true,
  },
  glyphs: {
    count: 40,
    radius: [1.4, 2],
    vx: [0, 0],
    vy: [0.14, 0.32],
    sway: 0,
    swayY: 0,
    swaySpeed: [0.6, 0.6],
    wrap: "y",
    shape: "glyph",
    fill: "accent",
    alpha: [0.3, 0.75],
    twinkle: true,
  },
  fireflies: {
    count: 26,
    radius: [1.6, 3],
    vx: [-0.02, 0.02],
    vy: [-0.02, 0.02],
    sway: 12,
    swayY: 10,
    swaySpeed: [0.5, 1.3],
    wrap: "xy",
    shape: "dot",
    fill: "accent",
    alpha: [0.35, 1],
    twinkle: true,
  },
  comets: {
    count: 14,
    radius: [1.6, 2.6],
    vx: [0.06, 0.14],
    vy: [0.03, 0.07],
    sway: 0,
    swayY: 0,
    swaySpeed: [0.6, 0.6],
    wrap: "xy",
    shape: "streak",
    fill: "accent",
    alpha: [0.3, 0.85],
    twinkle: false,
  },
  bubbles: {
    count: 28,
    radius: [2.5, 6.5],
    vx: [-0.008, 0.008],
    vy: [-0.05, -0.02],
    sway: 10,
    swayY: 2,
    swaySpeed: [0.4, 1],
    wrap: "y",
    shape: "ring",
    fill: "cool",
    alpha: [0.22, 0.55],
    twinkle: false,
  },
  clouds: {
    count: 16,
    radius: [10, 22],
    vx: [0.008, 0.022],
    vy: [-0.002, 0.002],
    sway: 10,
    swayY: 5,
    swaySpeed: [0.15, 0.4],
    wrap: "xy",
    shape: "cloud",
    fill: "white",
    alpha: [0.08, 0.2],
    twinkle: false,
  },
  petals: {
    count: 34,
    radius: [2.2, 4],
    vx: [-0.03, 0.03],
    vy: [0.04, 0.1],
    sway: 22,
    swayY: 6,
    swaySpeed: [0.4, 1],
    wrap: "y",
    shape: "petal",
    fill: "warm",
    alpha: [0.4, 0.85],
    twinkle: false,
  },
};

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

  // Every tween this backdrop spawns, so destroy() can stop them — otherwise a
  // live rebuild (e.g. toggling the ambience module) would leak the old ones.
  const tweens: Phaser.Tweens.Tween[] = [];

  ensureTextures(scene, baseColor, accent);
  scene.cameras.main.setBackgroundColor(hex(mix(baseColor, accent, 0.07)));

  const base = scene.add
    .image(0, 0, gradientKey(accent))
    .setOrigin(0.5)
    .setDepth(depths.base);

  let glow: Phaser.GameObjects.Image | null = null;
  if (options.glow !== false) {
    glow = scene.add
      .image(0, 0, glowKey(accent))
      .setOrigin(0.5)
      .setDepth(depths.glow)
      .setAlpha(0.7);
    tweens.push(
      scene.tweens.add({
        targets: glow,
        alpha: { from: 0.5, to: 0.85 },
        duration: 4200,
        yoyo: true,
        repeat: -1,
        ease: "Sine.easeInOut",
      }),
    );
  }

  const starColor = mix(0xffffff, accent, 0.3);
  const stars: StarState[] = [];
  // One container holds the whole field so the light-mode fade is a single
  // alpha change instead of touching every tweened star.
  const starLayer = scene.add.container(0, 0).setDepth(depths.stars);
  const requestedStars = options.stars ?? 54;
  // Phones get a reduced field — still readable, at a lower cost. The floor
  // keeps the sparser in-game backdrop (30) from looking empty.
  const starCount = isMobileDevice()
    ? Math.max(MOBILE_STAR_MIN, Math.round(requestedStars * MOBILE_STAR_FACTOR))
    : requestedStars;
  for (let i = 0; i < starCount; i++) {
    // NB: the 5th arg is the *shape fill* alpha, not the GameObject alpha.
    // It must be > 0 or `scene.tweens`' alpha animation multiplies to nothing
    // (the stars would stay invisible).
    const star = scene.add.circle(
      0,
      0,
      Phaser.Math.FloatBetween(1.4, 3.2),
      starColor,
      1,
    );
    starLayer.add(star);
    stars.push({
      star,
      nx: Math.random(),
      ny: Math.random(),
      phase: Phaser.Math.FloatBetween(0, Math.PI * 2),
      speed: Phaser.Math.FloatBetween(0.05, 0.16),
      ampX: Phaser.Math.FloatBetween(6, 20),
      ampY: Phaser.Math.FloatBetween(5, 15),
      depth: Phaser.Math.FloatBetween(0.3, 1),
    });
    tweens.push(
      scene.tweens.add({
        targets: star,
        alpha: {
          from: Phaser.Math.FloatBetween(0.2, 0.45),
          to: Phaser.Math.FloatBetween(0.55, 1),
        },
        duration: Phaser.Math.Between(1400, 3200),
        yoyo: true,
        repeat: -1,
        delay: Phaser.Math.Between(0, 2200),
        ease: "Sine.easeInOut",
      }),
    );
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
    const moodCount = isMobileDevice()
      ? Math.max(MOBILE_MOOD_MIN, Math.round(spec.count * MOBILE_MOOD_FACTOR))
      : spec.count;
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

  const onPointerMove = (pointer: Phaser.Input.Pointer): void => {
    const cam = scene.cameras.main;
    if (cam.width <= 0 || cam.height <= 0) return;
    parallaxTarget.x = Phaser.Math.Clamp(pointer.x / cam.width, 0, 1) * 2 - 1;
    parallaxTarget.y = Phaser.Math.Clamp(pointer.y / cam.height, 0, 1) * 2 - 1;
  };

  const update = (time: number, delta: number): void => {
    const a = area.current;
    if (!a) return;
    // Ease toward the pointer so the shift never snaps; frame-rate aware.
    const dt = Math.min(delta, 50) / 1000;
    const k = Math.min(1, dt * 6);
    parallax.x += (parallaxTarget.x - parallax.x) * k;
    parallax.y += (parallaxTarget.y - parallax.y) * k;
    const t = time / 1000;
    for (const s of stars) {
      const driftX = Math.sin(t * s.speed + s.phase) * s.ampX;
      const driftY = Math.cos(t * s.speed * 0.8 + s.phase) * s.ampY;
      s.star.setPosition(
        a.left + s.nx * a.width + driftX - parallax.x * STAR_PARALLAX * s.depth,
        a.top + s.ny * a.height + driftY - parallax.y * STAR_PARALLAX * s.depth,
      );
    }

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

  scene.input.on(Phaser.Input.Events.POINTER_MOVE, onPointerMove);
  scene.events.on(Phaser.Scenes.Events.UPDATE, update);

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
  };

  const destroy = (): void => {
    scene.input.off(Phaser.Input.Events.POINTER_MOVE, onPointerMove);
    scene.events.off(Phaser.Scenes.Events.UPDATE, update);
    for (const t of tweens) t.remove();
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
