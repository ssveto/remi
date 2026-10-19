import * as Phaser from "phaser";
import { ASSET_KEYS, SCENE_KEYS } from "./common";

export class PreloadScene extends Phaser.Scene {
  constructor() {
    super({ key: SCENE_KEYS.PRELOAD });
  }

  public preload(): void {
    this.load.image("playing-cards", "assets/images/playing-cards.png");
    this.load.image(ASSET_KEYS.MIC, "assets/images/mic.png");
    this.load.audio(ASSET_KEYS.TURN_NOTIFICATION, [
      "assets/audio/turn-notification.ogg",
      "assets/audio/turn-notification.m4a",
    ]);
  }

  public create(): void {
    // The menu does not use the card atlas, so load it in the background
    // instead of blocking the first interactive frame.
    this.scene.launch(SCENE_KEYS.CARD_PRELOAD);

    // The OAuth hash token is captured at boot (lib/auth.ts), not here: the menu
    // now paints before this scene exists, so sign-in must not depend on it.

    // Wait for the fonts the menu actually paints with, not all six weights.
    // Canvas text is rasterized once at creation, so a weight that resolves
    // after its Text object exists would be stuck on the fallback — but the
    // menu only ever uses Outfit 400/700 and DM Sans 400. The rest are loaded
    // in the background below, well before any screen that needs them.
    const criticalFonts = [
      document.fonts.load('400 16px "Outfit"'),
      document.fonts.load('700 16px "Outfit"'),
      document.fonts.load('400 16px "DM Sans"'),
    ];

    // Not awaited: these are used by settings/game screens, reached by user
    // interaction long after this resolves.
    const deferredFonts = [
      document.fonts.load('600 16px "Outfit"'),
      document.fonts.load('500 16px "DM Sans"'),
      document.fonts.load('700 16px "DM Sans"'),
    ];

    Promise.all(criticalFonts)
      .catch(() => {
        // Fonts failed to load — fall back to Arial. Game still runs.
      })
      .finally(() => {
        const onLoaded = window.onGameAssetsLoaded;
        if (typeof onLoaded === "function") {
          onLoaded();
        }
        // The menu is DOM and already on screen; there is no scene to start.
        // Stop this one so the engine idles until a match is requested.
        this.scene.stop();

        // Start the remaining weights only after the menu is on its way, so
        // they never delay the first interactive frame.
        void Promise.all(deferredFonts).catch(() => {});
      });
  }
}
