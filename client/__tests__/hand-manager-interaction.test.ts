/**
 * Regression coverage for hand-card interaction.
 *
 * Cards used to be made clickable from the draw tween's `onComplete`. The
 * multiplayer hand update calls `updateHandDisplay()` in the same tick that
 * `addCard()` starts that tween, and a reflow retarget kills the freshly added
 * tween before it ever runs — so `onComplete` never fired and the card was left
 * interactive/draggable but with no `pointerup` handler. It could be dragged,
 * but never selected.
 */
import { beforeAll, describe, expect, it, jest } from "@jest/globals";

jest.unstable_mockModule("phaser", () => ({
  __esModule: true,
  default: {},
  Math: { Distance: { Between: () => 0 } },
}));

let HandManager: typeof import("../scenes/managers/HandManager").HandManager;
let Card: typeof import("../lib/card").Card;

beforeAll(async () => {
  ({ HandManager } = await import("../scenes/managers/HandManager"));
  ({ Card } = await import("../lib/card"));
});

// A complete `LayoutMetrics`: the hand reads its geometry through
// `computeGameLayout`, which needs the button and the safe-zone edges too.
const METRICS = {
  safeZone: {
    left: 0,
    top: 0,
    right: 1000,
    bottom: 800,
    width: 1000,
    height: 800,
    centerX: 500,
    centerY: 400,
  },
  visibleArea: {
    left: 0,
    top: 0,
    right: 1000,
    bottom: 800,
    width: 1000,
    height: 800,
    centerX: 500,
    centerY: 400,
  },
  uiScale: 1,
  cardWidth: 100,
  cardHeight: 140,
  handGap: 160,
  gap: 50,
  fontSize: { tiny: 22, small: 28, normal: 36, large: 52, score: 32 },
  button: { width: 400, height: 80 },
  padding: 50,
  isMobile: false,
};

function makeSprite(x = 0, y = 0): any {
  const data: Record<string, unknown> = {};
  const listeners: Record<string, Array<(...args: any[]) => void>> = {};

  const sprite: any = {
    x,
    y,
    input: {},
    scene: {},
    setOrigin: jest.fn(function (this: any) {
      return this;
    }),
    setDisplaySize: jest.fn(function (this: any) {
      return this;
    }),
    setInteractive: jest.fn(function (this: any) {
      return this;
    }),
    setFrame: jest.fn(function (this: any) {
      return this;
    }),
    setDepth: jest.fn(function (this: any) {
      return this;
    }),
    setScale: jest.fn(function (this: any) {
      return this;
    }),
    setTint: jest.fn(function (this: any) {
      return this;
    }),
    clearTint: jest.fn(function (this: any) {
      return this;
    }),
    setY: jest.fn(function (this: any, nextY: number) {
      this.y = nextY;
      return this;
    }),
    setPosition: jest.fn(function (this: any, nextX: number, nextY: number) {
      this.x = nextX;
      this.y = nextY;
      return this;
    }),
    setData(keyOrObject: any, value?: unknown) {
      if (typeof keyOrObject === "string") {
        data[keyOrObject] = value;
      } else {
        Object.assign(data, keyOrObject);
      }
      return this;
    },
    getData(key: string) {
      return data[key];
    },
    on: jest.fn(function (
      this: any,
      event: string,
      handler: (...args: any[]) => void,
    ) {
      (listeners[event] ||= []).push(handler);
      return this;
    }),
    emit(event: string, ...args: any[]) {
      (listeners[event] || []).forEach((handler) => handler(...args));
      return this;
    },
    removeAllListeners: jest.fn(),
    destroy: jest.fn(),
  };

  return sprite;
}

function makeZone(x: number, y: number, width: number, height: number): any {
  const zone: any = {
    x,
    y,
    width,
    height,
    setRectangleDropZone: jest.fn(function (this: any) {
      return this;
    }),
    setOrigin: jest.fn(function (this: any) {
      return this;
    }),
    setData: jest.fn(function (this: any) {
      return this;
    }),
    setDepth: jest.fn(function (this: any) {
      return this;
    }),
    setPosition: jest.fn(function (this: any, nextX: number, nextY: number) {
      this.x = nextX;
      this.y = nextY;
      return this;
    }),
    setSize: jest.fn(function (
      this: any,
      nextWidth: number,
      nextHeight: number,
    ) {
      this.width = nextWidth;
      this.height = nextHeight;
      return this;
    }),
    destroy: jest.fn(),
  };
  return zone;
}

function makeScene(): any {
  return {
    scale: { width: 1000 },
    add: {
      image: jest.fn((x: number, y: number) => makeSprite(x, y)),
      zone: jest.fn((x: number, y: number, w: number, h: number) =>
        makeZone(x, y, w, h),
      ),
    },
    input: { setDraggable: jest.fn() },
    tweens: {
      // A tween that was just added: Phaser leaves `end` at 0 until the first
      // tick, which is exactly why the immediate reflow retargets it.
      add: jest.fn(() => ({
        data: [
          { key: "x", end: 0 },
          { key: "y", end: 0 },
        ],
      })),
      getTweensOf: jest.fn(() => [
        {
          data: [
            { key: "x", end: 0 },
            { key: "y", end: 0 },
          ],
        },
      ]),
      killTweensOf: jest.fn(),
    },
    time: { now: 1000 },
    textures: { get: jest.fn(() => ({ source: [{}], frameTotal: 60 })) },
    sys: { displayList: {} },
  };
}

function makeHandManager(scene: any): any {
  return new HandManager(scene, {
    isMultiplayer: () => true,
    getCardId: (card: any) => card.serverId || card.id,
    hasPlayerOpened: () => false,
    onSelectionChanged: () => {},
    getLayoutMetrics: () => METRICS as any,
  });
}

function click(sprite: any, scene: any): void {
  sprite.emit("pointerdown", { x: 10, y: 10 });
  scene.time.now = 1050;
  sprite.emit("pointerup", { x: 10, y: 10 });
}

describe("HandManager reconcile", () => {
  const hand = (...ids: string[]) =>
    ids.map((id, index) => new Card("HEART", index + 2, true, id));

  it("preserves sprites for cards that survive an update", () => {
    const scene = makeScene();
    const manager = makeHandManager(scene);

    manager.setHand(hand("a", "b"));
    const [first, second] = manager.getHandSprites();

    manager.setHand(hand("a", "b"));

    expect(manager.getHandSprites()).toEqual([first, second]);
    expect(first.destroy).not.toHaveBeenCalled();
    expect(second.destroy).not.toHaveBeenCalled();
  });

  it("destroys only the sprites for cards that left the hand", () => {
    const scene = makeScene();
    const manager = makeHandManager(scene);

    manager.setHand(hand("a", "b", "c"));
    const [a, b, c] = manager.getHandSprites();

    manager.setHand(hand("a", "c"));

    expect(b.destroy).toHaveBeenCalledTimes(1);
    expect(a.destroy).not.toHaveBeenCalled();
    expect(c.destroy).not.toHaveBeenCalled();
    expect(manager.getHandSprites()).toEqual([a, c]);
    expect(manager.getHandCards().map((card: any) => card.id)).toEqual([
      "a",
      "c",
    ]);
  });

  it("reorders without recreating sprites", () => {
    const scene = makeScene();
    const manager = makeHandManager(scene);

    manager.setHand(hand("a", "b", "c"));
    const [a, b, c] = manager.getHandSprites();

    manager.setHand(hand("c", "a", "b"));

    expect(manager.getHandSprites()).toEqual([c, a, b]);
    expect(a.destroy).not.toHaveBeenCalled();
    expect(b.destroy).not.toHaveBeenCalled();
    expect(c.destroy).not.toHaveBeenCalled();
  });

  it("animates a new card from the supplied source position", () => {
    const scene = makeScene();
    const manager = makeHandManager(scene);

    manager.setHand(hand("a"));
    scene.tweens.add.mockClear();

    manager.reconcile(hand("a", "b"), {
      sourcePosition: (cardId: string) =>
        cardId === "b" ? { x: 7, y: 9 } : null,
    });

    const drawTween = scene.tweens.add.mock.calls
      .map((call: any[]) => call[0])
      .find((tween: any) => tween.targets?.cardData?.id === "b");
    expect(drawTween).toBeDefined();
    // The sprite is created at the source; the tween carries it to its slot.
    expect(scene.add.image).toHaveBeenCalledWith(
      7,
      9,
      expect.any(String),
      expect.any(Number),
    );
  });

  it("keeps hand cards at the metrics size instead of resetting their scale", () => {
    // A full hand replacement used to call `setScale(1)` right after
    // `setDisplaySize`, which shrank the card back to the atlas raster: hand
    // cards rendered at 110x156 while melds and piles used the (larger) metric,
    // so the piles looked bigger than the hand.
    const scene = makeScene();
    const manager = makeHandManager(scene);

    manager.setHand(hand("a", "b"));

    const [a, b] = manager.getHandSprites();
    expect(a.setScale).not.toHaveBeenCalled();
    expect(b.setScale).not.toHaveBeenCalled();
    expect(a.setDisplaySize).toHaveBeenCalledWith(
      METRICS.cardWidth,
      METRICS.cardHeight,
    );
  });

  it("does not tween card scale when a new card flies in", () => {
    const scene = makeScene();
    const manager = makeHandManager(scene);

    manager.setHand(hand("a"));
    scene.tweens.add.mockClear();

    manager.reconcile(hand("a", "b"), {
      sourcePosition: (cardId: string) =>
        cardId === "b" ? { x: 7, y: 9 } : null,
    });

    const drawTween = scene.tweens.add.mock.calls
      .map((call: any[]) => call[0])
      .find((tween: any) => tween.targets?.cardData?.id === "b");

    expect(drawTween).toBeDefined();
    // Size is `setDisplaySize`'s job; a scale tween here overrode it.
    expect(drawTween.scaleX).toBeUndefined();
    expect(drawTween.scaleY).toBeUndefined();
  });

  it("keeps selection on surviving cards and drops it for removed ones", () => {
    const scene = makeScene();
    const manager = makeHandManager(scene);

    manager.setHand(hand("a", "b", "c"));
    const [a, b] = manager.getHandSprites();
    click(a, scene);
    click(b, scene);
    expect(manager.getSelectionCount()).toBe(2);

    manager.setHand(hand("a", "c"));

    expect(
      manager.getSelectedCardsInOrder().map((card: any) => card.id),
    ).toEqual(["a"]);
    expect(manager.getSelectionCount()).toBe(1);
  });

  it("addCard returns the sprite it added", () => {
    const scene = makeScene();
    const manager = makeHandManager(scene);

    const sprite = manager.addCard(new Card("CLUB", 9, true, "z"), 0, 0);

    expect(manager.getHandSprites()).toContain(sprite);
    expect(sprite.cardData.id).toBe("z");
  });

  it("is idempotent: a repeated reconcile creates no sprites or tweens", () => {
    const scene = makeScene();
    const manager = makeHandManager(scene);

    manager.setHand(hand("a", "b"));
    scene.add.image.mockClear();
    scene.tweens.add.mockClear();

    manager.setHand(hand("a", "b"));

    expect(scene.add.image).not.toHaveBeenCalled();
    expect(scene.tweens.add).not.toHaveBeenCalled();
  });

  it("rebuilds the hand from empty after clearHand", () => {
    const scene = makeScene();
    const manager = makeHandManager(scene);

    manager.setHand(hand("a"));
    manager.clearHand();

    expect(manager.getHandSprites()).toEqual([]);
    expect(manager.getHandCards()).toEqual([]);

    manager.setHand(hand("b"));
    expect(manager.getHandCards().map((card: any) => card.id)).toEqual(["b"]);
  });
});

describe("HandManager card interaction", () => {
  it("binds click handlers when the card is added, before the draw tween completes", () => {
    const scene = makeScene();
    const manager = makeHandManager(scene);

    const sprite = manager.addCard(
      new Card("HEART", 5, true, "card-1"),
      10,
      10,
    );

    // The draw tween is still pending; no onComplete has run.
    expect(sprite.on).toHaveBeenCalledWith("pointerdown", expect.any(Function));
    expect(sprite.on).toHaveBeenCalledWith("pointerup", expect.any(Function));

    click(sprite, scene);
    expect(manager.hasSelection()).toBe(true);
  });

  it("does not stack a second click handler when bound twice", () => {
    const scene = makeScene();
    const manager = makeHandManager(scene);

    const sprite = manager.addCard(
      new Card("HEART", 6, true, "card-2"),
      10,
      10,
    );
    manager.makeCardInteractive(sprite);

    click(sprite, scene);
    // A duplicated handler would select and immediately deselect.
    expect(manager.hasSelection()).toBe(true);
  });

  it("re-enables dragging when the selection is cleared", () => {
    const scene = makeScene();
    const manager = makeHandManager(scene);

    const sprite = manager.addCard(
      new Card("HEART", 7, true, "card-3"),
      10,
      10,
    );
    click(sprite, scene);

    scene.input.setDraggable.mockClear();
    manager.clearSelection();

    expect(scene.input.setDraggable).toHaveBeenCalledWith(sprite, true);
  });
});

/**
 * A hand reflow briefly scaled its duration with the travel distance, which
 * shortened a one-slot reorder to ~165 ms. Next to the 300 ms draw animation
 * that runs at the same time, that read as a snap instead of a slide. The
 * duration is flat again — these tests keep it that way.
 */
describe("HandManager reflow timing", () => {
  const hand = (...ids: string[]) =>
    ids.map((id, index) => new Card("HEART", index + 2, true, id));

  /** Durations of every tween created during `run`. */
  function durationsOf(scene: any, run: () => void): number[] {
    scene.tweens.add.mockClear();
    run();
    return scene.tweens.add.mock.calls
      .map((call: any[]) => call[0].duration)
      .filter((value: unknown) => typeof value === "number");
  }

  it("gives a one-slot reorder the same duration as a full-hand slide", () => {
    // One slot apart...
    const shortScene = makeScene();
    const shortManager = makeHandManager(shortScene);
    shortManager.setHand(hand("a", "b"));
    const shortDurations = durationsOf(shortScene, () =>
      shortManager.setHand(hand("b", "a")),
    );

    // ...versus as far apart as the hand allows.
    const longScene = makeScene();
    const longManager = makeHandManager(longScene);
    longManager.setHand(hand("a", "b", "c", "d"));
    const longDurations = durationsOf(longScene, () =>
      longManager.setHand(hand("d", "c", "b", "a")),
    );

    expect(shortDurations.length).toBeGreaterThan(0);
    expect(longDurations.length).toBeGreaterThan(0);
    expect(new Set(shortDurations)).toEqual(new Set([300]));
    expect(new Set(longDurations)).toEqual(new Set([300]));
  });

  it("matches the draw animation's duration", () => {
    // The two run concurrently when a card is drawn, so a mismatch makes the
    // hand appear to snap into place while the drawn card is still travelling.
    const scene = makeScene();
    const manager = makeHandManager(scene);

    manager.setHand(hand("a", "b"));
    const reflowDurations = durationsOf(scene, () =>
      manager.setHand(hand("b", "a")),
    );

    const drawn = durationsOf(scene, () =>
      manager.addCard(new Card("SPADE", 9, true, "new"), 10, 10),
    );

    expect(new Set(reflowDurations)).toEqual(new Set(drawn));
  });
});
