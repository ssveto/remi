// client/globals.d.ts
//
// Ambient augmentations for browser globals this app writes onto `window`
// (the running game instance and the preload-ready callback) plus the
// non-standard iOS Safari `navigator.standalone` flag.
import type * as Phaser from "phaser";

declare global {
  interface Window {
    /** The running Phaser game instance, set by main.ts. */
    game?: Phaser.Game;
    /** Invoked by the preload scene once all assets have loaded. */
    onGameAssetsLoaded?: () => void;
  }

  interface Navigator {
    /** True when launched from an iOS home-screen shortcut (standalone). */
    standalone?: boolean;
  }
}
