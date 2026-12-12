// client/lib/palette.ts
//
// One themed palette for the whole game. A palette pairs a curated colour
// recipe (backdrop, accents, surfaces, semantics) with the eye styles whose
// look complements it. A theme is chosen at random on load and can be cycled
// from the menu; every scene reads the active palette through `getActivePalette`
// (and, for the flat token set, through `COLORS` in scenes/common.ts).
//
//   ensureTheme();                 // pick a random theme if none is active
//   const p = getActivePalette();  // the recipe everything reads from
//   cyclePalette();                // next theme (also re-picks an eye)
//
// Note: this module intentionally does NOT import ./eyes — the eye library
// pulls in Phaser at class-definition time, and the flat palette tokens are
// needed in plain (Phaser-free) contexts such as unit tests. Callers that need
// the eye style resolve it from `getActiveEyeId()` via the eye library.

export interface Palette {
  id: string;
  name: string;
  /** Near-black the backdrop gradient is mixed into. */
  base: number;
  primary: number;
  secondary: number;
  gold: number;
  /** Neutral raised surfaces (panels, cards, toasts). */
  surface: number;
  surfaceAlt: number;
  text: number;
  textSecondary: number;
  textFaint: number;
  success: number;
  warning: number;
  error: number;
  /** Eye styles whose look complements this palette. */
  eyeIds: string[];
}

/**
 * Default global brightness lift for the dark background tokens (`base`,
 * `surface`, `surfaceAlt`), as a 0..1 fraction toward white. 0 leaves the
 * curated values untouched. The player can adjust the live value from the
 * menu brightness slider; this is just the starting point.
 */
export const BACKGROUND_LIGHTEN_DEFAULT = 0.08;

/**
 * Upper bound for the player-adjustable background lift. At 1 the backdrop is
 * lifted all the way to white, so the slider doubles as a warm-dark ↔ light
 * switch for every theme. As it crosses into the light half the foreground
 * tokens crossfade to dark ink (see `liftBackground`) to stay readable.
 */
export const BACKGROUND_LIGHTEN_MAX = 1;

/** Brightness range over which the foreground crossfades to dark ink. */
const LIGHT_MODE_FROM = 0.5;
const LIGHT_MODE_TO = 0.85;

/** Dark ink the foreground tokens blend toward as a theme goes light. */
const INK = 0x10141c;
const INK_SECONDARY = 0x3b4350;
const INK_FAINT = 0x6b7480;

const BACKGROUND_LIGHTEN_KEY = "remi.backgroundLighten";

export const PALETTES: Palette[] = [
  {
    id: "emerald",
    name: "Ponoćni smaragd",
    base: 0x05070f,
    primary: 0x10b981,
    secondary: 0x0ea5a4,
    gold: 0xf5c451,
    surface: 0x0e1116,
    surfaceAlt: 0x161b22,
    text: 0xffffff,
    textSecondary: 0xc7ccd6,
    textFaint: 0x8a8f98,
    success: 0x34d399,
    warning: 0xf5c451,
    error: 0xf87171,
    eyeIds: ["alien", "sleepy", "radar", "matrix"],
  },
  {
    id: "royal",
    name: "Kraljevsko ljubičasto i zlato",
    base: 0x0a0612,
    primary: 0xa855f7,
    secondary: 0x7c3aed,
    gold: 0xf0c14b,
    surface: 0x131019,
    surfaceAlt: 0x1c1526,
    text: 0xffffff,
    textSecondary: 0xcfc6db,
    textFaint: 0x8f869c,
    success: 0x4ade80,
    warning: 0xf0c14b,
    error: 0xfb7185,
    eyeIds: ["hypno", "heart", "star", "demon"],
  },
  {
    id: "cyber",
    name: "Sajber neon",
    base: 0x04060c,
    primary: 0x00e5ff,
    secondary: 0xff2d78,
    gold: 0xffd93d,
    surface: 0x0a0e16,
    surfaceAlt: 0x121826,
    text: 0xffffff,
    textSecondary: 0xb9c6d6,
    textFaint: 0x7c8a9c,
    success: 0x22e0a1,
    warning: 0xffd93d,
    error: 0xff3b6b,
    eyeIds: ["cyber", "terminator", "cyclops", "blood"],
  },
  {
    id: "sapphire",
    name: "Duboki safir",
    base: 0x050912,
    primary: 0x3b82f6,
    secondary: 0x0ea5e9,
    gold: 0xffd166,
    surface: 0x0a0f18,
    surfaceAlt: 0x141c2b,
    text: 0xffffff,
    textSecondary: 0xc2cddd,
    textFaint: 0x8391a4,
    success: 0x3ddc97,
    warning: 0xffd166,
    error: 0xff5c72,
    eyeIds: ["classic", "pixel", "googly"],
  },
  {
    id: "ember",
    name: "Žar zalaska",
    base: 0x0c0705,
    primary: 0xff7a1a,
    secondary: 0xff4d6d,
    gold: 0xffcf6a,
    surface: 0x14100d,
    surfaceAlt: 0x1f1712,
    text: 0xffffff,
    textSecondary: 0xe0cdc2,
    textFaint: 0xa08c80,
    success: 0x4ecb8f,
    warning: 0xffbf4d,
    error: 0xff5470,
    eyeIds: ["cat", "angry", "led", "robot", "steam", "eclipse"],
  },
  {
    id: "aurora",
    name: "Arktična aurora",
    base: 0x040a0c,
    primary: 0x2dd4bf,
    secondary: 0x818cf8,
    gold: 0xfcd34d,
    surface: 0x0a1115,
    surfaceAlt: 0x131c22,
    text: 0xffffff,
    textSecondary: 0xbfd0d4,
    textFaint: 0x7f959a,
    success: 0x34d399,
    warning: 0xfcd34d,
    error: 0xfb7185,
    eyeIds: ["hex", "galaxy", "cartoon"],
  },
  {
    id: "sunny",
    name: "Sunčan dan",
    base: 0x07101f,
    primary: 0xffca28,
    secondary: 0x38bdf8,
    gold: 0xffd45e,
    surface: 0x0c1626,
    surfaceAlt: 0x14203a,
    text: 0xffffff,
    textSecondary: 0xc7d3e6,
    textFaint: 0x8494ab,
    success: 0x4ade80,
    warning: 0xffd45e,
    error: 0xfb7185,
    eyeIds: ["googly", "cartoon", "star", "heart"],
  },
  {
    id: "meadow",
    name: "Sunčana livada",
    base: 0x061207,
    primary: 0x7cc94a,
    secondary: 0xffd54f,
    gold: 0xffe08a,
    surface: 0x0b1a10,
    surfaceAlt: 0x122516,
    text: 0xffffff,
    textSecondary: 0xc9dcc4,
    textFaint: 0x86a07e,
    success: 0x34d399,
    warning: 0xf5c451,
    error: 0xf87171,
    eyeIds: ["sleepy", "classic", "googly", "cartoon"],
  },
  {
    id: "coast",
    name: "Sunčana obala",
    base: 0x04121a,
    primary: 0xff8a5c,
    secondary: 0x2dd4bf,
    gold: 0xffe0a3,
    surface: 0x0a1a22,
    surfaceAlt: 0x122a33,
    text: 0xffffff,
    textSecondary: 0xcfe0e0,
    textFaint: 0x8ba3a6,
    success: 0x3ddc97,
    warning: 0xffd166,
    error: 0xff5c72,
    eyeIds: ["pixel", "classic", "heart", "googly"],
  },
];

/* ---------- colour math ---------- */

/** Linear mix of two 0xRRGGBB colours (t=0 → a, t=1 → b). */
export const mix = (a: number, b: number, t: number): number => {
  const ch = (s: number) =>
    Math.round(((a >> s) & 255) + (((b >> s) & 255) - ((a >> s) & 255)) * t);
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
};

export const lighten = (color: number, t: number): number =>
  mix(color, 0xffffff, t);
export const darken = (color: number, t: number): number =>
  mix(color, 0x000000, t);

/** Smooth 0→1 ramp between two edges (Hermite), clamped outside. */
function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** 0xRRGGBB → "#rrggbb" (Phaser text styles, DOM overlays). */
export const hex = (color: number): string =>
  `#${(color & 0xffffff).toString(16).padStart(6, "0")}`;

/** 0xRRGGBB + alpha → "rgba(r, g, b, a)" (canvas gradients, shadows). */
export const rgbaCss = (color: number, alpha: number): string =>
  `rgba(${(color >> 16) & 255}, ${(color >> 8) & 255}, ${color & 255}, ${alpha})`;

/* ---------- active theme ---------- */

let activeIndex = -1;
let activeEyeId: string | null = null;
let activePaletteCache: Palette | null = null;
let backgroundLighten = BACKGROUND_LIGHTEN_DEFAULT;

const clampLighten = (value: number): number =>
  Math.min(BACKGROUND_LIGHTEN_MAX, Math.max(0, value));

/** Persisted theme choice, so a reload does not roll a new one. */
const THEME_KEY = "remi.theme";

function loadThemeId(): string | null {
  try {
    return localStorage.getItem(THEME_KEY);
  } catch {
    return null;
  }
}

function persistThemeId(id: string): void {
  try {
    localStorage.setItem(THEME_KEY, id);
  } catch {
    /* storage unavailable (private mode / tests) — in-memory value stands */
  }
}

/** Current background brightness lift (0..BACKGROUND_LIGHTEN_MAX). */
export function getBackgroundLighten(): number {
  return backgroundLighten;
}

/** How far the UI has shifted toward a light mode (0 = dark, 1 = light). */
export function getLightModeAmount(): number {
  return smoothstep(LIGHT_MODE_FROM, LIGHT_MODE_TO, backgroundLighten);
}

/**
 * Set the background brightness lift, invalidate the cached palette so the
 * next `getActivePalette()` reads it, and persist the choice.
 */
export function setBackgroundLighten(value: number): void {
  const next = clampLighten(value);
  if (next === backgroundLighten) return;
  backgroundLighten = next;
  activePaletteCache = null;
  try {
    localStorage.setItem(BACKGROUND_LIGHTEN_KEY, String(next));
  } catch {
    /* storage unavailable (private mode / tests) — keep the in-memory value */
  }
}

/** Restore a persisted brightness choice, if any. */
function loadBackgroundLighten(): void {
  try {
    const stored = localStorage.getItem(BACKGROUND_LIGHTEN_KEY);
    if (stored === null) return;
    const v = Number(stored);
    if (Number.isFinite(v)) backgroundLighten = clampLighten(v);
  } catch {
    /* storage unavailable — fall back to the default */
  }
}

/**
 * Return a copy of a palette with its dark background tokens lifted by
 * `backgroundLighten`. The curated `PALETTES` data stays pristine; only the
 * palette served to the UI is brightened.
 *
 * Once the backdrop crosses into the light half, the foreground tokens
 * crossfade toward dark ink and the accent gold is deepened, so text stays
 * readable instead of washing out (white-on-white). Panels are capped a little
 * below the base so a raised surface never fully merges with the backdrop.
 */
function liftBackground(p: Palette): Palette {
  const t = backgroundLighten;
  const panelLift = Math.min(t, 0.8);
  const light = getLightModeAmount();
  return {
    ...p,
    base: lighten(p.base, t),
    surface: lighten(p.surface, panelLift),
    surfaceAlt: lighten(p.surfaceAlt, panelLift),
    text: mix(p.text, INK, light),
    textSecondary: mix(p.textSecondary, INK_SECONDARY, light),
    textFaint: mix(p.textFaint, INK_FAINT, light),
    gold: mix(p.gold, darken(p.gold, 0.45), light),
  };
}

function randomEyeIdFor(index: number): string {
  const ids = PALETTES[index]?.eyeIds ?? [];
  if (!ids.length) return "classic";
  return ids[Math.floor(Math.random() * ids.length)];
}

/**
 * Index to start on: the stored theme when it is still a known one, otherwise a
 * random theme (the original behaviour for a first visit).
 *
 * Pure so the fallback can be tested without reloading the module — `ensureTheme`
 * only ever runs its pick once per page load.
 */
export function resolveInitialThemeIndex(storedId: string | null): number {
  const i = storedId ? PALETTES.findIndex((p) => p.id === storedId) : -1;
  return i >= 0 ? i : Math.floor(Math.random() * PALETTES.length);
}

/**
 * Pick the theme: the stored choice if there is one, otherwise a random theme.
 *
 * It used to be random on every load, which made a chosen theme impossible to
 * keep — and left nothing for a signed-in player's saved preference to override.
 */
export function ensureTheme(): void {
  if (activeIndex < 0) {
    loadBackgroundLighten();
    activeIndex = resolveInitialThemeIndex(loadThemeId());
    activePaletteCache = null;
  }
  if (!activeEyeId || !PALETTES[activeIndex].eyeIds.includes(activeEyeId)) {
    activeEyeId = randomEyeIdFor(activeIndex);
  }
}

/** Advance to the next palette and re-pick a complementary eye style. */
export function cyclePalette(): Palette {
  activeIndex = (activeIndex + 1) % PALETTES.length;
  activeEyeId = randomEyeIdFor(activeIndex);
  activePaletteCache = null;
  persistThemeId(PALETTES[activeIndex].id);
  return getActivePalette();
}

/** Force a specific palette by id (used by the preview / tests). */
export function setActivePalette(id: string): void {
  const i = PALETTES.findIndex((p) => p.id === id);
  if (i < 0) return;
  activeIndex = i;
  activePaletteCache = null;
  if (!activeEyeId || !PALETTES[i].eyeIds.includes(activeEyeId)) {
    activeEyeId = randomEyeIdFor(i);
  }
  persistThemeId(id);
}

/**
 * The theme the player explicitly chose, or null if they never did.
 *
 * Distinct from `getActivePaletteId()`: a first visit picks a random theme and
 * stores nothing, so null here is how a preference sync tells "never chose"
 * from "chose one" (and avoids saving a random pick as a preference).
 */
export function getStoredThemeId(): string | null {
  return loadThemeId();
}

/** The active theme's id, e.g. to save as a preference. */
export function getActivePaletteId(): string {
  return PALETTES[activeIndex < 0 ? 0 : activeIndex].id;
}

export function getActivePalette(): Palette {
  const i = activeIndex < 0 ? 0 : activeIndex;
  if (!activePaletteCache) activePaletteCache = liftBackground(PALETTES[i]);
  return activePaletteCache;
}

/** The id of the eye style paired with the active theme (resolve via ./eyes). */
export function getActiveEyeId(): string {
  if (!activeEyeId) ensureTheme();
  return activeEyeId ?? "classic";
}

/**
 * The three backdrop gradient stops for a palette, mirroring the mixing used
 * by theme-background.ts: dark edge → accent-tinted middle → dark edge.
 */
export function backdropStops(
  palette: Palette = getActivePalette(),
): [number, number, number] {
  return [
    mix(palette.base, palette.primary, 0.1),
    mix(palette.base, palette.primary, 0.32),
    mix(palette.base, palette.primary, 0.06),
  ];
}

/**
 * Three preview colours (dark → mid → light) for the menu brightness slider
 * track. Derived from the *raw* palette (so it shows the theme's hue, not the
 * current lift) across the whole adjustable range, so the player can see the
 * colour scheme and how far the backdrop can brighten before dragging.
 */
export function backgroundPreviewStops(): [number, number, number] {
  const p = PALETTES[activeIndex < 0 ? 0 : activeIndex];
  const dark = mix(p.base, p.primary, 0.1);
  const mid = mix(
    lighten(p.base, BACKGROUND_LIGHTEN_MAX * 0.5),
    p.primary,
    0.3,
  );
  const light = mix(lighten(p.base, BACKGROUND_LIGHTEN_MAX), p.primary, 0.2);
  return [dark, mid, light];
}

/**
 * The current backdrop gradient colours (dark edge → accent-tinted middle →
 * dark edge) at the *live* brightness, mirroring theme-background.ts. Used for
 * the theme button's built-in display, which brightens with the slider.
 */
export function backgroundSwatchStops(): [number, number, number] {
  const p = getActivePalette();
  return [
    mix(p.base, p.primary, 0.1),
    mix(p.base, p.primary, 0.32),
    mix(p.base, p.primary, 0.06),
  ];
}

/**
 * Shared CSS colour config used by the lobby and settings scenes. Reading it
 * live keeps those screens in step with the active theme.
 */
export interface UiColors {
  text: {
    primary: string;
    secondary: string;
    accent: string;
    success: string;
    error: string;
  };
  buttons: {
    create: string;
    join: string;
    browse: string;
    back: string;
    start: string;
  };
  /** Raised panel / card backgrounds (DOM tables, settings panels). */
  surface: string;
  surfaceAlt: string;
  /** Curated accent for highlights (medals, headings, focus rings). */
  gold: string;
  accent: string;
  /** Accent at low alpha, for CSS borders and tints. */
  border: string;
}

export function uiColors(): UiColors {
  const p = getActivePalette();
  return {
    text: {
      primary: hex(p.text),
      secondary: hex(p.textSecondary),
      accent: hex(p.gold),
      success: hex(p.success),
      error: hex(p.error),
    },
    buttons: {
      create: hex(p.primary),
      join: hex(p.secondary),
      browse: hex(p.gold),
      back: "#757575",
      start: hex(p.primary),
    },
    surface: hex(p.surface),
    surfaceAlt: hex(p.surfaceAlt),
    gold: hex(p.gold),
    accent: hex(p.primary),
    border: rgbaCss(p.primary, 0.35),
  };
}
