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
