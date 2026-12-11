// client/__tests__/wake-lock.test.ts
import { describe, expect, it, jest } from "@jest/globals";
import {
  createWakeLockController,
  type WakeLockDocumentLike,
  type WakeLockNavigatorLike,
  type WakeLockSentinelLike,
} from "../lib/wake-lock";

function makeHarness() {
  const sentinels: Array<{
    sentinel: WakeLockSentinelLike;
    release: jest.Mock<() => Promise<void>>;
  }> = [];
  const docHandlers = new Map<string, Set<() => void>>();

  const nav: WakeLockNavigatorLike = {
    wakeLock: {
      request: jest.fn(async () => {
        const release = jest.fn(async () => {
          sentinel.released = true;
        });
        const sentinel: WakeLockSentinelLike = {
          released: false,
          release,
          addEventListener: () => {},
          removeEventListener: () => {},
        };
        sentinels.push({ sentinel, release });
        return sentinel;
      }),
    },
  };

  const doc: WakeLockDocumentLike = {
    hidden: false,
    addEventListener(type, listener) {
      let set = docHandlers.get(type);
      if (!set) {
        set = new Set();
        docHandlers.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type, listener) {
      docHandlers.get(type)?.delete(listener);
    },
  };

  const emitVisibility = (hidden: boolean) => {
    doc.hidden = hidden;
    for (const cb of docHandlers.get("visibilitychange") ?? []) cb();
  };

  return { nav, doc, sentinels, emitVisibility };
}

describe("createWakeLockController", () => {
  it("acquires a screen wake lock when active and releases on deactivate", async () => {
    const { nav, doc, sentinels } = makeHarness();
    const ctrl = createWakeLockController({ nav, doc });

    ctrl.setActive(true);
    await Promise.resolve();
    expect(nav.wakeLock?.request).toHaveBeenCalledWith("screen");
    expect(sentinels).toHaveLength(1);

    ctrl.setActive(false);
    expect(sentinels[0].release).toHaveBeenCalledTimes(1);
    ctrl.destroy();
  });

  it("re-acquires the wake lock when returning to a visible tab", async () => {
    const { nav, doc, sentinels, emitVisibility } = makeHarness();
    const ctrl = createWakeLockController({ nav, doc });

    ctrl.setActive(true);
    await Promise.resolve();
    sentinels[0].sentinel.released = true;

    emitVisibility(true);
    expect(nav.wakeLock?.request).toHaveBeenCalledTimes(1);

    emitVisibility(false);
    await Promise.resolve();
    expect(nav.wakeLock?.request).toHaveBeenCalledTimes(2);

    ctrl.destroy();
  });

  it("swallows unsupported browsers and rejected wake lock requests", async () => {
    const ctrlNoApi = createWakeLockController({
      nav: {},
      doc: {
        hidden: false,
        addEventListener: () => {},
        removeEventListener: () => {},
      },
    });
    expect(() => ctrlNoApi.setActive(true)).not.toThrow();
    ctrlNoApi.destroy();

    const ctrlReject = createWakeLockController({
      nav: {
        wakeLock: {
          request: jest.fn(async () => {
            throw new Error("battery saver");
          }),
        },
      },
      doc: {
        hidden: false,
        addEventListener: () => {},
        removeEventListener: () => {},
      },
    });
    ctrlReject.setActive(true);
    await Promise.resolve();
    ctrlReject.destroy();
  });
});
