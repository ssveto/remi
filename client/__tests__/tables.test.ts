// client/__tests__/tables.test.ts
//
// Pure helpers behind the settings tables: date formatting, escaping, and the
// themed stylesheet. No Phaser, no DOM.
import { describe, expect, it } from "@jest/globals";
import { uiColors } from "../lib/palette";
import {
  escapeHtml,
  formatMatchDate,
  panelHtml,
  positionLabel,
  tableCss,
} from "../lib/tables";

describe("formatMatchDate", () => {
  it("formats an ISO timestamp as dd.mm.yyyy.", () => {
    expect(formatMatchDate("2026-10-18T12:34:56.000Z")).toBe("18.10.2026.");
  });

  it("zero-pads single-digit days and months", () => {
    expect(formatMatchDate("2026-01-05T00:00:00.000Z")).toBe("05.01.2026.");
  });

  it("falls back to the raw date prefix for an invalid timestamp", () => {
    expect(formatMatchDate("not-a-date")).toBe("not-a-date");
  });
});

describe("escapeHtml", () => {
  it("neutralises markup in player names", () => {
    const escaped = escapeHtml(`<img src=x onerror="alert(1)">&`);
    expect(escaped).not.toContain("<img");
    expect(escaped).not.toContain(">");
    expect(escaped).toContain("&lt;");
    expect(escaped).toContain("&amp;");
  });

  it("handles null/undefined", () => {
    expect(escapeHtml(null)).toBe("");
    expect(escapeHtml(undefined)).toBe("");
  });
});

describe("positionLabel", () => {
  it("uses medals for the podium", () => {
    expect(positionLabel(1)).toBe("🥇");
    expect(positionLabel(2)).toBe("🥈");
    expect(positionLabel(3)).toBe("🥉");
  });

  it("uses a numeric label below the podium", () => {
    expect(positionLabel(4)).toBe("4.");
  });
});

describe("tableCss / panelHtml", () => {
  it("themes the panel from the active palette", () => {
    const colors = uiColors();
    const css = tableCss(colors);
    expect(css).toContain(colors.surface);
    expect(css).toContain(colors.accent);
    expect(css).toContain("--surface");
  });

  it("wraps body markup in a sized panel", () => {
    const html = panelHtml({
      width: 800,
      height: 400,
      fontFamily: "DM Sans",
      colors: uiColors(),
      body: '<div class="empty">hi</div>',
    });
    expect(html).toContain("width: 800px");
    expect(html).toContain("height: 400px");
    expect(html).toContain('class="empty"');
    expect(html).toContain("<style>");
  });
});

describe("rank table column alignment", () => {
  const css = tableCss(uiColors());

  /**
   * The declarations of every rule whose selector is exactly `selector`.
   *
   * The stylesheet is one template string with several rules sharing prefixes,
   * so a plain `includes` would pass on a neighbour's declarations. Whitespace
   * is normalised first: grouped selectors are written across two lines.
   */
  function declarations(selector: string): string {
    const normalized = css.replace(/\s+/g, " ");
    const target = selector.replace(/\s+/g, " ");
    const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const matches = normalized.matchAll(
      new RegExp(`(?:^|[\\s}])${escaped} ?\\{([^}]*)\\}`, "g"),
    );
    return [...matches].map((m) => m[1]).join(" ");
  }

  it("right-aligns the value column so its header sits above the numbers", () => {
    // The bug: `th` was left-aligned while `td:last-child` was right-aligned,
    // so "ELO"/"Pobjede" floated at the left edge of the numeric column and
    // read as centred over the table.
    expect(declarations(".rank-table td:last-child")).toMatch(
      /text-align:\s*right/,
    );
    expect(declarations(".rank-table th:last-child")).toMatch(
      /text-align:\s*right/,
    );
  });

  it("keeps the position and name columns left-aligned on both axes", () => {
    // Headers default to left; the cells must agree or the same misalignment
    // reappears on the leading columns.
    expect(declarations(".rank-table th")).toMatch(/text-align:\s*left/);
    expect(declarations(".rank-table td")).not.toMatch(/text-align:\s*right/);
  });

  it("uses tabular figures in the numeric columns", () => {
    expect(
      declarations(".rank-table td:first-child, .rank-table td:last-child"),
    ).toMatch(/font-variant-numeric:\s*tabular-nums/);
  });
});
