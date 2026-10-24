// client/scenes/managers/icon-layout.ts
//
// Sizing for the player-icon column on the right edge.
//
// The icons are the only thing anchored to `safeZone.right`, so they own that
// strip. What limits them is vertical: the column starts below the top HUD and
// must stay clear of the hand, which is bottom-anchored and grows upward. The
// scale is therefore derived from the room actually available rather than being
// a fixed number, so a table that cannot fit larger icons simply keeps the old
// size instead of drawing over the hand.
//
// Pure (no Phaser) so the fit is unit-testable.
//
// The column is anchored by its centre, so the icons already overhang
// `safeZone.right` by ~27px at scale 1 (pre-existing); they stay inside the
// 1920px canvas with room to spare, and the derived scale only widens that
// overhang by a few pixels. The anchor is intentionally left where it was.
import type { LayoutMetrics } from "../../lib/layout-manager";

/** Geometry of one icon, at scale 1 (design pixels). */
export const ICON_GEOMETRY = {
  /** Vertical distance between icon centres. */
  SPACING: 95,
  /** Circle radius, which is also the avatar's half-size. */
  RADIUS: 45,
  /** Where the column starts, as a fraction of the safe height. */
  ANCHOR_Y: 0.15,
  /** Inset from `safeZone.right`, as a fraction of the safe width. */
  ANCHOR_X_INSET: 0.01,
  /** Largest the icons may grow on a touch layout. */
  MAX_SCALE: 1.12,
  /** Clear space kept between the lowest icon and the top of the hand. */
  BOTTOM_GAP: 8,
  /** With more seats than this, the column spills into a second one. */
  TWO_COLUMN_AT: 5,
  /**
   * Seats per column. Five is also what the column's height allows: five icons
   * occupy `4 * SPACING + RADIUS = 425px`, inside the 525.7px between the top
   * anchor and the hand. A sixth would need 520px, which only just fits and
   * would force the scale back down for every table size.
   */
  ICONS_PER_COLUMN: 5,
  /** Horizontal distance between the two columns at scale 1. */
  COLUMN_WIDTH: 145,
} as const;

export interface IconColumnLayout {
  /** Centre of the column, on the right edge of the safe zone. */
  anchorX: number;
  /** Centre of the top icon. */
  anchorY: number;
  /** Scale for every icon container. */
  scale: number;
  /** Horizontal distance to the second (left) column. */
  columnWidth: number;
  twoColumn: boolean;
  /** Seats in the tallest column; the scale is computed for that column. */
  iconsPerColumn: number;
}

/** Right-most pixel the icons occupy, so callers can check the canvas edge. */
export function iconRightEdge(column: IconColumnLayout): number {
  return column.anchorX + ICON_GEOMETRY.RADIUS * column.scale;
}

/**
 * How far the icon column may grow.
 *
 * With `count` icons, the column reaches
 * `anchorY + (count - 1) * SPACING * scale + RADIUS * scale` below the anchor.
 * Solving for it to stay `BOTTOM_GAP` above `handTop` gives the fit. Touch
 * layouts take that fit up to `MAX_SCALE`; desktop keeps its authored `uiScale`
 * so this change is mobile-only.
 */
export function computeIconScale(opts: {
  uiScale: number;
  isTouchLayout: boolean;
  count: number;
  anchorY: number;
  handTop: number;
}): number {
  const { uiScale, isTouchLayout, count, anchorY, handTop } = opts;
  if (!isTouchLayout) return uiScale;

  const extent =
    Math.max(0, count - 1) * ICON_GEOMETRY.SPACING + ICON_GEOMETRY.RADIUS;
  const available = handTop - anchorY - ICON_GEOMETRY.BOTTOM_GAP;
  if (extent <= 0 || available <= 0) return uiScale;

  return Math.min(ICON_GEOMETRY.MAX_SCALE, available / extent);
}

export function computeIconColumn(
  metrics: LayoutMetrics,
  handTop: number,
  totalPlayers: number,
): IconColumnLayout {
  const { safeZone } = metrics;
  const anchorY = safeZone.top + safeZone.height * ICON_GEOMETRY.ANCHOR_Y;
  const anchorX =
    safeZone.right - safeZone.width * ICON_GEOMETRY.ANCHOR_X_INSET;

  const twoColumn = totalPlayers > ICON_GEOMETRY.TWO_COLUMN_AT;
  // The right column is the tallest one, so its count decides the scale for
  // both columns — mixed icon sizes across the two would look like a bug.
  const iconsPerColumn = twoColumn
    ? ICON_GEOMETRY.ICONS_PER_COLUMN
    : Math.max(1, totalPlayers);

  const scale = computeIconScale({
    uiScale: metrics.uiScale,
    isTouchLayout: metrics.isTouchLayout,
    count: iconsPerColumn,
    anchorY,
    handTop,
  });

  return {
    anchorX,
    anchorY,
    scale,
    columnWidth: ICON_GEOMETRY.COLUMN_WIDTH * scale,
    twoColumn,
    iconsPerColumn,
  };
}
