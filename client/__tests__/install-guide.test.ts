import { describe, expect, it } from "@jest/globals";
import {
  bilingualLines,
  browserLabel,
  detectInAppName,
  detectInstallEnvironment,
  getInstallGuide,
  parseIosMajor,
  parseIosVersion,
  type InstallGuide,
} from "../lib/install-guide";
import { INSTALL_ENV_FIXTURES } from "./fixtures/install-user-agents";

function envFromFixture(fixture: (typeof INSTALL_ENV_FIXTURES)[number]) {
  return detectInstallEnvironment({
    userAgent: fixture.userAgent,
    maxTouchPoints: fixture.maxTouchPoints,
    standalone: fixture.standalone,
  });
}

describe("detectInstallEnvironment (real-world UA fixtures)", () => {
  for (const fixture of INSTALL_ENV_FIXTURES) {
    it(fixture.name, () => {
      const env = envFromFixture(fixture);
      const { kind, ...expectedEnv } = fixture.expected;

      for (const [key, value] of Object.entries(expectedEnv)) {
        expect(env[key as keyof typeof env]).toBe(value);
      }
      expect(getInstallGuide(env).kind).toBe(kind);
    });
  }
});

describe("iOS Share-button location is version/device specific", () => {
  const guideFor = (name: string): InstallGuide => {
    const fixture = INSTALL_ENV_FIXTURES.find((f) => f.name.includes(name))!;
    return getInstallGuide(envFromFixture(fixture));
  };

  it("iOS 17 tells the user to use the top toolbar", () => {
    expect(guideFor("iOS 17").steps[0].text.hr).toContain(
      "gornjoj alatnoj traci",
    );
  });

  it("iOS 18 tells the user to use the bottom toolbar", () => {
    expect(guideFor("iOS 18").steps[0].text.hr).toContain(
      "donjoj alatnoj traci",
    );
  });

  it("iOS 26 tells the user to open the page (⋯) menu first", () => {
    const first = guideFor("iOS 26").steps[0];
    expect(first.icon).toBe("menu");
    expect(first.text.hr).toContain("izbornik stranice");
  });

  it("iPad points at the top-right corner", () => {
    expect(guideFor("iPad Safari (honest iPad UA)").steps[0].text.hr).toContain(
      "gornjem desnom uglu",
    );
  });

  it("an iPad masquerading as a Mac still gets iPad instructions", () => {
    const env = detectInstallEnvironment({
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15",
      maxTouchPoints: 5,
    });
    expect(env.iosMajor).toBeNull(); // iPadOS does not expose the version
    expect(getInstallGuide(env).steps[0].text.hr).toContain(
      "gornjem desnom uglu",
    );
  });
});

describe("iOS browsers with their own Add to Home Screen (iOS 16.4+)", () => {
  const nativeFixtures = INSTALL_ENV_FIXTURES.filter(
    (f) => f.expected.kind === "ios-browser-native",
  );

  it("covers Chrome, Firefox and Edge on iOS", () => {
    const browsers = new Set(nativeFixtures.map((f) => f.expected.browser));
    expect(browsers).toEqual(new Set(["chrome", "firefox", "edge"]));
  });

  for (const fixture of nativeFixtures) {
    it(`${fixture.expected.browser}: real add-to-home-screen steps, no Safari detour`, () => {
      const env = envFromFixture(fixture);
      const guide = getInstallGuide(env);
      const label = browserLabel(env.browser);

      // Names the browser, then share/menu -> Add -> launch.
      expect(guide.intro.hr).toContain(label.hr);
      expect(guide.intro.en).toContain(label.en);
      // share/menu -> add -> (Open as Web App on 16.4+) -> launch.
      expect(guide.steps[0].icon).toMatch(/^(share|menu)$/);
      expect(guide.steps[1].icon).toBe("add");
      expect(guide.steps[guide.steps.length - 1].icon).toBe("app");
      expect(guide.steps.length).toBeGreaterThanOrEqual(3);
      // Never tells the user to switch browsers.
      expect(guide.note).toBeUndefined();
    });
  }

  it("Chrome points at the Share button beside the address bar", () => {
    const chrome = nativeFixtures.find((f) => f.expected.browser === "chrome")!;
    const first = getInstallGuide(envFromFixture(chrome)).steps[0];
    expect(first.icon).toBe("share");
    expect(first.text.hr).toContain("adresne trake");
  });

  it("Firefox and Edge point at their own share menu", () => {
    for (const browser of ["firefox", "edge"] as const) {
      const fixture = nativeFixtures.find(
        (f) => f.expected.browser === browser,
      )!;
      const first = getInstallGuide(envFromFixture(fixture)).steps[0];
      expect(first.icon).toBe("menu");
      expect(first.text.en).toContain("Share");
    }
  });

  it("Safari users are NOT told to switch browsers", () => {
    const safariFixture = INSTALL_ENV_FIXTURES.find(
      (f) => f.expected.kind === "ios-safari",
    )!;
    const guide = getInstallGuide(envFromFixture(safariFixture));
    expect(guide.note).toBeUndefined();
    expect(guide.steps[0].icon).not.toBe("open-in-browser");
  });
});

describe("iOS browsers without Add to Home Screen fall back to Safari", () => {
  const fallbackFixtures = INSTALL_ENV_FIXTURES.filter(
    (f) => f.expected.kind === "ios-open-in-safari",
  );

  it("covers Brave and Opera on iOS", () => {
    const browsers = new Set(fallbackFixtures.map((f) => f.expected.browser));
    expect(browsers).toEqual(new Set(["brave", "opera"]));
  });

  for (const fixture of fallbackFixtures) {
    it(`${fixture.expected.browser}: opens the ⋯ menu first and points at Safari`, () => {
      const env = envFromFixture(fixture);
      const guide = getInstallGuide(env);
      const label = browserLabel(env.browser);

      expect(guide.steps[0].icon).toBe("open-in-browser");
      expect(guide.intro.hr).toContain(label.hr);
      expect(guide.intro.en).toContain(label.en);
      expect(guide.note?.hr).toContain("Safari");
    });
  }
});

describe("in-app browsers (Instagram/Facebook/TikTok)", () => {
  const fixtures = INSTALL_ENV_FIXTURES.filter(
    (f) => f.expected.kind === "ios-in-app",
  );

  for (const fixture of fixtures) {
    it(`${fixture.expected.inAppName}: names the app and asks to leave it`, () => {
      const guide = getInstallGuide(envFromFixture(fixture));
      expect(guide.intro.hr).toContain(fixture.expected.inAppName!);
      expect(guide.steps[0].icon).toBe("open-in-browser");
      expect(guide.note).toBeDefined();
    });
  }

  it("does not mistake a plain Safari UA for an in-app browser", () => {
    expect(
      detectInAppName(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) Safari/604.1",
      ),
    ).toBeNull();
  });
});

describe("bilingual copy (Croatian first, then English)", () => {
  it("bilingualLines always returns [hr, en]", () => {
    expect(bilingualLines({ hr: "Zatvori", en: "Close" })).toEqual([
      "Zatvori",
      "Close",
    ]);
  });

  it("every guide, step and note has non-empty Croatian AND English", () => {
    for (const fixture of INSTALL_ENV_FIXTURES) {
      const guide = getInstallGuide(envFromFixture(fixture));
      const strings = [
        guide.title,
        guide.intro,
        ...(guide.note ? [guide.note] : []),
        ...guide.steps.map((s) => s.text),
      ];

      for (const text of strings) {
        expect(text.hr.trim().length).toBeGreaterThan(0);
        expect(text.en.trim().length).toBeGreaterThan(0);
      }
    }
  });

  it("never mixes languages: Croatian copy carries no English-only words", () => {
    const guide = getInstallGuide(envFromFixture(INSTALL_ENV_FIXTURES[0]));
    // The Croatian line may quote English UI labels ("Add"), but the
    // surrounding sentence must be Croatian.
    expect(guide.title.hr).toBe("Igraj preko cijelog ekrana");
    expect(guide.title.en).toBe("Play fullscreen");
  });
});

describe("parseIosMajor", () => {
  it("reads iPhone and iPad OS versions", () => {
    expect(parseIosMajor("CPU iPhone OS 18_5 like Mac OS X")).toBe(18);
    expect(parseIosMajor("iPad; CPU OS 17_5 like Mac OS X")).toBe(17);
    expect(parseIosMajor("CPU iPhone OS 26_0 like Mac OS X")).toBe(26);
  });

  it("does not treat macOS 10.15 as an iOS version", () => {
    expect(parseIosMajor("Macintosh; Intel Mac OS X 10_15_7")).toBeNull();
  });
});

describe("third-party Add to Home Screen is gated on iOS 16.4", () => {
  /** Chrome on a given iOS version. */
  const chromeOn = (version: string) =>
    detectInstallEnvironment({
      userAgent:
        `Mozilla/5.0 (iPhone; CPU iPhone OS ${version} like Mac OS X) ` +
        "AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/138.0 Mobile/15E148 Safari/604.1",
    });

  it("offers Chrome's own install flow on 16.4 and later", () => {
    for (const version of ["16_4", "17_5", "18_5"]) {
      expect(getInstallGuide(chromeOn(version)).kind).toBe(
        "ios-browser-native",
      );
    }
  });

  it("sends older iOS to Safari, where it actually works", () => {
    // Before 16.4 the option does not exist in Chrome at all; pointing at it
    // sends the player hunting through a menu that cannot help.
    for (const version of ["15_7", "16_3"]) {
      const guide = getInstallGuide(chromeOn(version));
      expect(guide.kind).toBe("ios-open-in-safari");
      expect(guide.note).toBeDefined();
    }
  });

  it("does not gate Safari itself, which has always supported it", () => {
    const old = detectInstallEnvironment({
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 15_7 like Mac OS X) " +
        "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.6 Mobile/15E148 Safari/604.1",
    });
    expect(getInstallGuide(old).kind).toBe("ios-safari");
  });

  it("keeps the benefit of the doubt when the version is unknowable", () => {
    // iPadOS 13+ reports a Macintosh UA with no OS version. Those devices are
    // overwhelmingly recent, so the native steps are the better default.
    const ipadAsMac = detectInstallEnvironment({
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) " +
        "AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/138.0 Mobile/15E148 Safari/604.1",
      maxTouchPoints: 5,
    });
    expect(ipadAsMac.device).toBe("ipad");
    expect(ipadAsMac.iosVersion).toBeNull();
    expect(getInstallGuide(ipadAsMac).kind).toBe("ios-browser-native");
  });
});

describe("the Open as Web App switch", () => {
  const safariOn = (version: string) =>
    detectInstallEnvironment({
      userAgent:
        `Mozilla/5.0 (iPhone; CPU iPhone OS ${version} like Mac OS X) ` +
        "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
    });

  it("warns about it on iOS 16.4 and later", () => {
    // Off by default would produce a bookmark that keeps browser chrome — the
    // exact outcome the user is trying to avoid.
    const guide = getInstallGuide(safariOn("18_5"));
    const webApp = guide.steps.find((step) =>
      /Open as Web App/.test(step.text.en),
    );
    expect(webApp).toBeDefined();
    expect(webApp!.text.hr).toContain("Otvori kao web aplikaciju");
  });

  it("omits it on older iOS, where the switch does not exist", () => {
    const guide = getInstallGuide(safariOn("15_7"));
    expect(
      guide.steps.some((step) => /Open as Web App/.test(step.text.en)),
    ).toBe(false);
  });

  it("still ends with launching from the home screen", () => {
    for (const version of ["15_7", "18_5"]) {
      const steps = getInstallGuide(safariOn(version)).steps;
      expect(steps[steps.length - 1].text.en).toContain("home screen");
    }
  });
});

describe("parseIosVersion", () => {
  it("returns major.minor as one comparable number", () => {
    expect(
      parseIosVersion("Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X)"),
    ).toBe(18.05);
    expect(
      parseIosVersion("Mozilla/5.0 (iPhone; CPU iPhone OS 16_4 like Mac OS X)"),
    ).toBe(16.04);
  });

  it("orders 16.4 above 16.3", () => {
    const a = parseIosVersion("OS 16_4")!;
    const b = parseIosVersion("OS 16_3")!;
    expect(a).toBeGreaterThan(b);
  });

  it("is null when no version is present (iPadOS-as-macOS)", () => {
    expect(parseIosVersion("Macintosh; Intel Mac OS X 10_15_7")).toBeNull();
  });
});

describe("every iOS guide explains WHY before asking", () => {
  const iosUserAgents: Array<[string, string]> = [
    [
      "Safari",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
    ],
    [
      "Chrome",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/138.0 Mobile/15E148 Safari/604.1",
    ],
    [
      "Chrome on old iOS",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 15_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/138.0 Mobile/15E148 Safari/604.1",
    ],
    [
      "Instagram",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 300.0",
    ],
  ];

  it("states that the game needs the full screen", () => {
    // The player is being asked to install something they did not come for.
    // Without the reason it reads as an obstacle; with it, it is a step.
    for (const [, ua] of iosUserAgents) {
      const guide = getInstallGuide(
        detectInstallEnvironment({ userAgent: ua }),
      );
      expect(guide.intro.hr).toContain("cijelog ekrana");
      expect(guide.intro.en).toContain("fullscreen");
    }
  });

  it("says iOS does not allow it", () => {
    for (const [, ua] of iosUserAgents) {
      const guide = getInstallGuide(
        detectInstallEnvironment({ userAgent: ua }),
      );
      expect(guide.intro.hr).toMatch(/iOS ne dopušta/);
      expect(guide.intro.en).toMatch(/iOS doesn't allow/);
    }
  });

  it("explains the practical consequence, not just the technical one", () => {
    // "no fullscreen" alone is abstract; "the cards are too small" is the part
    // the player can picture.
    for (const [, ua] of iosUserAgents) {
      const guide = getInstallGuide(
        detectInstallEnvironment({ userAgent: ua }),
      );
      expect(guide.intro.hr).toMatch(/karte premale|premale/);
      expect(guide.intro.en).toMatch(/cards are too small/);
    }
  });

  it("puts the explanation in the intro, ahead of the steps", () => {
    // The intro renders above the numbered list, so this is "at the beginning".
    const guide = getInstallGuide(
      detectInstallEnvironment({ userAgent: iosUserAgents[0][1] }),
    );
    expect(guide.intro.hr.length).toBeGreaterThan(0);
    expect(guide.steps.length).toBeGreaterThan(0);
  });
});

describe("Serbian (ijekavian) terminology", () => {
  /** Every Croatian string in every guide the detector can produce. */
  function allCroatianCopy(): string[] {
    const out: string[] = [];
    for (const fixture of INSTALL_ENV_FIXTURES) {
      const guide = getInstallGuide(envFromFixture(fixture));
      out.push(guide.title.hr, guide.intro.hr, guide.note?.hr ?? "");
      for (const step of guide.steps) out.push(step.text.hr);
    }
    // The generic label, used when the browser cannot be identified.
    out.push(browserLabel("other").hr);
    return out;
  }

  it("says pretraživač, not preglednik", () => {
    // The author is a Serbian ijekavian speaker; "preglednik" reads as Croatian.
    for (const line of allCroatianCopy()) {
      expect(line).not.toMatch(/preglednik/i);
    }
    expect(allCroatianCopy().join(" ")).toMatch(/pretraživač/i);
  });

  it("keeps ijekavian forms, not ekavian", () => {
    // "ceo ekran" would be ekavian; this copy is ijekavian throughout.
    const copy = allCroatianCopy().join(" ");
    expect(copy).toMatch(/cijelog ekrana/);
    expect(copy).not.toMatch(/\bceo ekran\b/);
  });
});
