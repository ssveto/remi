// client/lib/backdrop-bfcache.ts
//
// Keep the menu's Canvas 2D backdrop across a back/forward-cache navigation.
//
// `pagehide` fires both for a real unload and when the browser parks the page
// in the back/forward cache. Destroying the canvas in both cases left the
// restored document with no theme background (and no way to repaint it) until
// a full refresh re-ran the boot module. This installs the pair of handlers:
// pause for a cached navigation, destroy only on a real unload, and resume
// (recreating if necessary) on `pageshow`.
import type { Backdrop2D } from "./backdrop-2d";

export interface BackdropBfcacheDeps {
  getBackdrop(): Backdrop2D | null;
  setBackdrop(backdrop: Backdrop2D | null): void;
  /** Builds a fresh backdrop; called only if the cached one is missing. */
  createBackdrop(): Backdrop2D;
  /** Whether the backdrop should be visible (the menu is not behind a match). */
  isVisible(): boolean;
  setVisible(visible: boolean): void;
  /** Re-attaches the decorative overlay after a defensive recreation. */
  onRestore?(backdrop: Backdrop2D): void;
}

export function installBackdropBfcache(
  deps: BackdropBfcacheDeps,
  win: Pick<Window, "addEventListener" | "innerWidth" | "innerHeight">,
): void {
  win.addEventListener("pagehide", (event: PageTransitionEvent) => {
    const backdrop = deps.getBackdrop();
    if (event.persisted) {
      // The document and its canvas survive in the cache; just stop drawing.
      backdrop?.setRunning(false);
      return;
    }
    backdrop?.destroy();
    deps.setBackdrop(null);
  });

  win.addEventListener("pageshow", (event: PageTransitionEvent) => {
    if (!event.persisted) return;

    let backdrop = deps.getBackdrop();
    if (!backdrop) {
      // Defensive: a cached document should still own its canvas, but never
      // restore onto the bare body background if it does not.
      backdrop = deps.createBackdrop();
      deps.setBackdrop(backdrop);
      deps.onRestore?.(backdrop);
    }

    backdrop.resize(win.innerWidth, win.innerHeight);
    backdrop.refresh();
    deps.setVisible(deps.isVisible());
  });
}
