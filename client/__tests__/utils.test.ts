// client/__tests__/utils.test.ts
//
// Focused coverage for the small browser helpers in lib/utils.ts.
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import {
  decorBudgetFactor,
  devicePerfTier,
  isMobileDevice,
  isValidAvatarUrl,
} from "../lib/utils";

const g = globalThis as unknown as {
  window?: unknown;
  navigator?: unknown;
};
const original = { window: g.window, navigator: g.navigator };

afterEach(() => {
  g.window = original.window;
  g.navigator = original.navigator;
});

describe("isMobileDevice", () => {
  beforeEach(() => {
    g.navigator = { userAgent: "Mozilla/5.0 (Linux; Android 13)" };
  });

  it("detects mobile user agents", () => {
    expect(isMobileDevice()).toBe(true);
  });

  it("returns false for desktop user agents", () => {
    g.navigator = { userAgent: "Mozilla/5.0 (X11; Linux x86_64)" };
    expect(isMobileDevice()).toBe(false);
  });

  it("returns false when navigator is unavailable", () => {
    g.navigator = undefined;
    expect(isMobileDevice()).toBe(false);
  });
});

describe("devicePerfTier / decorBudgetFactor", () => {
  const setNavigator = (value: unknown): void => {
    g.navigator = value;
  };

  it("treats a capable desktop as high tier", () => {
    setNavigator({
      userAgent: "Mozilla/5.0 (X11; Linux x86_64)",
      hardwareConcurrency: 16,
      deviceMemory: 16,
    });
    expect(devicePerfTier()).toBe("high");
    expect(decorBudgetFactor()).toBe(1);
  });

  it("downgrades weakly-specified hardware", () => {
    setNavigator({
      userAgent: "Mozilla/5.0 (X11; Linux x86_64)",
      hardwareConcurrency: 4,
      deviceMemory: 8,
    });
    expect(devicePerfTier()).toBe("mid");
    expect(decorBudgetFactor()).toBeCloseTo(0.6);
  });

  it("marks very small devices as low", () => {
    setNavigator({
      userAgent: "Mozilla/5.0 (X11; Linux x86_64)",
      hardwareConcurrency: 2,
    });
    expect(devicePerfTier()).toBe("low");
    expect(decorBudgetFactor()).toBeCloseTo(0.35);
  });

  it("treats unknown capability as high, never guessing downward", () => {
    setNavigator({ userAgent: "Mozilla/5.0 (X11; Linux x86_64)" });
    expect(devicePerfTier()).toBe("high");
  });

  it("caps a phone at the mobile budget whatever its specs say", () => {
    setNavigator({
      userAgent: "Mozilla/5.0 (Linux; Android 13)",
      hardwareConcurrency: 16,
      deviceMemory: 16,
    });
    expect(decorBudgetFactor()).toBeCloseTo(0.6);
  });

  it("returns high when navigator is unavailable", () => {
    setNavigator(undefined);
    expect(devicePerfTier()).toBe("high");
  });
});

describe("isValidAvatarUrl", () => {
  it("accepts a same-origin relative path", () => {
    expect(
      isValidAvatarUrl("/uploads/avatars/a.webp", "https://app.example"),
    ).toBe("https://app.example/uploads/avatars/a.webp");
  });

  it("accepts an absolute https URL", () => {
    expect(isValidAvatarUrl("https://cdn.example/a.webp")).toBe(
      "https://cdn.example/a.webp",
    );
  });

  it("accepts inline image data URLs", () => {
    const url = "data:image/png;base64,AAAA";
    expect(isValidAvatarUrl(url)).toBe(url);
  });

  it("rejects dangerous protocols", () => {
    expect(isValidAvatarUrl("javascript:alert(1)")).toBeNull();
    expect(isValidAvatarUrl("http://insecure.example/a.webp")).toBeNull();
  });

  it("rejects unparseable input", () => {
    expect(isValidAvatarUrl("not a url", undefined)).toBeNull();
  });

  it("falls back to window.location.origin when no base is given", () => {
    g.window = { location: { origin: "https://app.example" } };
    expect(isValidAvatarUrl("/uploads/a.webp")).toBe(
      "https://app.example/uploads/a.webp",
    );
  });
});
