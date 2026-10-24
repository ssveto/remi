// client/__tests__/palette-persistence.test.ts
//
// The theme used to be picked at random on every page load, so a chosen theme
// never survived a reload — and there was nothing for a signed-in player's saved
// preference to override. These pin the local half of that fix.
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import {
  PALETTES,
  getActivePaletteId,
  resolveInitialThemeIndex,
  setActivePalette,
} from "../lib/palette";

function installLocalStorage(): Map<string, string> {
  const store = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
  };
  return store;
}

let store: Map<string, string>;

beforeEach(() => {
  store = installLocalStorage();
  setActivePalette(PALETTES[0].id);
  store.clear();
});

afterEach(() => {
  delete (globalThis as any).localStorage;
});

describe("theme persistence", () => {
  it("stores the theme id when one is chosen", () => {
    setActivePalette("meadow");
    expect(store.get("remi.theme")).toBe("meadow");
    expect(getActivePaletteId()).toBe("meadow");
  });

  it("exposes the active theme id", () => {
    setActivePalette("cyber");
    expect(getActivePaletteId()).toBe("cyber");
    expect(PALETTES.some((p) => p.id === getActivePaletteId())).toBe(true);
  });

  it("ignores an unknown id and keeps the current theme", () => {
    setActivePalette("meadow");
    setActivePalette("not-a-theme");
    expect(getActivePaletteId()).toBe("meadow");
    expect(store.get("remi.theme")).toBe("meadow");
  });

  it("survives storage being unavailable", () => {
    delete (globalThis as any).localStorage;
    // Private mode: the in-memory value must stand rather than throwing during
    // boot.
    expect(() => setActivePalette("ember")).not.toThrow();
    expect(getActivePaletteId()).toBe("ember");
  });
});

describe("resolveInitialThemeIndex", () => {
  it("restores a stored theme instead of rolling a new one", () => {
    for (const palette of PALETTES) {
      expect(resolveInitialThemeIndex(palette.id)).toBe(
        PALETTES.findIndex((p) => p.id === palette.id),
      );
    }
  });

  it("falls back to a valid random theme for an unknown or missing id", () => {
    for (const stored of [null, "theme-from-a-future-build"]) {
      const index = resolveInitialThemeIndex(stored);
      expect(index).toBeGreaterThanOrEqual(0);
      expect(index).toBeLessThan(PALETTES.length);
      expect(Number.isInteger(index)).toBe(true);
    }
  });

  it("never returns an out-of-range index", () => {
    // 50 draws through the random path: still always a real palette.
    for (let i = 0; i < 50; i++) {
      expect(PALETTES[resolveInitialThemeIndex(null)]).toBeDefined();
    }
  });
});
