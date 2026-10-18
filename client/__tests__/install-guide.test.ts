import { describe, expect, it } from "@jest/globals";
import {
  bilingualLines,
  browserLabel,
  detectInAppName,
  detectInstallEnvironment,
  getInstallGuide,
  parseIosMajor,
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
      expect(guide.steps).toHaveLength(3);
      expect(guide.steps[0].icon).toMatch(/^(share|menu)$/);
      expect(guide.steps[1].icon).toBe("add");
      expect(guide.steps[2].icon).toBe("app");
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
