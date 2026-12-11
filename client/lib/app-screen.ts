// client/lib/app-screen.ts
//
// Which app screen the current URL and history entry describe.
//
// The menu, Solo setup, the lobby and the account screen used to be in-memory
// state only: every one of them rendered on `/`, so the browser's Back button
// left remi.ba instead of closing the screen. Each screen now owns a real URL
// and a history entry, with the menu as the entry underneath it.
//
// This module is the pure half of that: the path table and the history-state
// marker. The DOM work (opening/closing screens, `pushState`) stays in
// `main.ts`, and nothing here imports Phaser or the shell.
//
// `game` is deliberately not a path. A live match cannot be reconstructed from
// a URL, so a match takes over the entry of the screen it was launched from and
// keeps that URL: refreshing `/online` returns to the lobby (which can restore
// the room), not to a dead board.
export type AppScreen = "menu" | "solo" | "online" | "settings" | "game";

/** Screens that a URL can point at. A match has no URL of its own. */
export type RoutedScreen = Exclude<AppScreen, "game">;

/** Canonical path for each addressable screen. */
export const SCREEN_PATHS: Record<RoutedScreen, string> = {
  menu: "/",
  solo: "/solo",
  online: "/online",
  settings: "/settings",
};

/** History-state key. Namespaced so it cannot collide with another app value. */
const STATE_KEY = "remiScreen";

export type ScreenHistoryState = { [STATE_KEY]: AppScreen };

/** True when `value` names one of the app's screens. */
export function isAppScreen(value: unknown): value is AppScreen {
  return (
    value === "menu" ||
    value === "solo" ||
    value === "online" ||
    value === "settings" ||
    value === "game"
  );
}

/** The `history.state` payload for an entry that belongs to the app. */
export function historyStateFor(screen: AppScreen): ScreenHistoryState {
  return { [STATE_KEY]: screen };
}

/**
 * Read a screen out of `history.state`, or null when the entry is not ours.
 *
 * A foreign entry (the page the player navigated in from) has no state, so the
 * caller falls back to the URL rather than treating it as the menu.
 */
export function screenFromHistoryState(state: unknown): AppScreen | null {
  if (!state || typeof state !== "object") return null;
  const value = (state as Record<string, unknown>)[STATE_KEY];
  return isAppScreen(value) ? value : null;
}

/** Canonical URL for a screen that can be linked to. */
export function pathForScreen(screen: RoutedScreen): string {
  return SCREEN_PATHS[screen];
}

/**
 * Map a pathname onto a screen.
 *
 * Only the canonical paths count: an unknown path is not the menu, so the boot
 * code can rewrite it to `/` instead of leaving a misleading address bar. One
 * trailing slash is tolerated because browsers and hand-typed links produce it.
 * `/index.html` maps to the menu too — that is the same document, not a screen.
 */
export function screenFromPath(pathname: string): RoutedScreen | null {
  const path =
    pathname.length > 1 && pathname.endsWith("/")
      ? pathname.slice(0, -1)
      : pathname;
  if (path === "/" || path === "/index.html") return "menu";
  if (path === SCREEN_PATHS.solo) return "solo";
  if (path === SCREEN_PATHS.online) return "online";
  if (path === SCREEN_PATHS.settings) return "settings";
  return null;
}
