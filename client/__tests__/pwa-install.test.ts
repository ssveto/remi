// client/__tests__/pwa-install.test.ts
import { describe, expect, it, jest } from "@jest/globals";
import {
  createPwaInstallController,
  resolveInstallAction,
} from "../lib/pwa-install";

describe("resolveInstallAction", () => {
  it("hides when already installed as standalone", () => {
    expect(
      resolveInstallAction({
        hasDeferredPrompt: true,
        isIOS: true,
        isStandalone: true,
      }),
    ).toBe("hidden");
  });

  it("prefers native prompt when available", () => {
    expect(
      resolveInstallAction({
        hasDeferredPrompt: true,
        isIOS: false,
        isStandalone: false,
      }),
    ).toBe("native");
  });

  it("falls back to ios-guide on iOS Safari", () => {
    expect(
      resolveInstallAction({
        hasDeferredPrompt: false,
        isIOS: true,
        isStandalone: false,
      }),
    ).toBe("ios-guide");
  });

  it("hides when unsupported and no prompt is deferred", () => {
    expect(
      resolveInstallAction({
        hasDeferredPrompt: false,
        isIOS: false,
        isStandalone: false,
      }),
    ).toBe("hidden");
  });
});

describe("createPwaInstallController", () => {
  it("captures beforeinstallprompt, prompts on trigger, and clears on install", async () => {
    const handlers = new Map<string, Set<(e: Event) => void>>();
    const win = {
      addEventListener(type: string, cb: EventListenerOrEventListenerObject) {
        let set = handlers.get(type);
        if (!set) {
          set = new Set();
          handlers.set(type, set);
        }
        set.add(cb as (e: Event) => void);
      },
      removeEventListener(
        type: string,
        cb: EventListenerOrEventListenerObject,
      ) {
        handlers.get(type)?.delete(cb as (e: Event) => void);
      },
    };

    const ctrl = createPwaInstallController({
      win,
      readEnv: () => ({ isIOS: false, isStandalone: false }),
    });
    const changes: string[] = [];
    ctrl.onChange((action) => changes.push(action));

    expect(ctrl.getAction()).toBe("hidden");
    expect(await ctrl.triggerInstall()).toBe("unavailable");

    const prompt = jest.fn(async () => {});
    const preventDefault = jest.fn();
    const promptEvent = {
      preventDefault,
      prompt,
      userChoice: Promise.resolve({ outcome: "accepted" as const }),
    } as unknown as Event;

    for (const cb of handlers.get("beforeinstallprompt") ?? []) cb(promptEvent);

    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(ctrl.getAction()).toBe("native");
    expect(await ctrl.triggerInstall()).toBe("accepted");
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(ctrl.getAction()).toBe("hidden");
    expect(changes).toEqual(["native", "hidden"]);

    ctrl.destroy();
  });
});
