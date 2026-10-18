// client/lib/theme-modules.ts
//
// Which optional visual "modules" of the theme are switched on. The menu's
// theme popup flips these on/off (individually, or all at once) and the choice
// is persisted so it survives a reload / scene restart.
//
// Phaser-free on purpose (like `palette.ts`) so it can be unit-tested and read
// from any context.

/** The toggleable pieces of the theme. */
export type ThemeModule = "eyes" | "ambience" | "crest" | "familiar";

export interface ThemeModuleInfo {
  id: ThemeModule;
  /** Display name shown in the theme popup. */
  name: string;
  /** One-line description shown under the name. */
  description: string;
}

export const THEME_MODULES: ThemeModuleInfo[] = [
  { id: "eyes", name: "Oči", description: "Lice koje prati kursor" },
  { id: "ambience", name: "Ambijent", description: "Čestice u pozadini" },
  { id: "crest", name: "Grb", description: "Znak teme" },
  { id: "familiar", name: "Ljubimac", description: "Pratilac pored lica" },
];

const MODULE_KEY = "remi.themeModules";

const DEFAULTS: Record<ThemeModule, boolean> = {
  eyes: false,
  ambience: true,
  crest: true,
  familiar: true,
};

let loaded = false;
const enabled: Record<ThemeModule, boolean> = { ...DEFAULTS };

function load(): void {
  if (loaded) return;
  loaded = true;
  try {
    const raw = localStorage.getItem(MODULE_KEY);
    if (raw === null) return; // first run — keep the defaults
    const on = new Set(
      raw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    );
    for (const m of THEME_MODULES) enabled[m.id] = on.has(m.id);
  } catch {
    /* storage unavailable (private mode / tests) — keep defaults */
  }
}

function save(): void {
  try {
    const list = THEME_MODULES.filter((m) => enabled[m.id]).map((m) => m.id);
    localStorage.setItem(MODULE_KEY, list.join(","));
  } catch {
    /* storage unavailable — in-memory value stands */
  }
}

/** Is a module currently switched on? */
export function isModuleEnabled(id: ThemeModule): boolean {
  load();
  return enabled[id];
}

/** Turn a module on/off and persist the change. */
export function setModuleEnabled(id: ThemeModule, on: boolean): void {
  load();
  if (enabled[id] === on) return;
  enabled[id] = on;
  save();
}

/** Turn every module on or off at once. */
export function setAllModules(on: boolean): void {
  load();
  for (const m of THEME_MODULES) enabled[m.id] = on;
  save();
}

/** The ids of every module currently switched on. */
export function getEnabledModules(): ThemeModule[] {
  load();
  return THEME_MODULES.filter((m) => enabled[m.id]).map((m) => m.id);
}

/** Restore defaults (used by tests). */
export function resetThemeModules(): void {
  for (const m of THEME_MODULES) enabled[m.id] = DEFAULTS[m.id];
  loaded = true;
  save();
}
