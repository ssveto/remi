// client/__tests__/lobby-layout-css.test.ts
//
// The waiting room is the one lobby screen whose content changes while the
// player is using it: the host adds bots, the roster grows, the start button
// becomes available. Every one of those used to move the controls, so a click
// aimed at "Dodaj bota" could land on "Pokreni igru" instead.
//
// Client tests run without jsdom, so — like `menu-css-regressions.test.ts` —
// these pin the exact declarations that make the layout stable. Dropping any of
// them brings the shifting back.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "@jest/globals";

const CSS = readFileSync(
  fileURLToPath(new URL("../lobby-screen.css", import.meta.url)),
  "utf8",
);

/** The declarations inside the one rule whose selector matches `selector`. */
function rule(selector: string, css: string = CSS): string | null {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Leading whitespace is allowed so rules inside a media query are found too.
  const match = new RegExp(
    `(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`,
    "m",
  ).exec(css);
  return match ? match[1] : null;
}

describe("lobby content is vertically centred", () => {
  it("centres the body content on both axes", () => {
    const body = rule(".lobby-body");
    expect(body).not.toBeNull();
    expect(body).toMatch(/align-items:\s*center/);
    expect(body).toMatch(/justify-content:\s*center/);
  });

  it("does not offset the content toward the title", () => {
    // A measured `--lobby-content-lift` used to translate every state upward by
    // a third of the title gap, which put the menu ~86px above the viewport
    // centre on a 1920x1080 screen and read as "everything is at the top".
    expect(CSS).not.toMatch(/--lobby-content-lift/);
    expect(CSS).not.toMatch(/translateY\(calc\(-1 \*/);
  });

  it("no longer pins the waiting room to the top", () => {
    expect(CSS).not.toMatch(/\.lobby-body\[data-state="waiting"\]/);
  });
});

describe("waiting room stays put while the roster changes", () => {
  it("fills the body so its height does not follow the player count", () => {
    const grid = rule(".lobby-waiting");
    expect(grid).not.toBeNull();
    expect(grid).toMatch(/align-self:\s*stretch/);
    // `safe` keeps the top reachable if the content is ever taller than the box.
    expect(grid).toMatch(/align-items:\s*safe center/);
  });
});

describe("player list is a scroll container", () => {
  it("caps its height and scrolls instead of stretching", () => {
    const list = rule(".lobby-player-list");
    expect(list).not.toBeNull();
    expect(list).toMatch(/max-height:/);
    expect(list).toMatch(/overflow-y:\s*auto/);
  });

  it("keeps a flick inside the list from scrolling the screen behind it", () => {
    const list = rule(".lobby-player-list");
    expect(list).toMatch(/overscroll-behavior:\s*contain/);
  });

  it("does not nest a scroller on the one-column layout", () => {
    // Portrait stacks the columns, so the screen itself scrolls; a second
    // scroll area inside it would trap touch scrolling.
    const portrait = CSS.slice(CSS.indexOf("orientation: portrait"));
    const list = rule(".lobby-player-list", portrait);
    expect(list).not.toBeNull();
    expect(list).toMatch(/max-height:\s*none/);
    expect(list).toMatch(/overflow:\s*visible/);
  });

  it("shrinks the cap on short landscape screens", () => {
    const short = CSS.slice(CSS.indexOf("max-height: 480px"));
    expect(short).toMatch(/--lobby-list-max:/);
  });
});
