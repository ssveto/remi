// client/__tests__/display-mode.test.ts
//
// The fullscreen/orientation logic that replaced UIScene. It is Phaser-free
// precisely so it can be tested here: the DOM reads are stubbed, and the
// decisions (mobile-only, iOS standalone, portrait) are pure.
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import {
  detectDisplayEnv,
  enterImmersive,
  hasPhantomTopBar,
  installPhantomBarRecovery,
  installViewportSettle,
  isEffectivelyFullscreen,
  isFullscreen,
  isFullscreenDisplay,
  isInstalledDisplay,
  isPortrait,
  lockLandscape,
  onDisplayChange,
  readDisplayEnvironment,
  toggleFullscreen,
  unlockOrientation,
} from "../lib/display-mode";
import {
  detectInstallEnvironment,
  type DetectionInput,
} from "../lib/install-guide";

const g = globalThis as unknown as {
  window?: unknown;
  navigator?: unknown;
  document?: unknown;
  screen?: unknown;
};

const original = {
  window: g.window,
  navigator: g.navigator,
  document: g.document,
  screen: g.screen,
};

const ANDROID_UA =
  "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";
const IPHONE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const DESKTOP_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

function env(userAgent: string, extra: Partial<DetectionInput> = {}) {
  return detectInstallEnvironment({
    userAgent,
    maxTouchPoints: 5,
    ...extra,
  });
}

beforeEach(() => {
  g.window = {
    innerWidth: 844,
    innerHeight: 390,
    matchMedia: () => ({ matches: false }),
  };
  g.navigator = { userAgent: ANDROID_UA, maxTouchPoints: 5 };
  g.document = { documentElement: { requestFullscreen: () => {} } };
  g.screen = { orientation: { lock: async () => {} } };
});

afterEach(() => {
  g.window = original.window;
  g.navigator = original.navigator;
  g.document = original.document;
  g.screen = original.screen;
});

describe("detectDisplayEnv", () => {
  it("shows the chrome on phones and hides it on desktop", () => {
    expect(detectDisplayEnv(env(ANDROID_UA)).isMobile).toBe(true);
    expect(detectDisplayEnv(env(IPHONE_UA)).isMobile).toBe(true);
    expect(detectDisplayEnv(env(DESKTOP_UA)).isMobile).toBe(false);
  });

  it("flags iOS, which has no Fullscreen API on iPhone", () => {
    const ios = detectDisplayEnv(env(IPHONE_UA), { hasFullscreenApi: false });
    expect(ios.isIOS).toBe(true);
    expect(ios.canFullscreen).toBe(false);

    const android = detectDisplayEnv(env(ANDROID_UA));
    expect(android.isIOS).toBe(false);
    expect(android.canFullscreen).toBe(true);
  });

  it("treats an installed web app as already fullscreen", () => {
    // The old scene skipped the button entirely in standalone mode, because
    // the app is fullscreen by design there.
    const standalone = detectDisplayEnv(env(ANDROID_UA, { standalone: true }));
    expect(standalone.isStandalone).toBe(true);

    // iOS reports it through matchMedia; the detection already handles both.
    const iosStandalone = detectDisplayEnv(
      env(IPHONE_UA, { displayModeStandalone: true }),
    );
    expect(iosStandalone.isStandalone).toBe(true);
    expect(iosStandalone.isIOS).toBe(true);
  });

  it("reports no Fullscreen API when the document lacks it or disables it", () => {
    g.document = { documentElement: {} };
    expect(readDisplayEnvironment({ userAgent: IPHONE_UA }).canFullscreen).toBe(
      false,
    );

    g.document = {
      fullscreenEnabled: false,
      documentElement: { requestFullscreen: () => {} },
    };
    expect(
      readDisplayEnvironment({ userAgent: ANDROID_UA }).canFullscreen,
    ).toBe(false);

    g.document = {
      webkitFullscreenEnabled: true,
      documentElement: { webkitRequestFullscreen: () => {} },
    };
    expect(
      readDisplayEnvironment({ userAgent: ANDROID_UA }).canFullscreen,
    ).toBe(true);
  });
});

describe("installed display modes", () => {
  /** A window whose matchMedia reports exactly these display modes. */
  function windowWithModes(modes: string[]) {
    return {
      innerWidth: 844,
      innerHeight: 390,
      matchMedia: (query: string) => ({
        matches: modes.some((mode) => query === `(display-mode: ${mode})`),
      }),
    };
  }

  it("counts every installed display mode, not just standalone", () => {
    // The manifest asks for `display_override: ["fullscreen"]`, so an installed
    // Android app reports `fullscreen` and not `standalone`. Matching only
    // `standalone` made the app think it was a browser tab.
    for (const mode of ["standalone", "fullscreen", "minimal-ui"]) {
      g.window = windowWithModes([mode]);
      expect(isInstalledDisplay()).toBe(true);
    }

    g.window = windowWithModes([]);
    expect(isInstalledDisplay()).toBe(false);
  });

  it("treats only fullscreen display mode as occupying the whole screen", () => {
    // The reported bug: an installed app in `standalone` still keeps the
    // status and navigation bars, so it has to keep asking for fullscreen.
    g.window = windowWithModes(["standalone"]);
    expect(isFullscreenDisplay()).toBe(false);

    g.window = windowWithModes(["fullscreen"]);
    expect(isFullscreenDisplay()).toBe(true);
  });

  it("readDisplayEnvironment flags a fullscreen-launched app as installed", () => {
    g.window = windowWithModes(["fullscreen"]);
    g.navigator = { userAgent: ANDROID_UA, maxTouchPoints: 5 };

    expect(readDisplayEnvironment().isStandalone).toBe(true);
  });
});

describe("isPortrait", () => {
  it("compares height against width", () => {
    g.window = { innerWidth: 390, innerHeight: 844 };
    expect(isPortrait()).toBe(true);

    g.window = { innerWidth: 844, innerHeight: 390 };
    expect(isPortrait()).toBe(false);

    // Square is landscape: the rotate prompt should not trap the player.
    g.window = { innerWidth: 500, innerHeight: 500 };
    expect(isPortrait()).toBe(false);
  });
});

describe("isFullscreen", () => {
  it("reads both the standard and webkit properties", () => {
    g.document = { fullscreenElement: null };
    expect(isFullscreen()).toBe(false);

    g.document = { fullscreenElement: {} };
    expect(isFullscreen()).toBe(true);

    // Safari exposes the prefixed one.
    g.document = { fullscreenElement: null, webkitFullscreenElement: {} };
    expect(isFullscreen()).toBe(true);
  });
});

describe("enterImmersive", () => {
  it("never requests fullscreen on desktop", () => {
    // The regression: the setup screen and the lobby call this from their
    // click handlers with no platform check of their own, so pressing "Start
    // Game" on a PC threw the browser into fullscreen.
    const request = jest.fn();
    g.navigator = { userAgent: DESKTOP_UA, maxTouchPoints: 0 };
    g.document = {
      documentElement: { requestFullscreen: request },
      fullscreenElement: null,
    };

    expect(enterImmersive()).toBe(false);
    expect(request).not.toHaveBeenCalled();
  });

  it("requests fullscreen on a phone", () => {
    const request = jest.fn(() => Promise.resolve());
    g.navigator = { userAgent: ANDROID_UA, maxTouchPoints: 5 };
    g.document = {
      documentElement: { requestFullscreen: request },
      fullscreenElement: null,
    };

    expect(enterImmersive()).toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("does not request it again when launched in fullscreen display mode", () => {
    // `fullscreen` display mode sets no document.fullscreenElement, so the
    // plain isFullscreen() check would ask again and flicker on every start.
    const request = jest.fn();
    g.window = {
      innerWidth: 844,
      innerHeight: 390,
      matchMedia: (query: string) => ({
        matches: query === "(display-mode: fullscreen)",
      }),
    };
    g.navigator = { userAgent: ANDROID_UA, maxTouchPoints: 5 };
    g.document = {
      documentElement: { requestFullscreen: request },
      fullscreenElement: null,
    };

    expect(enterImmersive()).toBe(true);
    expect(request).not.toHaveBeenCalled();
  });

  it("does not request it again when already fullscreen", () => {
    const request = jest.fn();
    g.navigator = { userAgent: ANDROID_UA, maxTouchPoints: 5 };
    g.document = {
      documentElement: { requestFullscreen: request },
      fullscreenElement: {},
    };

    expect(enterImmersive()).toBe(true);
    expect(request).not.toHaveBeenCalled();
  });

  it("reports false where the platform has no Fullscreen API", () => {
    // iPhone Safari: mobile, but nothing to call.
    g.navigator = { userAgent: IPHONE_UA, maxTouchPoints: 5 };
    g.document = { documentElement: {}, fullscreenElement: null };

    expect(enterImmersive()).toBe(false);
  });
});

describe("toggleFullscreen", () => {
  it("enters and exits fullscreen on desktop as well as mobile", () => {
    const request = jest.fn((_opts?: FullscreenOptions) => Promise.resolve());
    const exit = jest.fn();
    g.navigator = { userAgent: DESKTOP_UA, maxTouchPoints: 0 };
    g.document = {
      documentElement: { requestFullscreen: request },
      fullscreenElement: null,
      exitFullscreen: exit,
    };

    expect(toggleFullscreen()).toBe(true);
    expect(request).toHaveBeenCalledWith({ navigationUI: "hide" });

    (g.document as { fullscreenElement: unknown }).fullscreenElement = {};
    expect(toggleFullscreen()).toBe(true);
    expect(exit).toHaveBeenCalledTimes(1);
  });
});

describe("onDisplayChange", () => {
  it("subscribes to visualViewport and fullscreen display-mode queries", () => {
    const winHandlers: Record<string, () => void> = {};
    const docHandlers: Record<string, () => void> = {};
    const vvHandlers: Record<string, () => void> = {};
    const mediaQueries: string[] = [];

    g.window = {
      innerWidth: 844,
      innerHeight: 390,
      addEventListener: (t: string, h: () => void) => {
        winHandlers[t] = h;
      },
      removeEventListener: (t: string) => {
        delete winHandlers[t];
      },
      visualViewport: {
        addEventListener: (t: string, h: () => void) => {
          vvHandlers[t] = h;
        },
        removeEventListener: (t: string) => {
          delete vvHandlers[t];
        },
      },
      matchMedia: (q: string) => {
        mediaQueries.push(q);
        return {
          matches: false,
          addEventListener: () => {},
          removeEventListener: () => {},
        };
      },
    };
    g.document = {
      addEventListener: (t: string, h: () => void) => {
        docHandlers[t] = h;
      },
      removeEventListener: (t: string) => {
        delete docHandlers[t];
      },
    };

    const handler = jest.fn();
    const unsub = onDisplayChange(handler);

    expect(mediaQueries).toContain("(display-mode: standalone)");
    expect(mediaQueries).toContain("(display-mode: fullscreen)");
    vvHandlers.resize?.();
    docHandlers.fullscreenchange?.();
    expect(handler).toHaveBeenCalledTimes(2);

    unsub();
    expect(vvHandlers.resize).toBeUndefined();
    expect(docHandlers.fullscreenchange).toBeUndefined();
  });
});

describe("hasPhantomTopBar & recovery", () => {
  it("detects an Android fullscreen phantom top bar in landscape", () => {
    expect(
      hasPhantomTopBar({
        innerWidth: 844,
        innerHeight: 356,
        screenWidth: 844,
        screenHeight: 390,
        isAndroid: true,
        isFullscreenDisplay: true,
        isApiFullscreen: false,
      }),
    ).toBe(true);

    // Also works when Android still reports portrait-ordered screen dims.
    expect(
      hasPhantomTopBar({
        innerWidth: 844,
        innerHeight: 356,
        screenWidth: 390,
        screenHeight: 844,
        isAndroid: true,
        isFullscreenDisplay: true,
        isApiFullscreen: false,
      }),
    ).toBe(true);
  });

  it("ignores healthy fullscreen, API fullscreen, portrait, iOS/desktop, and split-screen", () => {
    const base = {
      innerWidth: 844,
      innerHeight: 356,
      screenWidth: 844,
      screenHeight: 390,
      isAndroid: true,
      isFullscreenDisplay: true,
      isApiFullscreen: false,
    };

    expect(hasPhantomTopBar({ ...base, innerHeight: 390 })).toBe(false);
    expect(hasPhantomTopBar({ ...base, isApiFullscreen: true })).toBe(false);
    expect(hasPhantomTopBar({ ...base, isAndroid: false })).toBe(false);
    expect(hasPhantomTopBar({ ...base, isFullscreenDisplay: false })).toBe(
      false,
    );
    expect(
      hasPhantomTopBar({ ...base, innerWidth: 390, innerHeight: 800 }),
    ).toBe(false);
    // Split-screen (>25% smaller than physical height) is not a status-bar gap.
    expect(hasPhantomTopBar({ ...base, innerHeight: 200 })).toBe(false);
  });

  it("enterImmersive and installPhantomBarRecovery force requestFullscreen when phantom bar exists", () => {
    const request = jest.fn((_opts?: FullscreenOptions) => Promise.resolve());
    const docHandlers: Record<string, () => void> = {};
    g.window = {
      innerWidth: 844,
      innerHeight: 356,
      screen: { width: 844, height: 390 },
      matchMedia: (query: string) => ({
        matches: query === "(display-mode: fullscreen)",
      }),
    };
    g.navigator = { userAgent: ANDROID_UA, maxTouchPoints: 5 };
    g.document = {
      documentElement: { requestFullscreen: request },
      fullscreenElement: null,
      addEventListener: (t: string, h: () => void) => {
        docHandlers[t] = h;
      },
      removeEventListener: (t: string) => {
        delete docHandlers[t];
      },
    };

    expect(isEffectivelyFullscreen()).toBe(false);
    expect(enterImmersive()).toBe(true);
    expect(request).toHaveBeenCalledTimes(1);

    const stop = installPhantomBarRecovery();
    docHandlers.pointerup?.();
    expect(request).toHaveBeenCalledTimes(2);

    // Once healthy (390px height), the recovery handler is a no-op.
    (g.window as { innerHeight: number }).innerHeight = 390;
    expect(isEffectivelyFullscreen()).toBe(true);
    docHandlers.pointerup?.();
    expect(request).toHaveBeenCalledTimes(2);

    stop();
    expect(docHandlers.pointerup).toBeUndefined();
    expect(docHandlers.click).toBeUndefined();
  });
});

describe("installViewportSettle", () => {
  it("runs onSettle when container dimensions change or settle timers fire", () => {
    jest.useFakeTimers();
    const gWithRo = globalThis as unknown as { ResizeObserver?: unknown };
    const origRo = gWithRo.ResizeObserver;
    const roCallbacks: Array<() => void> = [];
    const disconnect = jest.fn();

    gWithRo.ResizeObserver = class {
      constructor(cb: () => void) {
        roCallbacks.push(cb);
      }
      observe() {}
      disconnect = disconnect;
    };

    let rect = { width: 844, height: 356 };
    const target = { getBoundingClientRect: () => rect } as unknown as Element;
    const winHandlers: Record<string, () => void> = {};
    const docHandlers: Record<string, () => void> = {};

    g.window = {
      innerWidth: 844,
      innerHeight: 356,
      scrollX: 0,
      scrollY: 0,
      scrollTo: jest.fn(),
      setTimeout: globalThis.setTimeout.bind(globalThis),
      addEventListener: (t: string, h: () => void) => {
        winHandlers[t] = h;
      },
      removeEventListener: (t: string) => {
        delete winHandlers[t];
      },
    };
    g.document = {
      hidden: false,
      activeElement: null,
      documentElement: { clientWidth: 844, clientHeight: 356 },
      addEventListener: (t: string, h: () => void) => {
        docHandlers[t] = h;
      },
      removeEventListener: (t: string) => {
        delete docHandlers[t];
      },
    };

    try {
      const onSettle = jest.fn();
      const unsub = installViewportSettle(onSettle, { target });

      // Initial 120ms pass measures 844x356 -> settles once.
      jest.advanceTimersByTime(150);
      expect(onSettle).toHaveBeenCalledTimes(1);

      // Android finishes hiding the status bar without firing window.resize.
      rect = { width: 844, height: 390 };
      roCallbacks[0]?.();
      expect(onSettle).toHaveBeenCalledTimes(2);

      // Transition forces a settle pass even if height stayed the same.
      winHandlers.orientationchange?.();
      jest.advanceTimersByTime(150);
      expect(onSettle).toHaveBeenCalledTimes(3);

      unsub();
      expect(disconnect).toHaveBeenCalledTimes(1);
    } finally {
      gWithRo.ResizeObserver = origRo;
      jest.useRealTimers();
    }
  });
});

describe("lockLandscape & unlockOrientation", () => {
  it("locks landscape and unlocks orientation safely", () => {
    const lock = jest.fn(async (_o?: string) => {});
    const unlock = jest.fn();
    g.screen = { orientation: { lock, unlock } };

    lockLandscape();
    expect(lock).toHaveBeenCalledWith("landscape");

    unlockOrientation();
    expect(unlock).toHaveBeenCalledTimes(1);
  });

  it("handles missing or throwing screen.orientation gracefully", () => {
    g.screen = undefined;
    expect(() => lockLandscape()).not.toThrow();
    expect(() => unlockOrientation()).not.toThrow();

    g.screen = {
      orientation: {
        lock: () => {
          throw new Error("unsupported");
        },
        unlock: () => {
          throw new Error("unsupported");
        },
      },
    };
    expect(() => lockLandscape()).not.toThrow();
    expect(() => unlockOrientation()).not.toThrow();
  });
});
