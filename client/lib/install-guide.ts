/**
 * Browser/OS-aware "Add to Home Screen" guidance for iOS.
 *
 * On iOS there is no install API (`beforeinstallprompt` is Android/Chrome only),
 * so the best we can do is show the *correct* steps for the browser the user is
 * actually in. The steps genuinely differ:
 *
 *   - Safari          -> "Add to Home Screen" creates a real standalone web app
 *                        (the only way to get fullscreen on iOS).
 *   - Chrome/Firefox  -> creates a shortcut that keeps opening *inside that
 *                        browser*; no standalone, no fullscreen.
 *   - Instagram/...    -> in-app browsers have no such option at all; the user
 *                        must first open the page in Safari.
 *   - iOS <18 / 18-25 / 26+ and iPhone vs iPad move the Share button around.
 *
 * Everything here is pure so it can be unit-tested without a DOM: callers pass
 * in the pieces of `window.navigator` they need instead of reading them here.
 * Copy is bilingual — Croatian first, English second — matching the game's UI.
 */

/** A string that carries both UI languages, Croatian first. */
export interface Bilingual {
  hr: string;
  en: string;
}

export type Platform = "ios" | "android" | "desktop";

export type Device = "iphone" | "ipad" | "android-phone" | "desktop";

export type Browser =
  | "safari"
  | "chrome"
  | "firefox"
  | "edge"
  | "opera"
  | "brave"
  | "samsung"
  | "yandex"
  | "in-app"
  | "other";

/** Glyphs the renderer maps to an inline SVG. */
export type InstallIcon = "share" | "add" | "menu" | "open-in-browser" | "app";

export interface InstallStep {
  text: Bilingual;
  icon?: InstallIcon;
}

export type InstallGuideKind =
  | "ios-safari"
  | "ios-browser-native"
  | "ios-open-in-safari"
  | "ios-in-app"
  | "ios-already-installed"
  | "non-ios";

export interface InstallGuide {
  kind: InstallGuideKind;
  title: Bilingual;
  intro: Bilingual;
  steps: InstallStep[];
  /** Optional footnote, e.g. the "only Safari gives fullscreen" caveat. */
  note?: Bilingual;
}

export interface InstallEnvironment {
  platform: Platform;
  device: Device;
  browser: Browser;
  /** Human-readable embedding app when `browser === "in-app"`, e.g. "Instagram". */
  inAppName: string | null;
  /** Major iOS/iPadOS version, or `null` when not iOS or not detectable. */
  iosMajor: number | null;
  /** True when the page already runs as an installed web app. */
  isStandalone: boolean;
  /**
   * iPadOS 13+ reports a desktop `Macintosh` UA; a "Mac" that reports touch
   * points is really an iPad. Used to disambiguate iPad from desktop Safari.
   */
  isTouchMac: boolean;
}

export interface DetectionInput {
  userAgent: string;
  /** `window.navigator.maxTouchPoints` */
  maxTouchPoints?: number;
  /** Legacy `window.navigator.standalone` boolean. */
  standalone?: boolean;
  /** `window.matchMedia("(display-mode: standalone)").matches` */
  displayModeStandalone?: boolean;
}

// ---------------------------------------------------------------------------
// Detection
// ---------------------------------------------------------------------------

/**
 * In-app browsers, checked before anything else because they often masquerade
 * as Safari/Chrome. Order matters: more specific tokens first.
 */
const IN_APP_UA_PATTERNS: ReadonlyArray<readonly [string, RegExp]> = [
  ["Instagram", /Instagram/i],
  ["Facebook", /FBAN|FBAV|FB_IAB|FB4A/i],
  ["TikTok", /TikTok|BytedanceWebview|musical_ly|Bytedance/i],
  ["Snapchat", /Snapchat/i],
  ["WhatsApp", /WhatsApp/i],
  ["Telegram", /Telegram/i],
  ["Line", /\bLine\//],
  ["X", /\bTwitter\b/i],
  ["Reddit", /Reddit/i],
  ["Pinterest", /Pinterest/i],
  ["LinkedIn", /LinkedInApp/i],
  ["Google", /\bGSA\//],
];

export function detectInAppName(userAgent: string): string | null {
  for (const [name, pattern] of IN_APP_UA_PATTERNS) {
    if (pattern.test(userAgent)) return name;
  }
  return null;
}

/** `iPhone OS 18_5`, `CPU OS 17_5` -> 18 / 17. Never matches macOS `10_15`. */
export function parseIosMajor(userAgent: string): number | null {
  const match = userAgent.match(/\bOS (\d+)[._]/);
  return match ? Number(match[1]) : null;
}

function detectBrowser(
  userAgent: string,
  platform: Platform,
  inAppName: string | null,
): Browser {
  if (inAppName) return "in-app";

  if (platform === "ios") {
    // All iOS browsers embed WebKit and include a "Safari" token, so the
    // third-party engines must be matched before Safari.
    if (/CriOS/.test(userAgent)) return "chrome";
    if (/FxiOS/.test(userAgent)) return "firefox";
    if (/EdgiOS/.test(userAgent)) return "edge";
    if (/OPiOS/.test(userAgent)) return "opera";
    if (/Brave/.test(userAgent)) return "brave";
    if (/YaBrowser/.test(userAgent)) return "yandex";
    if (/Safari/.test(userAgent)) return "safari";
    return "other";
  }

  if (platform === "android") {
    if (/SamsungBrowser/.test(userAgent)) return "samsung";
    if (/YaBrowser/.test(userAgent)) return "yandex";
    if (/EdgA?\//.test(userAgent)) return "edge";
    if (/OPR\//.test(userAgent)) return "opera";
    if (/Firefox/.test(userAgent)) return "firefox";
    if (/Chrome/.test(userAgent)) return "chrome";
    return "other";
  }

  // Desktop: Chromium browsers all carry a "Chrome/" token, so match the
  // distinguishing one (Edge/Opera/Brave) first.
  if (/Edg\//.test(userAgent)) return "edge";
  if (/OPR\//.test(userAgent)) return "opera";
  if (/Brave/.test(userAgent)) return "brave";
  if (/YaBrowser/.test(userAgent)) return "yandex";
  if (/Firefox/.test(userAgent)) return "firefox";
  if (/Chrome|Chromium/.test(userAgent)) return "chrome";
  if (/Safari/.test(userAgent)) return "safari";
  return "other";
}

export function detectInstallEnvironment(
  input: DetectionInput,
): InstallEnvironment {
  const userAgent = input.userAgent ?? "";
  const touchPoints = input.maxTouchPoints ?? 0;
  const isStandalone =
    Boolean(input.standalone) || Boolean(input.displayModeStandalone);

  const isIPadUa = /iPad/.test(userAgent);
  const isIPhoneUa = /iPhone|iPod/.test(userAgent);
  const isTouchMac =
    !isIPadUa && !isIPhoneUa && /Macintosh/.test(userAgent) && touchPoints > 1;
  const isIPad = isIPadUa || isTouchMac;
  const isAndroid = /Android/i.test(userAgent);

  const platform: Platform =
    isIPad || isIPhoneUa ? "ios" : isAndroid ? "android" : "desktop";

  const device: Device =
    platform === "ios"
      ? isIPad
        ? "ipad"
        : "iphone"
      : platform === "android"
        ? "android-phone"
        : "desktop";

  const inAppName = detectInAppName(userAgent);

  return {
    platform,
    device,
    browser: detectBrowser(userAgent, platform, inAppName),
    inAppName,
    // iPadOS-as-macOS carries no iOS version, so this stays null there.
    iosMajor:
      platform === "ios" && !isTouchMac ? parseIosMajor(userAgent) : null,
    isStandalone,
    isTouchMac,
  };
}

// ---------------------------------------------------------------------------
// Copy
// ---------------------------------------------------------------------------

const BROWSER_LABELS: Record<Browser, Bilingual> = {
  safari: { hr: "Safari", en: "Safari" },
  chrome: { hr: "Chrome", en: "Chrome" },
  firefox: { hr: "Firefox", en: "Firefox" },
  edge: { hr: "Edge", en: "Edge" },
  opera: { hr: "Opera", en: "Opera" },
  brave: { hr: "Brave", en: "Brave" },
  samsung: { hr: "Samsung Internet", en: "Samsung Internet" },
  yandex: { hr: "Yandex", en: "Yandex" },
  "in-app": { hr: "aplikaciji", en: "an app" },
  other: { hr: "ovom pregledniku", en: "this browser" },
};

export function browserLabel(browser: Browser): Bilingual {
  return BROWSER_LABELS[browser];
}

/**
 * Ordered lines for the UI: Croatian first, then English. Exported so the
 * "hr then en" contract is enforced by a test rather than by the renderer.
 */
export function bilingualLines(text: Bilingual): [string, string] {
  return [text.hr, text.en];
}

/** Step 1 on iPhone/iPad Safari, which moved the Share button several times. */
function safariShareStep(device: Device, iosMajor: number | null): InstallStep {
  if (iosMajor !== null && iosMajor >= 26) {
    return {
      icon: "menu",
      text: {
        hr: "Pritisni ⋯ (izbornik stranice) u alatnoj traci, pa odaberi „Share“.",
        en: "Tap ⋯ (Page Menu) in the toolbar, then choose Share.",
      },
    };
  }
  if (device === "ipad") {
    return {
      icon: "share",
      text: {
        hr: "Pritisni „Share“ ⬆ u gornjem desnom uglu.",
        en: "Tap the Share ⬆ button in the top-right corner.",
      },
    };
  }
  if (iosMajor !== null && iosMajor >= 18) {
    return {
      icon: "share",
      text: {
        hr: "Pritisni „Share“ ⬆ u donjoj alatnoj traci.",
        en: "Tap the Share ⬆ button in the bottom toolbar.",
      },
    };
  }
  if (iosMajor !== null) {
    return {
      icon: "share",
      text: {
        hr: "Pritisni „Share“ ⬆ u gornjoj alatnoj traci.",
        en: "Tap the Share ⬆ button in the top toolbar.",
      },
    };
  }
  return {
    icon: "share",
    text: {
      hr: "Pritisni „Share“ ⬆ (gore ili dolje na ekranu).",
      en: "Tap the Share ⬆ button (top or bottom of the screen).",
    },
  };
}

const ADD_STEP: InstallStep = {
  icon: "add",
  text: {
    hr: "Odaberi „Add to Home Screen“ (Dodaj na početni ekran).",
    en: 'Choose "Add to Home Screen".',
  },
};

const LAUNCH_STEP: InstallStep = {
  icon: "app",
  text: {
    hr: "Potvrdi s „Add“ i pokreni remi s početnog ekrana.",
    en: "Tap Add, then launch remi from your home screen.",
  },
};

/**
 * iOS browsers that expose their own "Add to Home Screen" (iOS 16.4+ opened
 * this up to third-party browsers). Brave and Opera are deliberately absent:
 * Brave iOS has no such feature (brave-browser#42480) and Opera's support is
 * unverified, so those fall back to Safari.
 */
const NATIVE_A2HS_BROWSERS: ReadonlySet<Browser> = new Set<Browser>([
  "chrome",
  "firefox",
  "edge",
]);

/** Step 1 for a third-party iOS browser that can add to the home screen itself. */
function browserMenuStep(browser: Browser): InstallStep {
  if (browser === "chrome") {
    return {
      icon: "share",
      text: {
        hr: "Pritisni „Share“ odmah desno od adresne trake.",
        en: "Tap the Share button right of the address bar.",
      },
    };
  }
  // Firefox and Edge surface it through their own share menu.
  return {
    icon: "menu",
    text: {
      hr: "Otvori ⋯/☰ meni pa odaberi „Share“.",
      en: "Open the ⋯/☰ menu, then choose Share.",
    },
  };
}

export function getInstallGuide(env: InstallEnvironment): InstallGuide {
  if (env.isStandalone) {
    return {
      kind: "ios-already-installed",
      title: {
        hr: "Već igraš kao aplikacija",
        en: "You're already in the app",
      },
      intro: {
        hr: "remi je već pokrenut s početnog ekrana.",
        en: "remi is already running from your home screen.",
      },
      steps: [],
    };
  }

  if (env.platform === "android") {
    return {
      kind: "non-ios",
      title: {
        hr: "Dodaj remi na početni ekran",
        en: "Add remi to your home screen",
      },
      intro: {
        hr: "Dodaj remi na početni ekran i igraj kao aplikaciju:",
        en: "Add remi to your home screen and play it as an app:",
      },
      steps: [
        {
          icon: "menu",
          text: {
            hr: "Otvori izbornik preglednika (⋮ ili ☰).",
            en: "Open the browser menu (⋮ or ☰).",
          },
        },
        {
          icon: "add",
          text: {
            hr: "Odaberi „Add to Home screen“ ili „Install app“.",
            en: 'Choose "Add to Home screen" or "Install app".',
          },
        },
        {
          icon: "app",
          text: {
            hr: "Potvrdi i pokreni remi s početnog ekrana.",
            en: "Confirm, then launch remi from your home screen.",
          },
        },
      ],
    };
  }

  if (env.platform === "desktop") {
    return {
      kind: "non-ios",
      title: { hr: "Dodaj remi kao aplikaciju", en: "Add remi as an app" },
      intro: {
        hr: "U ovom pregledniku možeš remi dodati kao aplikaciju:",
        en: "In this browser you can install remi as an app:",
      },
      steps: [
        {
          icon: "app",
          text: {
            hr: "Klikni ikonu za instalaciju u adresnoj traci.",
            en: "Click the install icon in the address bar.",
          },
        },
        {
          icon: "app",
          text: {
            hr: "Potvrdi s „Install“.",
            en: 'Confirm with "Install".',
          },
        },
      ],
    };
  }

  // --- iOS ---------------------------------------------------------------

  if (env.browser === "in-app") {
    const app = env.inAppName ?? BROWSER_LABELS["in-app"].hr;
    const appEn = env.inAppName ?? BROWSER_LABELS["in-app"].en;
    return {
      kind: "ios-in-app",
      title: { hr: "Otvori u Safariju", en: "Open in Safari" },
      intro: {
        hr: `Ova stranica je otvorena unutar aplikacije ${app}, gdje dodavanje na početni ekran nije moguće.`,
        en: `This page opened inside ${appEn}, where adding to the home screen isn't possible.`,
      },
      steps: [
        {
          icon: "open-in-browser",
          text: {
            hr: "Pritisni ⋯ (ili ⋮) i odaberi „Open in Safari“ / „Open in browser“.",
            en: 'Tap ⋯ (or ⋮) and choose "Open in Safari" / "Open in browser".',
          },
        },
        safariShareStep(env.device, env.iosMajor),
        ADD_STEP,
        LAUNCH_STEP,
      ],
      note: {
        hr: "Ako ne vidiš tu opciju, kopiraj adresu i zalijepi je u Safari.",
        en: "If you don't see that option, copy the address and paste it into Safari.",
      },
    };
  }

  if (env.browser !== "safari" && NATIVE_A2HS_BROWSERS.has(env.browser)) {
    const label = BROWSER_LABELS[env.browser];
    return {
      kind: "ios-browser-native",
      title: {
        hr: "Dodaj remi na početni ekran",
        en: "Add remi to your home screen",
      },
      intro: {
        hr: `Dodaj remi na početni ekran iz preglednika ${label.hr} i pokreni ga kao aplikaciju preko cijelog ekrana:`,
        en: `Add remi to your home screen from ${label.en} and launch it as a fullscreen app:`,
      },
      steps: [browserMenuStep(env.browser), ADD_STEP, LAUNCH_STEP],
    };
  }

  if (env.browser !== "safari") {
    // Brave/Opera/unknown: no reliable native Add to Home Screen on iOS.
    const label = BROWSER_LABELS[env.browser];
    return {
      kind: "ios-open-in-safari",
      title: {
        hr: "Za cijeli ekran otvori u Safariju",
        en: "Open in Safari for fullscreen",
      },
      intro: {
        hr: `Preglednik ${label.hr} na iPhoneu nema pouzdan način dodavanja na početni ekran. Otvori remi u Safariju:`,
        en: `${label.en} on iOS has no reliable way to add to the home screen. Open remi in Safari:`,
      },
      steps: [
        {
          icon: "open-in-browser",
          text: {
            hr: "Otvori ⋯ meni i odaberi „Open in Safari“ (ili kopiraj adresu).",
            en: 'Open the ⋯ menu and choose "Open in Safari" (or copy the address).',
          },
        },
        safariShareStep(env.device, env.iosMajor),
        ADD_STEP,
        LAUNCH_STEP,
      ],
      note: {
        hr: "Safari je na iOS-u najpouzdaniji za dodavanje na početni ekran.",
        en: "Safari is the most reliable way to add to the home screen on iOS.",
      },
    };
  }

  return {
    kind: "ios-safari",
    title: { hr: "Igraj preko cijelog ekrana", en: "Play fullscreen" },
    intro: {
      hr: "iOS ne podržava klasičan cijeli ekran u pregledniku. Dodaj remi na početni ekran i pokreni ga kao aplikaciju:",
      en: "iOS has no true browser fullscreen. Add remi to your home screen and launch it as an app:",
    },
    steps: [safariShareStep(env.device, env.iosMajor), ADD_STEP, LAUNCH_STEP],
  };
}
