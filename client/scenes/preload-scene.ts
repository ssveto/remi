import * as Phaser from "phaser";
import { ASSET_KEYS, SCENE_KEYS } from "./common";

export class PreloadScene extends Phaser.Scene {
  constructor() {
    super({ key: SCENE_KEYS.PRELOAD });
  }

  public preload(): void {
    this.load.spritesheet(ASSET_KEYS.CARDS, "assets/images/spritesheet.png", {
      frameWidth: 219,
      frameHeight: 312,
      spacing: 4,
      margin: 0,
      //endFrame: 55, // 55 cards total (0-54)
    });
    this.load.image("playing-cards", "assets/images/playing-cards.png");
    this.load.image(ASSET_KEYS.MIC, "assets/images/mic.png");
    this.load.audio(ASSET_KEYS.TURN_NOTIFICATION, [
      "assets/audio/turn-notification.ogg",
      "assets/audio/turn-notification.m4a",
    ]);
  }

  public create(): void {
    const texture = this.textures.get(ASSET_KEYS.CARDS);
    // NEAREST keeps pips and numbers crisp on the downscaled atlas (~0.5x).
    // It can shimmer slightly while dragging; author the atlas at the exact
    // display size, or switch to LINEAR, if that becomes a problem.
    texture.setFilter(Phaser.Textures.FilterMode.NEAREST);

    // capture the access token handed back by the OAuth callback redirect
    const hash = window.location.hash.slice(1);
    const params = new URLSearchParams(hash);
    const tok = params.get("accessToken");
    if (tok) {
      localStorage.setItem("accessToken", tok);
      // strip it from the address bar so it doesn't leak into history / Referer
      window.history.replaceState({}, "", window.location.pathname);
    }

    // Wait for web fonts so the first Phaser text render uses the correct font.
    // document.fonts.load() requires the @font-face rules from index.html to be
    // in the document CSS, which they are by the time this runs.
    const fontLoads = [
      document.fonts.load('400 16px "Outfit"'),
      document.fonts.load('600 16px "Outfit"'),
      document.fonts.load('700 16px "Outfit"'),
      document.fonts.load('400 16px "DM Sans"'),
      document.fonts.load('500 16px "DM Sans"'),
      document.fonts.load('700 16px "DM Sans"'),
    ];

    Promise.all(fontLoads)
      .catch(() => {
        // Fonts failed to load — fall back to Arial. Game still runs.
      })
      .finally(() => {
        const onLoaded = window.onGameAssetsLoaded;
        if (typeof onLoaded === "function") {
          onLoaded();
        }
        this.scene.start(SCENE_KEYS.MENU);
      });
  }
}
