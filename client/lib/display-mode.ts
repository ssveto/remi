// client/lib/display-mode.ts
//
// Fullscreen + orientation plumbing, with no Phaser in the import graph.
//
// This replaces what `UIScene` used to do through `scale.startFullscreen()`
// (which is only `document.documentElement.requestFullscreen()`) and
// `screen.orientation.lock()`. Keeping it engine-free means the same control
// works on the menu, the setup screen, the lobby and during a match — not just
// while a Phaser scene happens to be running.
//
// Two platform facts shape the API:
//
//   - A fullscreen request must happen inside a user gesture. Callers invoke
//     `enterImmersive()` synchronously from the click handler, before any
//     `await`, or the browser rejects it.
//   - iPhones have no Fullscreen API at all, and no orientation lock on any iOS
//     browser. `canFullscreen` is false there and the UI falls back to the
//     "add to home screen" guidance, exactly as it did before.
import {
  detectInstallEnvironment,
  type DetectionInput,
  type InstallEnvironment,
} from "./install-guide";

export interface DisplayEnv {
  /** Phones and tablets only — the display chrome is hidden on desktop. */
  isMobile: boolean;
  isIOS: boolean;
  /**
   * Running as an installed web app, in any display mode.
   *
   * This does *not* imply the whole screen is ours: Android's `standalone` (the
   * manifest fallback) keeps the status and navigation bars. See
   * {@link isFullscreenDisplay}.
   */
  isStandalone: boolean;
  /** Whether this browser exposes the Fullscreen API on an element. */
  canFullscreen: boolean;
  /** The raw install environment, reused for the iOS guidance copy. */
  install: InstallEnvironment;
}

/**
 * Derive the display environment from an already-detected install environment.
 * Split out from the DOM reads so it can be unit-tested directly.
 */
export function detectDisplayEnv(
  install: InstallEnvironment,
  options: { hasFullscreenApi?: boolean } = {},
): DisplayEnv {
  return {
    isMobile: install.platform !== "desktop",
    isIOS: install.platform === "ios",
    isStandalone: install.isStandalone,
    canFullscreen: options.hasFullscreenApi !== false,
    install,
  };
}

type FullscreenDocument = Document & {
  fullscreenEnabled?: boolean;
  webkitFullscreenEnabled?: boolean;
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
};

type FullscreenElement = HTMLElement & {
  requestFullscreen?: (options?: FullscreenOptions) => Promise<void> | void;
  webkitRequestFullscreen?: () => Promise<void> | void;
};

type OrientationLock = {
  lock?: (orientation: string) => Promise<void>;
};

function fullscreenElement(): Element | null {
  const doc = document as FullscreenDocument;
  return doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
}

/** Is the page currently fullscreen? */
export function isFullscreen(): boolean {
  if (typeof document === "undefined") return false;
  return fullscreenElement() !== null;
}

/** Portrait if the viewport is taller than it is wide. */
export function isPortrait(): boolean {
  if (typeof window === "undefined") return false;
  return window.innerHeight > window.innerWidth;
}

function matchesDisplayMode(mode: string): boolean {
  if (typeof window === "undefined") return false;
  if (typeof window.matchMedia !== "function") return false;
  try {
    return window.matchMedia(`(display-mode: ${mode})`).matches;
  } catch {
    return false;
  }
}

/**
 * Display modes that mean "the OS launched us as an installed app".
 *
 * `standalone` was the only one checked for a long time, which broke as soon as
 * the manifest gained `display_override: ["fullscreen"]`: Android then launches
 * in `fullscreen` mode, the check said "browser tab", and the app offered its
 * own fullscreen button and install guide to someone already installed.
 */
const INSTALLED_DISPLAY_MODES = [
  "standalone",
  "fullscreen",
  "minimal-ui",
  "window-controls-overlay",
] as const;

/** True when the page runs as an installed app, whatever display mode it got. */
export function isInstalledDisplay(): boolean {
  return INSTALLED_DISPLAY_MODES.some(matchesDisplayMode);
}

/**
 * True when the installed app already owns the whole screen.
 *
 * Only Android's `fullscreen` display mode reports this. iOS always opens an
 * installed web app in `standalone` and always keeps its status bar — there is
 * no Fullscreen API on iPhone Safari, so nothing can hide it.
 */
export function isFullscreenDisplay(): boolean {
  return matchesDisplayMode("fullscreen");
}

function hasFullscreenApiSupport(): boolean {
  if (typeof document === "undefined") return false;
  const doc = document as FullscreenDocument;
  const el = doc.documentElement as FullscreenElement | undefined;
  const hasRequest =
    typeof el?.requestFullscreen === "function" ||
    typeof el?.webkitRequestFullscreen === "function";
  if (!hasRequest) return false;
  if (
    doc.fullscreenEnabled === false ||
    doc.webkitFullscreenEnabled === false
  ) {
    return false;
  }
  return true;
}

/** Detect the runtime environment, including iOS-standalone and the API check. */
export function readDisplayEnvironment(input?: DetectionInput): DisplayEnv {
  const hasWindow = typeof window !== "undefined";
  const hasNavigator = typeof navigator !== "undefined";
  const install = detectInstallEnvironment(
    input ?? {
      userAgent: hasNavigator ? navigator.userAgent : "",
      maxTouchPoints: hasNavigator ? navigator.maxTouchPoints : 0,
      standalone: hasNavigator
        ? (navigator as { standalone?: boolean }).standalone
        : undefined,
      displayModeStandalone: hasWindow && isInstalledDisplay(),
    },
  );
  return detectDisplayEnv(install, {
    hasFullscreenApi: hasFullscreenApiSupport(),
  });
}

/**
 * Ask the browser for landscape while fullscreen. Best effort: iOS has no
 * lock, desktop ignores it, and Chrome only allows it when already fullscreen.
 */
function lockLandscape(): void {
  try {
    const orientation = (screen as Screen & { orientation?: OrientationLock })
      .orientation;
    void orientation?.lock?.("landscape").catch(() => {
      /* unsupported or not fullscreen yet — the rotate overlay covers it */
    });
  } catch {
    /* some WebViews throw instead of rejecting */
  }
}

/**
 * Enter fullscreen and lock to landscape.
 *
 * MUST be called synchronously from a click/tap handler: the request is denied
 * once the gesture's task has ended, and the game path reaches it through an
 * `await` (the engine booting), so the click handler itself has to call this.
 *
 * Fullscreen is a phone affordance here. On desktop the window is already the
 * size the player chose, and yanking the browser fullscreen when they press
 * "Start Game" is both surprising and hard to undo, so the guard lives here
 * rather than at each call site — the setup screen and the lobby both call this
 * unconditionally from their own click handlers.
 *
 * Returns true when a request was issued. False means the platform is not
 * mobile, offered no Fullscreen API (iOS), or the call threw synchronously.
 */
function requestElementFullscreen(lockMobileLandscape: boolean): boolean {
  if (typeof document === "undefined") return false;
  const el = document.documentElement as FullscreenElement;
  const stdRequest = el.requestFullscreen?.bind(el);
  const webkitRequest = el.webkitRequestFullscreen?.bind(el);
  if (!stdRequest && !webkitRequest) return false;

  const afterEnter = lockMobileLandscape ? lockLandscape : () => {};

  const invoke = (): Promise<void> | void => {
    if (stdRequest) {
      try {
        return stdRequest({ navigationUI: "hide" });
      } catch {
        return stdRequest();
      }
    }
    return webkitRequest!();
  };

  try {
    const result = invoke();
    if (result && typeof result.then === "function") {
      void result.then(afterEnter).catch(() => {
        /* denied (e.g. no gesture) — the button stays available */
      });
    } else {
      afterEnter();
    }
    return true;
  } catch {
    return false;
  }
}

export function enterImmersive(): boolean {
  if (typeof document === "undefined") return false;
  if (!readDisplayEnvironment().isMobile) return false;
  // `fullscreen` display mode is already the whole screen, but it sets no
  // `document.fullscreenElement` — requesting the Fullscreen API on top of it
  // would just flicker. The manifest already locks the orientation.
  if (isFullscreen() || isFullscreenDisplay()) {
    lockLandscape();
    return true;
  }

  return requestElementFullscreen(true);
}

/**
 * Toggle fullscreen on any platform that supports the Fullscreen API (desktop
 * or mobile). Must be called synchronously from a user gesture.
 */
export function toggleFullscreen(): boolean {
  if (typeof document === "undefined") return false;
  if (isFullscreen()) {
    exitImmersive();
    return true;
  }
  const env = readDisplayEnvironment();
  if (!env.canFullscreen) return false;
  if (isFullscreenDisplay()) {
    if (env.isMobile) lockLandscape();
    return true;
  }
  return requestElementFullscreen(env.isMobile);
}

/** Leave fullscreen, if we are in it. */
export function exitImmersive(): void {
  if (typeof document === "undefined" || !isFullscreen()) return;
  const doc = document as FullscreenDocument;
  const exit =
    doc.exitFullscreen?.bind(doc) ?? doc.webkitExitFullscreen?.bind(doc);
  try {
    void exit?.();
  } catch {
    /* already left */
  }
}

/**
 * Subscribe to every event that can change orientation or fullscreen state.
 * Returns an unsubscribe function.
 */
export function onDisplayChange(handler: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const doc = typeof document !== "undefined" ? document : null;
  window.addEventListener("resize", handler, { passive: true });
  window.addEventListener("orientationchange", handler, { passive: true });
  window.addEventListener("fullscreenchange", handler);
  window.addEventListener("webkitfullscreenchange", handler as EventListener);
  doc?.addEventListener?.("fullscreenchange", handler);
  doc?.addEventListener?.("webkitfullscreenchange", handler as EventListener);
  const vv = window.visualViewport;
  vv?.addEventListener?.("resize", handler);

  const mediaQueries: MediaQueryList[] = [];
  if (typeof window.matchMedia === "function") {
    for (const mode of ["standalone", "fullscreen"]) {
      const m = window.matchMedia(`(display-mode: ${mode})`);
      if (typeof m?.addEventListener === "function") {
        m.addEventListener("change", handler);
        mediaQueries.push(m);
      }
    }
  }
  return () => {
    window.removeEventListener("resize", handler);
    window.removeEventListener("orientationchange", handler);
    window.removeEventListener("fullscreenchange", handler);
    window.removeEventListener(
      "webkitfullscreenchange",
      handler as EventListener,
    );
    doc?.removeEventListener?.("fullscreenchange", handler);
    doc?.removeEventListener?.(
      "webkitfullscreenchange",
      handler as EventListener,
    );
    vv?.removeEventListener?.("resize", handler);
    for (const m of mediaQueries) {
      m.removeEventListener("change", handler);
    }
  };
}
