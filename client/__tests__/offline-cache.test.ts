// client/__tests__/offline-cache.test.ts
//
// After the first solo game, the engine and card art should be handed to the
// service worker so offline solo play works from then on. Two rules matter:
// only our own build assets may be cached, and a missing worker must never
// affect the game.
import { describe, expect, it, jest } from "@jest/globals";
import {
  CACHE_ENGINE_MESSAGE,
  cacheEngineForOffline,
  cacheShellForOffline,
  selectEngineAssets,
  selectShellAssets,
  type ServiceWorkerLike,
} from "../lib/offline-cache";

const ORIGIN = "https://remi.ba";
const entry = (path: string) => ({ name: `${ORIGIN}${path}` });

describe("selectEngineAssets", () => {
  it("picks the engine chunk and the match scenes", () => {
    const picked = selectEngineAssets(
      [
        entry("/build/phaser-DFK5Ua9d.js"),
        entry("/build/game-scene-BRrqmaNS.js"),
        entry("/build/card-preload-scene-tCoijCX3.js"),
        entry("/build/preload-scene-Dtgh4xdX.js"),
      ],
      ORIGIN,
    );

    expect(picked).toEqual([
      "/build/card-preload-scene-tCoijCX3.js",
      "/build/game-scene-BRrqmaNS.js",
      "/build/phaser-DFK5Ua9d.js",
      "/build/preload-scene-Dtgh4xdX.js",
    ]);
  });

  it("picks card art, which solo cannot draw without", () => {
    const picked = selectEngineAssets(
      [
        entry("/assets/images/spritesheet@1x.png"),
        entry("/assets/images/cooked-pixel@1x.png"),
        entry("/assets/images/back-classic-red@1x.png"),
      ],
      ORIGIN,
    );
    expect(picked).toEqual([
      "/assets/images/back-classic-red@1x.png",
      "/assets/images/cooked-pixel@1x.png",
      "/assets/images/spritesheet@1x.png",
    ]);
  });

  it("ignores the lobby and settings chunks, which need a server anyway", () => {
    const picked = selectEngineAssets(
      [
        entry("/build/lobby-screen-BL1pmRL3.js"),
        entry("/build/settings-screen-CgFjCjX6.js"),
        entry("/build/voice-manager-Dx5Zrdxp.js"),
      ],
      ORIGIN,
    );
    expect(picked).toEqual([]);
  });

  it("ignores fonts, icons and the shell", () => {
    const picked = selectEngineAssets(
      [
        entry("/assets/fonts/Outfit-400.woff2"),
        entry("/assets/icons/icon-192.png"),
        entry("/"),
        entry("/manifest.json"),
      ],
      ORIGIN,
    );
    expect(picked).toEqual([]);
  });

  it("ignores third-party URLs", () => {
    // A CDN or analytics host must never be pushed into our cache.
    const picked = selectEngineAssets(
      [{ name: "https://cdn.example.com/build/phaser-abc.js" }],
      ORIGIN,
    );
    expect(picked).toEqual([]);
  });

  it("de-duplicates and sorts", () => {
    const picked = selectEngineAssets(
      [
        entry("/build/phaser-a.js"),
        entry("/build/phaser-a.js"),
        entry("/build/game-scene-b.js"),
      ],
      ORIGIN,
    );
    expect(picked).toEqual(["/build/game-scene-b.js", "/build/phaser-a.js"]);
  });

  it("survives an unparseable entry", () => {
    expect(selectEngineAssets([{ name: "::not a url::" }], ORIGIN)).toEqual([]);
  });
});

describe("selectShellAssets and cacheShellForOffline", () => {
  it("selects entry index JS and CSS chunks and ignores others", () => {
    const picked = selectShellAssets(
      [
        entry("/build/index-BE9cXBSg.js"),
        entry("/build/index-Bs4D91yM.css"),
        entry("/build/phaser-DFK5Ua9d.js"),
        entry("/assets/fonts/Outfit-400.woff2"),
      ],
      ORIGIN,
    );
    expect(picked).toEqual([
      "/build/index-BE9cXBSg.js",
      "/build/index-Bs4D91yM.css",
    ]);
  });

  it("posts shell assets to the service worker", async () => {
    const postMessage = jest.fn();
    const container: ServiceWorkerLike = { controller: { postMessage } };
    const count = await cacheShellForOffline(
      container,
      [entry("/build/index-abc.js"), entry("/build/index-def.css")],
      ORIGIN,
    );
    expect(count).toBe(2);
    expect(postMessage).toHaveBeenCalledWith({
      type: CACHE_ENGINE_MESSAGE,
      urls: ["/build/index-abc.js", "/build/index-def.css"],
    });
  });
});

describe("cacheEngineForOffline", () => {
  const entries = [
    entry("/build/phaser-abc.js"),
    entry("/assets/images/spritesheet@1x.png"),
  ];

  it("posts the selected URLs to the active worker", async () => {
    const postMessage = jest.fn();
    const container: ServiceWorkerLike = { controller: { postMessage } };

    const count = await cacheEngineForOffline(container, entries, ORIGIN);

    expect(count).toBe(2);
    expect(postMessage).toHaveBeenCalledWith({
      type: CACHE_ENGINE_MESSAGE,
      urls: ["/assets/images/spritesheet@1x.png", "/build/phaser-abc.js"],
    });
  });

  it("waits for the registration on the first load after install", async () => {
    // `navigator.serviceWorker.controller` is null until the worker takes over,
    // so the very first page would otherwise never cache anything.
    const postMessage = jest.fn();
    const container: ServiceWorkerLike = {
      controller: null,
      ready: Promise.resolve({ active: { postMessage } }),
    };

    await cacheEngineForOffline(container, entries, ORIGIN);
    expect(postMessage).toHaveBeenCalledTimes(1);
  });

  it("does nothing without a worker", async () => {
    // Development, unsupported browser, or plain HTTP.
    await expect(
      cacheEngineForOffline(undefined, entries, ORIGIN),
    ).resolves.toBe(0);
  });

  it("does nothing when no engine asset was loaded", async () => {
    const postMessage = jest.fn();
    const container: ServiceWorkerLike = { controller: { postMessage } };

    const count = await cacheEngineForOffline(container, [], ORIGIN);

    expect(count).toBe(0);
    expect(postMessage).not.toHaveBeenCalled();
  });

  it("swallows a failed postMessage", async () => {
    const container: ServiceWorkerLike = {
      controller: {
        postMessage: () => {
          throw new Error("worker is gone");
        },
      },
    };

    await expect(
      cacheEngineForOffline(container, entries, ORIGIN),
    ).resolves.toBe(0);
  });

  it("swallows a rejected ready promise", async () => {
    const container: ServiceWorkerLike = {
      controller: null,
      ready: Promise.reject(new Error("no registration")),
    };

    await expect(
      cacheEngineForOffline(container, entries, ORIGIN),
    ).resolves.toBe(0);
  });
});
