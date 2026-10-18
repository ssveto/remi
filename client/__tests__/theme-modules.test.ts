/**
 * Guards the theme-module preferences: the popup flips these, the menu reads
 * them back to decide what to build. Eyes ship off by default; the rest on.
 * Toggling / all-off / all-on must be reflected immediately.
 *
 * Phaser-free module, so it imports cleanly under the node test environment
 * (where `localStorage` is absent — the store must fall back to in-memory).
 */
import { beforeEach, describe, expect, it } from "@jest/globals";
import {
  THEME_MODULES,
  getEnabledModules,
  isModuleEnabled,
  resetThemeModules,
  setAllModules,
  setModuleEnabled,
} from "../lib/theme-modules";

describe("theme-modules", () => {
  beforeEach(() => {
    resetThemeModules();
  });

  it("defaults eyes off, every other module on", () => {
    expect(isModuleEnabled("eyes")).toBe(false);
    for (const m of THEME_MODULES) {
      if (m.id !== "eyes") expect(isModuleEnabled(m.id)).toBe(true);
    }
    expect(getEnabledModules()).toHaveLength(THEME_MODULES.length - 1);
  });

  it("toggles a single module on and off", () => {
    setModuleEnabled("familiar", false);
    expect(isModuleEnabled("familiar")).toBe(false);
    expect(isModuleEnabled("ambience")).toBe(true);

    setModuleEnabled("familiar", true);
    expect(isModuleEnabled("familiar")).toBe(true);
  });

  it("can turn all modules off and back on", () => {
    setAllModules(false);
    expect(getEnabledModules()).toEqual([]);

    setAllModules(true);
    expect(getEnabledModules()).toHaveLength(THEME_MODULES.length);
  });

  it("restores defaults (eyes off) on reset", () => {
    setAllModules(true);
    expect(isModuleEnabled("eyes")).toBe(true);
    resetThemeModules();
    expect(isModuleEnabled("eyes")).toBe(false);
    expect(getEnabledModules()).toHaveLength(THEME_MODULES.length - 1);
  });
});
