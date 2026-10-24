// client/lib/tables.ts
//
// Shared styling + formatting for the settings DOM tables (match history and
// rankings). Both are rendered as DOM element then replaced in place, so
// keeping the markup and the CSS in one place stops the screens from drifting
// apart.
import type { UiColors } from "./palette";

/**
 * Escape a player name before interpolating it into innerHTML.
 *
 * Hand-rolled rather than `he.encode`: this only ever escapes text nodes, so
 * the five metacharacters are enough, and it keeps a UMD package out of the
 * bundle (its global detection made the bundler resolve symbols against an
 * unrelated chunk, which tied this module to the engine).
 */
export function escapeHtml(value: string | null | undefined): string {
  return (value ?? "").replace(/[&<>"']/g, (ch) =>
    ch === "&"
      ? "&amp;"
      : ch === "<"
        ? "&lt;"
        : ch === ">"
          ? "&gt;"
          : ch === '"'
            ? "&quot;"
            : "&#39;",
  );
}

/**
 * `2026-10-18T12:34:56.000Z` -> `18.10.2026.`
 *
 * Deliberately not `toLocaleDateString`: the app is Croatian and we want one
 * stable format regardless of the browser's locale. Parsed from the ISO string
 * so the date does not shift with the viewer's timezone.
 */
export function formatMatchDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(0, 10);

  const day = String(date.getUTCDate()).padStart(2, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${day}.${month}.${date.getUTCFullYear()}.`;
}

/** Medal for podium places, otherwise the plain numeric position. */
export function positionLabel(position: number): string {
  if (position === 1) return "🥇";
  if (position === 2) return "🥈";
  if (position === 3) return "🥉";
  return `${position}.`;
}

/**
 * One stylesheet for every DOM table, driven by CSS custom properties so a
 * theme change only requires a re-render with new values.
 */
export function tableCss(colors: UiColors): string {
  return `
    <style>
      :root {
        --surface: ${colors.surface};
        --surface-alt: ${colors.surfaceAlt};
        --gold: ${colors.gold};
        --accent: ${colors.accent};
        --border: ${colors.border};
        --text: ${colors.text.primary};
        --text-dim: ${colors.text.secondary};
        --success: ${colors.text.success};
        --error: ${colors.text.error};
      }

      .panel {
        background: var(--surface);
        border: 1px solid var(--border);
        border-radius: 14px;
        color: var(--text);
        box-sizing: border-box;
        overflow-y: auto;
        overflow-x: hidden;
        touch-action: pan-y;
        box-shadow: 0 10px 30px rgba(0, 0, 0, 0.35);
        scrollbar-width: thin;
        scrollbar-color: var(--border) transparent;
      }
      .panel::-webkit-scrollbar { width: 6px; }
      .panel::-webkit-scrollbar-track { background: transparent; }
      .panel::-webkit-scrollbar-thumb {
        background: var(--border);
        border-radius: 3px;
      }

      .table-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding: 12px 14px;
        border-bottom: 1px solid var(--border);
        font-size: 17px;
        font-weight: 700;
        color: var(--text);
        position: sticky;
        top: 0;
        background: var(--surface);
        z-index: 2;
      }

      .chip {
        display: inline-block;
        padding: 2px 8px;
        border-radius: 999px;
        border: 1px solid var(--border);
        color: var(--text-dim);
        font-size: 12px;
        font-weight: 600;
        white-space: nowrap;
      }
      .chip--gold { color: var(--gold); border-color: var(--gold); }
      .chip--up { color: var(--success); border-color: var(--success); }
      .chip--down { color: var(--error); border-color: var(--error); }

      .match-card {
        background: var(--surface-alt);
        border: 1px solid transparent;
        border-left: 3px solid var(--accent);
        border-radius: 10px;
        margin: 12px;
        padding: 10px 12px;
        animation: fade-in-up 220ms ease both;
      }
      .match-card.win { border-left-color: var(--gold); }

      .match-meta {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
        padding-bottom: 8px;
        margin-bottom: 4px;
        border-bottom: 1px solid var(--border);
        color: var(--text-dim);
        font-size: 13px;
        font-weight: 600;
      }
      .match-meta .winner { color: var(--gold); }

      .participant-row {
        display: grid;
        grid-template-columns: 40px 1fr auto auto;
        align-items: center;
        gap: 10px;
        padding: 6px 4px;
        font-size: 15px;
        color: var(--text);
        border-radius: 8px;
      }
      .participant-row + .participant-row {
        border-top: 1px solid rgba(255, 255, 255, 0.06);
      }
      .participant-row.is-me {
        background: var(--border);
        border-radius: 8px;
      }
      .participant-row .pos {
        text-align: center;
        color: var(--text-dim);
        font-weight: 700;
      }
      .participant-row .name {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .participant-row .score {
        text-align: right;
        font-variant-numeric: tabular-nums;
        color: var(--text-dim);
      }
      .participant-row .delta { text-align: right; }

      .rows-toggle {
        display: block;
        width: calc(100% - 24px);
        margin: 0 12px 12px;
        padding: 6px;
        background: transparent;
        border: 1px dashed var(--border);
        border-radius: 8px;
        color: var(--text-dim);
        font: inherit;
        font-size: 13px;
        cursor: pointer;
      }
      .rows-toggle:hover { color: var(--text); border-color: var(--accent); }
      .extra-rows { display: none; }
      .extra-rows.open { display: block; }

      .empty {
        padding: 32px 20px;
        text-align: center;
        color: var(--text-dim);
        font-size: 15px;
        line-height: 1.5;
      }
      .empty .icon { display: block; font-size: 28px; margin-bottom: 8px; }

      .rank-table { width: 100%; border-collapse: collapse; font-size: 15px; }
      .rank-table th {
        position: sticky;
        top: 0;
        z-index: 2;
        padding: 10px 12px;
        text-align: left;
        color: var(--gold);
        background: var(--surface);
        border-bottom: 1px solid var(--border);
        font-size: 13px;
        text-transform: uppercase;
        letter-spacing: 0.04em;
      }
      /*
       * The value column is right-aligned, so its header has to be too: a
       * left-aligned label sat at the left edge of that column, which read as
       * floating toward the middle of the table instead of above the numbers.
       * The position column stays left-aligned with its own cells.
       */
      .rank-table th:last-child { text-align: right; }
      .rank-table td {
        padding: 9px 12px;
        border-bottom: 1px solid rgba(255, 255, 255, 0.06);
      }
      .rank-table td:first-child,
      .rank-table td:last-child {
        font-variant-numeric: tabular-nums;
      }
      .rank-table td:last-child { text-align: right; font-weight: 700; }
      .rank-table tr.is-me td { background: var(--border); color: var(--text); }
      .rank-table tr.is-me td:first-child { border-radius: 8px 0 0 8px; }
      .rank-table tr.is-me td:last-child { border-radius: 0 8px 8px 0; }

      .skeleton {
        height: 14px;
        border-radius: 6px;
        margin: 10px 12px;
        background: linear-gradient(
          90deg,
          var(--surface-alt) 25%,
          var(--border) 50%,
          var(--surface-alt) 75%
        );
        background-size: 200% 100%;
        animation: shimmer 1.1s ease-in-out infinite;
      }
      .skeleton.card { height: 76px; }

      @keyframes fade-in-up {
        from { opacity: 0; transform: translateY(8px); }
        to   { opacity: 1; transform: translateY(0); }
      }
      @keyframes shimmer {
        from { background-position: 200% 0; }
        to   { background-position: -200% 0; }
      }
      @media (prefers-reduced-motion: reduce) {
        .match-card, .skeleton { animation: none; }
      }

      /*
       * Short landscape (a phone on its side). The panel is wide and short
       * here, so the desktop type sizes make a couple of rows fill the whole
       * box and everything reads as oversized. Sizes are tied to vh because
       * height, not width, is what runs out, and the per-card padding is
       * trimmed so more than one match fits.
       */
      @media (orientation: landscape) and (max-height: 480px) {
        .table-head {
          padding: 6px 12px;
          font-size: clamp(12px, 3.4vh, 15px);
        }
        .chip { font-size: clamp(10px, 2.6vh, 12px); }

        .match-card {
          margin: 8px 10px;
          padding: 6px 10px;
          border-radius: 8px;
        }
        .match-meta {
          gap: 6px;
          padding-bottom: 5px;
          font-size: clamp(10px, 2.6vh, 12px);
        }

        .participant-row {
          grid-template-columns: 30px 1fr auto auto;
          gap: 8px;
          padding: 3px 4px;
          font-size: clamp(11px, 3vh, 14px);
        }

        .rank-table { font-size: clamp(11px, 3vh, 14px); }
        .rank-table th { padding: 6px 10px; font-size: clamp(10px, 2.6vh, 12px); }
        .rank-table td { padding: 5px 10px; }

        .skeleton.card { height: 54px; }
        .empty { padding: 18px 16px; font-size: clamp(11px, 3vh, 14px); }
        .rows-toggle { font-size: clamp(10px, 2.6vh, 12px); }
      }
    </style>
  `;
}

/** Panel skeleton shown while the first fetch is in flight. */
export function skeletonRows(count: number, className = "skeleton"): string {
  return Array.from(
    { length: count },
    () => `<div class="${className}"></div>`,
  ).join("");
}

/** Wraps table markup in the scrolling panel. */
export function panelHtml(options: {
  width: number;
  height: number;
  fontFamily: string;
  colors: UiColors;
  body: string;
}): string {
  const { width, height, fontFamily, colors, body } = options;
  return `
    <div class="panel" style="
      width: ${width}px;
      height: ${height}px;
      font-family: ${fontFamily};
    ">
      ${tableCss(colors)}
      ${body}
    </div>
  `;
}
