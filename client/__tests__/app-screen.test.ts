// client/__tests__/app-screen.test.ts
//
// The URL table is the half of history navigation that can be tested without a
// browser. Getting it wrong is user-visible: a typo here would make `/solo`
// open the menu, or make a refresh rewrite the address bar to the wrong screen.
import { describe, expect, it } from "@jest/globals";
import {
  SCREEN_PATHS,
  historyStateFor,
  isAppScreen,
  pathForScreen,
  screenFromHistoryState,
  screenFromPath,
} from "../lib/app-screen";

describe("screenFromPath", () => {
  it("maps every canonical path to its screen", () => {
    expect(screenFromPath("/")).toBe("menu");
    expect(screenFromPath("/solo")).toBe("solo");
    expect(screenFromPath("/online")).toBe("online");
    expect(screenFromPath("/settings")).toBe("settings");
  });

  it("tolerates one trailing slash", () => {
    expect(screenFromPath("/solo/")).toBe("solo");
    expect(screenFromPath("/online/")).toBe("online");
    expect(screenFromPath("/settings/")).toBe("settings");
  });

  it("treats index.html as the menu, not a screen", () => {
    expect(screenFromPath("/index.html")).toBe("menu");
  });

  it("returns null for an unknown path so boot can rewrite it to the menu", () => {
    expect(screenFromPath("/nope")).toBeNull();
    expect(screenFromPath("/solo/extra")).toBeNull();
    expect(screenFromPath("")).toBeNull();
  });
});

describe("pathForScreen", () => {
  it("round-trips the canonical paths", () => {
    for (const [screen, path] of Object.entries(SCREEN_PATHS)) {
      expect(screenFromPath(path)).toBe(screen);
    }
  });

  it("keeps every screen on a distinct path", () => {
    const paths = Object.values(SCREEN_PATHS);
    expect(new Set(paths).size).toBe(paths.length);
    expect(pathForScreen("menu")).toBe("/");
  });
});

describe("history state", () => {
  it("round-trips every screen, including the match", () => {
    for (const screen of [
      "menu",
      "solo",
      "online",
      "settings",
      "game",
    ] as const) {
      expect(screenFromHistoryState(historyStateFor(screen))).toBe(screen);
    }
  });

  it("does not mistake a foreign entry for one of ours", () => {
    expect(screenFromHistoryState(null)).toBeNull();
    expect(screenFromHistoryState(undefined)).toBeNull();
    expect(screenFromHistoryState({})).toBeNull();
    expect(screenFromHistoryState("menu")).toBeNull();
    expect(screenFromHistoryState({ remiScreen: "bogus" })).toBeNull();
  });

  it("recognises only the known screen names", () => {
    expect(isAppScreen("game")).toBe(true);
    expect(isAppScreen("settings")).toBe(true);
    expect(isAppScreen("gameover")).toBe(false);
    expect(isAppScreen(null)).toBe(false);
  });
});
