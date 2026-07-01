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
    this.load.audio(ASSET_KEYS.TURN_NOTIFICATION, [
      "assets/audio/turn-notification.ogg",
      "assets/audio/turn-notification.m4a",
    ]);
  }

  public create(): void {
    const texture = this.textures.get(ASSET_KEYS.CARDS);
    texture.setFilter(Phaser.Textures.FilterMode.NEAREST);
    const onLoaded = (window as any).onGameAssetsLoaded;
    if (typeof onLoaded === "function") {
      onLoaded();
    }
    this.scene.start(SCENE_KEYS.MENU);
  }
}
