/**
 * Guards the theme-identity mapping: every curated palette must resolve to a
 * defined ambience / crest / familiar, and an unknown id must fall back to a
 * safe default rather than `undefined` (which would blank the backdrop mood).
 *
 * This module is Phaser-free on purpose, so it imports cleanly under the plain
 * node test environment.
 */
import { describe, expect, it } from "@jest/globals";
import { PALETTES } from "../lib/palette";
import {
  AMBIENCES,
  CRESTS,
  FAMILIARS,
  themeIdentity,
} from "../lib/theme-identity";

describe("themeIdentity", () => {
  it("resolves a defined identity for every curated palette", () => {
    for (const palette of PALETTES) {
      const id = themeIdentity(palette.id);
      expect(AMBIENCES).toContain(id.ambience);
      expect(CRESTS).toContain(id.crest);
      expect(FAMILIARS).toContain(id.familiar);
    }
  });

  it("falls back to a safe default for an unknown palette id", () => {
    const id = themeIdentity("does-not-exist");
    expect(AMBIENCES).toContain(id.ambience);
    expect(CRESTS).toContain(id.crest);
    expect(FAMILIARS).toContain(id.familiar);
  });

  it("keeps each axis free of duplicate entries", () => {
    expect(new Set(AMBIENCES).size).toBe(AMBIENCES.length);
    expect(new Set(CRESTS).size).toBe(CRESTS.length);
    expect(new Set(FAMILIARS).size).toBe(FAMILIARS.length);
  });
});
