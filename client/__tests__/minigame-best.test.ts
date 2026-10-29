// client/__tests__/minigame-best.test.ts
//
// High-score storage for the lounge mini-game.
//
// Worth testing because the failure mode is invisible: a blocked or corrupted
// `localStorage` used to render `NaN` next to the record and keep doing so, since
// nothing ever rewrote it.
import { describe, expect, it } from "@jest/globals";
import {
  BEST_KEY_PREFIX,
  readBest,
  writeBest,
} from "../lib/minigame/minigame-best";

/** The key used by one game; the module is key-agnostic. */
const BEST_KEY = "remi.minigame.flappy.best";

/** Minimal in-memory Storage, so the tests do not depend on a DOM. */
function fakeStorage(initial: Record<string, string> = {}): Storage {
  const map = new Map(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => [...map.keys()][index] ?? null,
    removeItem: (key: string) => void map.delete(key),
    setItem: (key: string, value: string) => void map.set(key, value),
  } as Storage;
}

/** Storage that throws on every access, like a locked-down privacy mode. */
const throwingStorage = {
  get length(): number {
    throw new Error("blocked");
  },
  clear: () => {
    throw new Error("blocked");
  },
  getItem: () => {
    throw new Error("blocked");
  },
  key: () => {
    throw new Error("blocked");
  },
  removeItem: () => {
    throw new Error("blocked");
  },
  setItem: () => {
    throw new Error("blocked");
  },
} as unknown as Storage;

describe("readBest", () => {
  it("reads a stored score", () => {
    expect(readBest(BEST_KEY, fakeStorage({ [BEST_KEY]: "17" }))).toBe(17);
  });

  it("returns 0 when nothing is stored", () => {
    expect(readBest(BEST_KEY, fakeStorage())).toBe(0);
  });

  it("returns 0 for a corrupted value instead of NaN", () => {
    for (const raw of ["", "abc", "NaN", "Infinity", "-4", "12.9"]) {
      const value = readBest(BEST_KEY, fakeStorage({ [BEST_KEY]: raw }));
      expect(Number.isFinite(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(0);
    }
    expect(readBest(BEST_KEY, fakeStorage({ [BEST_KEY]: "12.9" }))).toBe(12);
  });

  it("survives storage that throws", () => {
    expect(readBest(BEST_KEY, throwingStorage)).toBe(0);
  });

  it("handles absent storage", () => {
    expect(readBest(BEST_KEY, undefined)).toBe(0);
  });
});

describe("writeBest", () => {
  it("persists a score", () => {
    const storage = fakeStorage();
    writeBest(BEST_KEY, 9, storage);
    expect(storage.getItem(BEST_KEY)).toBe("9");
    expect(readBest(BEST_KEY, storage)).toBe(9);
  });

  it("rounds down and never stores a negative", () => {
    const storage = fakeStorage();
    writeBest(BEST_KEY, 4.8, storage);
    expect(storage.getItem(BEST_KEY)).toBe("4");

    writeBest(BEST_KEY, -3, storage);
    expect(storage.getItem(BEST_KEY)).toBe("0");
  });

  it("survives storage that throws", () => {
    expect(() => writeBest(BEST_KEY, 5, throwingStorage)).not.toThrow();
  });

  it("does nothing without storage", () => {
    expect(() => writeBest(BEST_KEY, 5, undefined)).not.toThrow();
  });

  it("round-trips through readBest", () => {
    const storage = fakeStorage();
    writeBest(BEST_KEY, 23, storage);
    expect(readBest(BEST_KEY, storage)).toBe(23);
  });
});

describe("key", () => {
  it("is namespaced like the rest of the app", () => {
    expect(BEST_KEY_PREFIX).toBe("remi.minigame.");
    expect(BEST_KEY.startsWith(BEST_KEY_PREFIX)).toBe(true);
  });

  it("keeps each game's record separate", () => {
    const storage = fakeStorage();
    writeBest("remi.minigame.flappy.best", 7, storage);
    writeBest("remi.minigame.dino.best", 3, storage);
    expect(readBest("remi.minigame.flappy.best", storage)).toBe(7);
    expect(readBest("remi.minigame.dino.best", storage)).toBe(3);
  });
});
