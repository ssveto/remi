/**
 * Coverage for the typed extension surface UIHelpers attaches to the objects it
 * builds. `createButton` hangs `background` / `label` / `setDisabled` /
 * `setBorderGradient` off a container and `createPlayerCard` hangs `updateInfo`;
 * these are declared on `UIButtonContainer` / `UIPlayerCardContainer` so callers
 * no longer reach through `any`. These tests exercise that surface at runtime.
 *
 * Phaser needs a browser at import time, so it is stubbed. The scene is a small
 * hand-rolled fake that records the calls the helpers make.
 */
import { describe, expect, it, jest } from "@jest/globals";

jest.unstable_mockModule("phaser", () => ({
  __esModule: true,
  Math: {
    DegToRad: (deg: number) => (deg * Math.PI) / 180,
    Clamp: (v: number, min: number, max: number) =>
      Math.min(max, Math.max(min, v)),
  },
  Input: { Events: { POINTER_MOVE: "pointermove", POINTER_UP: "pointerup" } },
  GameObjects: { Events: { DESTROY: "destroy" }, Image: class {} },
}));

const { UIHelpers } = await import("../lib/ui-helpers");

function canvasContext() {
  const gradient = { addColorStop: jest.fn() };
  return {
    createLinearGradient: () => gradient,
    clearRect: jest.fn(),
    beginPath: jest.fn(),
    roundRect: jest.fn(),
    rect: jest.fn(),
    clip: jest.fn(),
    fillRect: jest.fn(),
    stroke: jest.fn(),
    gradient,
  };
}

function makeGraphics() {
  const calls: Array<[string, ...unknown[]]> = [];
  const g: Record<string, unknown> = { calls };
  for (const m of [
    "clear",
    "fillStyle",
    "fillRoundedRect",
    "lineStyle",
    "strokeRoundedRect",
    "beginPath",
    "arc",
    "strokePath",
  ]) {
    g[m] = (...args: unknown[]) => {
      calls.push([m, ...args]);
      return g;
    };
  }
  return g as Record<string, (...a: unknown[]) => unknown> & {
    calls: Array<[string, ...unknown[]]>;
  };
}

function makeText(content: string) {
  const t: Record<string, unknown> = {
    text: content,
    color: undefined as string | undefined,
    width: 100,
    height: 20,
    x: 0,
    y: 0,
  };
  t.setOrigin = () => t;
  t.setShadow = () => t;
  t.setColor = (c: string) => {
    t.color = c;
    return t;
  };
  t.setText = (s: string) => {
    t.text = s;
    return t;
  };
  t.setX = (x: number) => {
    t.x = x;
    return t;
  };
  return t;
}

function makeArc() {
  const a: Record<string, unknown> = { fill: undefined, stroke: undefined };
  a.setStrokeStyle = (w: number, color: number, alpha: number) => {
    a.stroke = { w, color, alpha };
    return a;
  };
  a.setFillStyle = (color: number, alpha: number) => {
    a.fill = { color, alpha };
    return a;
  };
  return a;
}

function makeImage(key: string) {
  const img: Record<string, unknown> = { key, applied: [] as string[] };
  img.setTexture = (k: string) => {
    img.key = k;
    (img.applied as string[]).push(k);
    return img;
  };
  return img;
}

function makeContainer() {
  const handlers: Record<string, () => void> = {};
  const interactiveCalls: unknown[] = [];
  const c: Record<string, unknown> = {
    handlers,
    interactiveCalls,
    disabled: false,
    alpha: 1,
    children: [] as unknown[],
  };
  c.add = (child: unknown) => {
    const items = Array.isArray(child) ? child : [child];
    for (const item of items) (c.children as unknown[]).push(item);
    return c;
  };
  c.setSize = () => c;
  c.setAlpha = (a: number) => {
    c.alpha = a;
    return c;
  };
  c.setInteractive = (opts?: unknown) => {
    interactiveCalls.push(opts);
    c.disabled = false;
    return c;
  };
  c.disableInteractive = () => {
    c.disabled = true;
    return c;
  };
  c.on = (ev: string, cb: () => void) => {
    handlers[ev] = cb;
    return c;
  };
  c.setDepth = () => c;
  c.destroy = () => {
    c.destroyed = true;
    return c;
  };
  return c;
}

function makeScene() {
  const textures = new Map<string, unknown>();
  const tweens = { add: jest.fn() };
  const scene = {
    scale: { width: 800, height: 600 },
    tweens,
    textures: {
      exists: (k: string) => textures.has(k),
      get: (k: string) => textures.get(k),
      createCanvas: (k: string) => {
        const t = { key: k, context: canvasContext(), refresh: jest.fn() };
        textures.set(k, t);
        return t;
      },
      remove: jest.fn(),
    },
    add: {
      container: () => makeContainer(),
      graphics: () => makeGraphics(),
      circle: () => makeArc(),
      image: (_x: number, _y: number, key: string) => makeImage(key),
      text: (_x: number, _y: number, content: string) => makeText(content),
      rectangle: () => {
        const r: Record<string, unknown> = {};
        r.setStrokeStyle = () => r;
        r.setInteractive = () => r;
        r.destroy = () => r;
        return r;
      },
      zone: () => {
        const z: Record<string, unknown> = {};
        z.setInteractive = () => z;
        return z;
      },
    },
  };
  return { scene, tweens, textures };
}

describe("UIHelpers.createButton", () => {
  it("exposes background/label/setDisabled and toggles the disabled look", () => {
    const { scene } = makeScene();
    const button = UIHelpers.createButton(scene as never, 0, 0, "Play");

    expect(button.background).toBeDefined();
    expect(button.label).toBeDefined();
    expect(typeof button.setDisabled).toBe("function");
    // No gradient ring was requested, so that method is absent.
    expect(button.setBorderGradient).toBeUndefined();

    const container = button as unknown as {
      disabled: boolean;
      interactiveCalls: unknown[];
    };
    const label = button.label as unknown as { color?: string };

    button.setDisabled(true);
    expect(container.disabled).toBe(true);
    expect(label.color).toBe("#8a8f98"); // DISABLED.text

    button.setDisabled(false);
    expect(container.disabled).toBe(false);
    expect(container.interactiveCalls.length).toBeGreaterThan(0);
    expect(label.color).toBe("#ffffff");
  });

  it("redraws the background on hover for solid buttons", () => {
    const { scene, tweens } = makeScene();
    const button = UIHelpers.createButton(scene as never, 0, 0, "Play");
    const handlers = (
      button as unknown as { handlers: Record<string, () => void> }
    ).handlers;
    const background = button.background as unknown as {
      calls: Array<[string, ...unknown[]]>;
    };
    const before = background.calls.length;

    handlers.pointerover();
    handlers.pointerout();

    // Both the hover tint and the reset route through the same redraw closure.
    expect(background.calls.length).toBeGreaterThan(before);
    expect(tweens.add).toHaveBeenCalled();
  });

  it("attaches setBorderGradient only for gradient-ring buttons", () => {
    const { scene, textures } = makeScene();
    const button = UIHelpers.createButton(
      scene as never,
      0,
      0,
      "Theme",
      0xffffff,
      200,
      50,
      {
        borderGradient: [0x000000, 0xffffff],
      },
    );

    expect(typeof button.setBorderGradient).toBe("function");
    expect(textures.size).toBeGreaterThan(0);

    const ring = (button as unknown as { children: unknown[] }).children.find(
      (c) => typeof (c as { setTexture?: unknown }).setTexture === "function",
    ) as { applied: string[] } | undefined;
    expect(ring).toBeDefined();
    const before = ring!.applied.length;

    button.setBorderGradient!([0xff0000, 0x00ff00]);
    expect(ring!.applied.length).toBeGreaterThan(before);
  });
});

describe("UIHelpers.createModal", () => {
  it("destroys the dialog before running its action", () => {
    const { scene } = makeScene();
    let modal: ReturnType<typeof UIHelpers.createModal> | null = null;
    let destroyedWhenActionRan: boolean | undefined;

    modal = UIHelpers.createModal(scene as never, "Kraj", "Rezultat", [
      {
        text: "Izadji",
        callback: () => {
          destroyedWhenActionRan = Boolean(
            (modal as unknown as { destroyed?: boolean })?.destroyed,
          );
        },
      },
    ]);

    const button = (
      modal as unknown as {
        children: Array<{ handlers?: Record<string, () => void> }>;
      }
    ).children.find((child) => child.handlers?.pointerup);
    expect(button?.handlers?.pointerup).toBeDefined();

    button?.handlers?.pointerup?.();

    expect(destroyedWhenActionRan).toBe(true);
  });

  it("logs a throwing action instead of letting it escape the input handler", () => {
    const { scene } = makeScene();
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    const modal = UIHelpers.createModal(scene as never, "Kraj", "Rezultat", [
      {
        text: "Izadji",
        callback: () => {
          throw new Error("teardown failed");
        },
      },
    ]);

    const button = (
      modal as unknown as {
        children: Array<{ handlers?: Record<string, () => void> }>;
      }
    ).children.find((child) => child.handlers?.pointerup);

    expect(() => button?.handlers?.pointerup?.()).not.toThrow();
    expect(errorSpy).toHaveBeenCalledWith(
      "Modal action failed",
      expect.any(Error),
    );
    errorSpy.mockRestore();
  });
});

describe("UIHelpers.createPlayerCard", () => {
  it("exposes updateInfo, which repaints the card's text", () => {
    const { scene } = makeScene();
    const card = UIHelpers.createPlayerCard(scene as never, 0, 0, "Bob");
    expect(typeof card.updateInfo).toBe("function");

    const texts = (card as unknown as { children: unknown[] }).children.filter(
      (c) => typeof (c as { setText?: unknown }).setText === "function",
    ) as Array<{ text: string; color?: string }>;
    const [name, count, score] = texts;

    card.updateInfo("Alice", true, 5, 42);
    expect(name.text).toBe("Alice");
    expect(count.text).toContain("5");
    expect(score.text).toBe("Score: 42");
  });
});
