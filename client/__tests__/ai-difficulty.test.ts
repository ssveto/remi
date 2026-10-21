// client/__tests__/ai-difficulty.test.ts
//
// Bot difficulty has to mean the same thing everywhere it is offered: the
// single-player setup screen, the multiplayer lobby, and the engine. This pins
// the shared option list and the coercion used on untrusted input.
import { describe, expect, it } from "@jest/globals";
import { AIDifficulty } from "@shared/index";
import {
  DEFAULT_DIFFICULTY,
  DIFFICULTY_OPTIONS,
  difficultyLabel,
  normalizeDifficulty,
} from "../lib/ai-difficulty";

describe("AI difficulty options", () => {
  it("offers every tier exactly once", () => {
    const values = DIFFICULTY_OPTIONS.map((option) => option.value);
    expect(new Set(values).size).toBe(values.length);
    expect(values.sort()).toEqual(Object.values(AIDifficulty).sort());
  });

  it("labels and hints every tier", () => {
    for (const option of DIFFICULTY_OPTIONS) {
      expect(option.label.length).toBeGreaterThan(0);
      expect(option.hint.length).toBeGreaterThan(0);
    }
  });

  it("has a default that is offered", () => {
    expect(DIFFICULTY_OPTIONS.some((o) => o.value === DEFAULT_DIFFICULTY)).toBe(
      true,
    );
  });
});

describe("normalizeDifficulty", () => {
  it("passes through a valid tier", () => {
    expect(normalizeDifficulty("HARD")).toBe(AIDifficulty.HARD);
  });

  it("falls back for junk from storage or a payload", () => {
    expect(normalizeDifficulty(undefined)).toBe(DEFAULT_DIFFICULTY);
    expect(normalizeDifficulty("NIGHTMARE")).toBe(DEFAULT_DIFFICULTY);
    expect(normalizeDifficulty(7)).toBe(DEFAULT_DIFFICULTY);
    expect(normalizeDifficulty(null)).toBe(DEFAULT_DIFFICULTY);
  });

  it("is case sensitive, so a lower-case value is not silently accepted", () => {
    // The server compares exact strings; normalizing case here would let the
    // two sides disagree about what was selected.
    expect(normalizeDifficulty("hard")).toBe(DEFAULT_DIFFICULTY);
  });
});

describe("difficultyLabel", () => {
  it("returns the display label", () => {
    expect(difficultyLabel(AIDifficulty.EASY)).toBe("Lako");
    expect(difficultyLabel(AIDifficulty.EXPERT)).toBe("Ekspert");
  });
});
