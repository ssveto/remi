/**
 * Real-world User-Agent fixtures for the "Add to Home Screen" guide.
 *
 * These are the actual UA strings reported by each browser/OS combination we
 * care about, so the detection + step selection can be regression-tested
 * without a device farm. Add a row whenever a new iOS/browser version ships.
 *
 * Notes on the awkward cases:
 *  - iPadOS 13+ reports a desktop `Macintosh` UA. It is only distinguishable
 *    from desktop Safari by `navigator.maxTouchPoints > 1`, which is why the
 *    fixtures below set `maxTouchPoints`.
 *  - Brave/Firefox/Opera/Edge on iOS all embed WebKit and carry a `Safari`
 *    token, so the third-party engine must be matched first.
 *  - In-app browsers (Instagram/Facebook/TikTok...) carry their own tokens.
 */
import type {
  InstallEnvironment,
  InstallGuideKind,
} from "../../lib/install-guide";

export interface InstallEnvFixture {
  name: string;
  userAgent: string;
  maxTouchPoints?: number;
  standalone?: boolean;
  /** Fields asserted on `detectInstallEnvironment`, plus the resulting guide kind. */
  expected: Partial<InstallEnvironment> & { kind: InstallGuideKind };
}

const IPHONE_IOS_17_SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const IPHONE_IOS_18_SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";
const IPHONE_IOS_26_SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1";

/** iPadOS <26 still ships an honest `iPad` UA with the OS version. */
const IPAD_SAFARI_HONEST_UA =
  "Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";

/** iPadOS 13+ masquerades as desktop Safari; touch points are the only tell. */
const IPADOS_AS_MAC_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15";

const DESKTOP_MAC_SAFARI_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15";

const DESKTOP_CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36";

const DESKTOP_EDGE_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36 Edg/138.0.0.0";

const ANDROID_CHROME_UA =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Mobile Safari/537.36";

export const INSTALL_ENV_FIXTURES: InstallEnvFixture[] = [
  // --- iPhone Safari, version-sensitive steps -----------------------------
  {
    name: "iPhone Safari iOS 17 -> Share lives in the top toolbar",
    userAgent: IPHONE_IOS_17_SAFARI,
    expected: {
      platform: "ios",
      device: "iphone",
      browser: "safari",
      iosMajor: 17,
      kind: "ios-safari",
    },
  },
  {
    name: "iPhone Safari iOS 18 -> Share moved to the bottom toolbar",
    userAgent: IPHONE_IOS_18_SAFARI,
    expected: {
      platform: "ios",
      device: "iphone",
      browser: "safari",
      iosMajor: 18,
      kind: "ios-safari",
    },
  },
  {
    name: "iPhone Safari iOS 26 -> Share lives behind the page (⋯) menu",
    userAgent: IPHONE_IOS_26_SAFARI,
    expected: {
      platform: "ios",
      device: "iphone",
      browser: "safari",
      iosMajor: 26,
      kind: "ios-safari",
    },
  },

  // --- iPad, both UA flavours --------------------------------------------
  {
    name: "iPad Safari (honest iPad UA) -> Share top-right",
    userAgent: IPAD_SAFARI_HONEST_UA,
    expected: {
      platform: "ios",
      device: "ipad",
      browser: "safari",
      iosMajor: 17,
      kind: "ios-safari",
    },
  },
  {
    name: "iPadOS reporting a Mac UA -> still an iPad (touch points), Share top-right",
    userAgent: IPADOS_AS_MAC_UA,
    maxTouchPoints: 5,
    expected: {
      platform: "ios",
      device: "ipad",
      browser: "safari",
      iosMajor: null,
      isTouchMac: true,
      kind: "ios-safari",
    },
  },
  {
    name: "Real Mac Safari (no touch points) -> not treated as iPad",
    userAgent: DESKTOP_MAC_SAFARI_UA,
    maxTouchPoints: 0,
    expected: {
      platform: "desktop",
      device: "desktop",
      browser: "safari",
      isTouchMac: false,
      kind: "non-ios",
    },
  },

  // --- Other iOS browsers: must be steered to Safari ---------------------
  {
    name: "Chrome on iOS (CriOS)",
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/138.0.7204.156 Mobile/15E148 Safari/604.1",
    expected: {
      platform: "ios",
      device: "iphone",
      browser: "chrome",
      iosMajor: 18,
      kind: "ios-browser-native",
    },
  },
  {
    name: "Firefox on iOS (FxiOS)",
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/141.0 Mobile/15E148 Safari/605.1.15",
    expected: {
      platform: "ios",
      device: "iphone",
      browser: "firefox",
      iosMajor: 18,
      kind: "ios-browser-native",
    },
  },
  {
    name: "Edge on iOS (EdgiOS)",
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) EdgiOS/138.0 Mobile/15E148 Safari/605.1.15",
    expected: {
      platform: "ios",
      device: "iphone",
      browser: "edge",
      iosMajor: 18,
      kind: "ios-browser-native",
    },
  },
  {
    name: "Opera on iOS (OPiOS)",
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) OPiOS/2.2.0.11280 Mobile/15E148 Safari/9537.53",
    expected: {
      platform: "ios",
      device: "iphone",
      browser: "opera",
      iosMajor: 18,
      kind: "ios-open-in-safari",
    },
  },
  {
    name: "Brave on iOS exports a Brave token",
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Brave/1.75 Mobile/15E148 Safari/604.1",
    expected: {
      platform: "ios",
      device: "iphone",
      browser: "brave",
      iosMajor: 18,
      kind: "ios-open-in-safari",
    },
  },

  // --- In-app browsers: no option at all, must leave the app -------------
  {
    name: "Instagram in-app browser on iOS",
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 361.0.0.42.96 (iPhone14,5; iOS 18_5; en_US; en-US; scale=3.00; 1170x2532; 655490410)",
    expected: {
      platform: "ios",
      device: "iphone",
      browser: "in-app",
      inAppName: "Instagram",
      kind: "ios-in-app",
    },
  },
  {
    name: "Facebook in-app browser on iOS (FBAN/FBAV)",
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/472.0.0.38.104;FBBV/609901569;FBDV/iPhone14,5;FBMD/iPhone;FBSN/iOS;FBSV/18.5;FBSS/3;FBID/phone;FBLC/hr_HR;FBOP/5]",
    expected: {
      platform: "ios",
      device: "iphone",
      browser: "in-app",
      inAppName: "Facebook",
      kind: "ios-in-app",
    },
  },
  {
    name: "TikTok in-app browser on iOS",
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 TikTok 39.5.0 (iPhone14,5; iOS 18_5; en_US; en-US; scale=3.00; 1170x2532; 655490410)",
    expected: {
      platform: "ios",
      device: "iphone",
      browser: "in-app",
      inAppName: "TikTok",
      kind: "ios-in-app",
    },
  },

  // --- Already installed --------------------------------------------------
  {
    name: "Already launched from the home screen (standalone)",
    userAgent: IPHONE_IOS_18_SAFARI,
    standalone: true,
    expected: {
      platform: "ios",
      browser: "safari",
      isStandalone: true,
      kind: "ios-already-installed",
    },
  },

  // --- Non-iOS ------------------------------------------------------------
  {
    name: "Android Chrome",
    userAgent: ANDROID_CHROME_UA,
    expected: {
      platform: "android",
      device: "android-phone",
      browser: "chrome",
      kind: "non-ios",
    },
  },
  {
    name: "Desktop Chrome",
    userAgent: DESKTOP_CHROME_UA,
    expected: { platform: "desktop", browser: "chrome", kind: "non-ios" },
  },
  {
    name: "Desktop Edge",
    userAgent: DESKTOP_EDGE_UA,
    expected: { platform: "desktop", browser: "edge", kind: "non-ios" },
  },
];
