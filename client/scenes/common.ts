// client/scenes/common.ts
import { darken, getActivePalette } from "../lib/palette";

/**
 * Scene keys for all game scenes
 */
export const SCENE_KEYS = {
  PRELOAD: "PreloadScene",
  CARD_PRELOAD: "CardPreloadScene",
  GAME: "GameScene",
} as const;

/**
 * Asset keys for Phaser assets
 */
export const ASSET_KEYS = {
  TITLE: "TITLE",
  CLICK_TO_START: "CLICK_TO_START",
  CARDS: "CARDS",
  /** The chosen card back, a standalone image rather than an atlas frame. */
  CARD_BACK: "CARD_BACK",
  TURN_NOTIFICATION: "turn-notification",
  MIC: "mic-icon",
} as const;

/**
 * Game-level events emitted for assets loaded outside the startup path.
 */
export const ASSET_EVENTS = {
  CARD_ATLAS_READY: "card-atlas-ready",
} as const;

/**
 * Color palette
 *
 * These tokens are the flat view of the active theme (see lib/palette.ts).
 * They start on the default palette and are refreshed by `refreshColors()`
 * whenever the theme changes, so scenes can keep reading `COLORS.X` as before.
 */
export const COLORS = {
  PRIMARY: 0x4caf50,
  SECONDARY: 0x2196f3,
  SUCCESS: 0x4caf50,
  WARNING: 0xffc107,
  ERROR: 0xf44336,
  BACKGROUND: 0x1a1a1a,
  /** Table felt — background only. Never use as an interactive/tint color. */
  FELT: 0x2e8b57,
  /** Neutral raised surfaces (panels, tables, toasts). */
  SURFACE: 0x16161c,
  SURFACE_ALT: 0x1f1f28,
  TEXT: 0xffffff,
  TEXT_SECONDARY: 0xc7ccd6,
  TEXT_FAINT: 0x8a8f98,
};

/** Pull every flat token from the active theme. Call after a theme change. */
export function refreshColors(): void {
  const p = getActivePalette();
  COLORS.PRIMARY = p.primary;
  COLORS.SECONDARY = p.secondary;
  COLORS.SUCCESS = p.success;
  COLORS.WARNING = p.warning;
  COLORS.ERROR = p.error;
  COLORS.BACKGROUND = p.base;
  COLORS.FELT = darken(p.primary, 0.55);
  COLORS.SURFACE = p.surface;
  COLORS.SURFACE_ALT = p.surfaceAlt;
  COLORS.TEXT = p.text;
  COLORS.TEXT_SECONDARY = p.textSecondary;
  COLORS.TEXT_FAINT = p.textFaint;
}

/**
 * Z-depth layers
 */
export const DEPTHS = {
  BACKGROUND: 0,
  CARDS: 10,
  SELECTED_CARDS: 20,
  DRAG_CARD: 100,
  UI: 500,
  POPUP: 1000,
} as const;

/**
 * Game configuration constants
 */
export const GAME_CONSTANTS = {
  MAX_HAND_SIZE: 15,
  INITIAL_HAND_SIZE: 14,
  MIN_MELD_SIZE: 3,
  OPENING_REQUIREMENT: 51,
  TURN_VIBRATE_PATTERN: [60, 80, 60],
  TURN_SOUND_VOLUME: 0.6,
} as const;
