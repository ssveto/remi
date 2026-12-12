/**
 * Guards two menu-shell regressions that only show up in a real browser.
 *
 *  1. The theme panel's module rows live in an absolutely positioned wrapper
 *     that spans the whole panel. As a later sibling it painted over the
 *     swatches and the brightness slider, so real clicks landed on the wrapper
 *     and the picker looked broken (programmatic `.click()` still worked,
 *     which is why a DOM-only test missed it).
 *
 *  2. Signed out, the profile circle floated in the top-right corner as a
 *     "mystery avatar". Signed out there is no player to show — the Google and
 *     Dev buttons are the sign-in affordance.
 *
 * Asserting on the stylesheet is not as good as a browser test, but it pins the
 * exact declarations that make the behaviour work: dropping either one brings
 * the bug back.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "@jest/globals";

const resolve = (relative: string) =>
  fileURLToPath(new URL(relative, import.meta.url));

const read = (relative: string) => readFileSync(resolve(relative), "utf8");

/** The declarations inside the one rule whose selector matches `selector`. */
function rule(selector: string, css: string): string | null {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`, "m").exec(
    css,
  );
  return match ? match[1] : null;
}

describe("theme panel pointer handling", () => {
  const CSS = read("../theme-panel.css");

  it("does not let the module-row wrapper swallow clicks", () => {
    const wrapper = rule(".theme-modules", CSS);
    expect(wrapper).not.toBeNull();
    // It spans the panel, so it must be transparent to the pointer. Without
    // this every swatch and the slider underneath become unclickable.
    expect(wrapper).toMatch(/pointer-events:\s*none/);
  });

  it("keeps each module row itself clickable", () => {
    const row = rule(".theme-module", CSS);
    expect(row).not.toBeNull();
    expect(row).toMatch(/pointer-events:\s*auto/);
  });
});

describe("hidden shell is not clickable", () => {
  const CSS = read("../menu-shell.css");

  /*
   * `pointer-events` is inherited, but `.shell-btn`, `.shell-theme` and
   * `.shell-avatar` each set `pointer-events: auto` for themselves, and a
   * child's own value wins. With only `pointer-events: none` on the faded-out
   * shell, those invisible buttons stayed the topmost hit target over the game
   * canvas: clicking where "Nalog" sits opened Settings mid-match.
   */
  it("removes the hidden shell from hit testing", () => {
    const hidden = rule("#menu-shell.is-hidden", CSS);
    expect(hidden).not.toBeNull();
    expect(hidden).toMatch(/visibility:\s*hidden/);
    expect(hidden).toMatch(/pointer-events:\s*none/);
  });

  it("neutralises descendants that opt back into hit testing", () => {
    const descendants = rule("#menu-shell.is-hidden *", CSS);
    expect(descendants).not.toBeNull();
    expect(descendants).toMatch(/pointer-events:\s*none/);
  });

  it("lets the fade finish before hiding", () => {
    const hidden = rule("#menu-shell.is-hidden", CSS);
    // The delayed transition keeps the 220ms fade visible.
    expect(hidden).toMatch(/visibility\s+0s\s+220ms/);
  });
});

/*
 * Coming back to the menu from a screen used to leave the button that opened it
 * looking selected. The shell is never torn down, only faded out, so when the
 * player returned — with the on-screen "← Nazad", the browser's Back button or
 * a swipe — the cursor could still sit over that button and the browser
 * re-applied `:hover` to it. Hover styling is now armed by real mouse movement
 * only (`is-pointer-live` in `menu-shell.ts`), which `show()` drops.
 */
describe("no stale button highlight after going back", () => {
  const CSS = read("../menu-shell.css");

  it("gates every hover rule behind the pointer-movement class", () => {
    const hoverSelectors = CSS.split("\n").filter(
      (line) => line.includes(":hover") && !/^\s*\*/.test(line),
    );
    expect(hoverSelectors.length).toBeGreaterThan(0);
    for (const selector of hoverSelectors) {
      expect(selector).toContain("#menu-shell.is-pointer-live");
    }
  });
});

describe("signed-out profile", () => {
  const CSS = read("../menu-shell.css");

  it("hides the profile circle when no one is signed in", () => {
    const ruleText = rule(
      '#menu-shell[data-signed-in="0"] .shell-profile',
      CSS,
    );
    expect(ruleText).not.toBeNull();
    expect(ruleText).toMatch(/display:\s*none/);
  });

  it("does not park it in a corner instead of hiding it", () => {
    const ruleText = rule(
      '#menu-shell[data-signed-in="0"] .shell-profile',
      CSS,
    );
    // `position: fixed` + `top/right` was the old corner avatar.
    expect(ruleText).not.toMatch(/position:\s*fixed/);
    expect(ruleText).not.toMatch(/^\s*(top|right):/m);
  });
});
