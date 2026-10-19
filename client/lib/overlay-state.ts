// client/lib/overlay-state.ts
//
// Which full-screen DOM overlay is currently covering the menu.
//
// The overlays are lazy-loaded, but the shell needs to know whether one is
// open before it re-shows the menu chrome (the engine can finish booting while
// an overlay is up). This module holds only that bit of state, so the engine
// side can ask without importing the overlay modules themselves — which would
// drag their code back onto the menu's critical path.

export type MenuOverlay = "setup" | "settings" | "lobby";

const open = new Set<MenuOverlay>();

export function setOverlayOpen(overlay: MenuOverlay, isOpen: boolean): void {
  if (isOpen) open.add(overlay);
  else open.delete(overlay);
}

/** True when any overlay is covering the menu. */
export function isMenuOverlayOpen(): boolean {
  return open.size > 0;
}
