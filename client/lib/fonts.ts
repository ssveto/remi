// client/lib/fonts.ts

/**
 * Self-hosted web fonts. woff2 files live in public/assets/fonts/;
 * @font-face declarations are in index.html.
 *
 * PreloadScene awaits document.fonts.load() per weight before starting
 * MenuScene, so the first Phaser canvas text render uses the correct font
 * (canvas text needs the font registered before add.text() is called,
 * otherwise it falls back to Arial with wrong metrics).
 *
 * Pairing:
 *   Outfit  — geometric, Futura-like. Menus, core UI headers, buttons, player names.
 *   DM Sans — low-contrast, legible at small sizes. Timers, scoreboards, mini labels, body.
 *
 * Fallback chain guarantees text renders even if a font fails to load.
 */
export const FONT_FAMILIES = {
  /** Outfit — menus / headers / buttons / player names */
  heading: '"Outfit", "Arial", sans-serif',
  /** DM Sans — timers / scoreboards / labels / body */
  data: '"DM Sans", "Arial", sans-serif',
} as const;
