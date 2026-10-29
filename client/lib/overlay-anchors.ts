// client/lib/overlay-anchors.ts
//
// Where the chat overlays sit, in the same design space the Phaser scenes used.
//
// The old scenes ran on a fixed 1920x1080 design surface under Phaser's ENVELOP
// scale mode: the canvas scaled up to *cover* the viewport, centred, cropping
// whatever overflowed. The chat widgets were placed with `safeZone` fractions
// from `LayoutManager`, so their position depended on the viewport in a way a
// plain CSS corner cannot reproduce.
//
// The DOM widgets are `position: fixed` in CSS pixels, so the old anchors have
// to be converted the same way the canvas was. `LayoutManager` still exposes
// the identical maths, so this module only adds the design -> CSS step:
//
//   cssX = designX * scale - offsetX
//
// where `scale` is the ENVELOP factor and `offsetX/Y` are the crop margins.
import { LayoutManager } from "./layout-manager";

const DESIGN_WIDTH = 1920;
const DESIGN_HEIGHT = 1080;

export interface OverlayPoint {
  /** CSS pixels from the left of the viewport. */
  x: number;
  /** CSS pixels from the top of the viewport. */
  y: number;
}

interface Projection {
  safeZone: ReturnType<LayoutManager["getMetrics"]>["safeZone"];
  scale: number;
  offsetX: number;
  offsetY: number;
}

function projection(): Projection {
  const scale = Math.max(
    window.innerWidth / DESIGN_WIDTH,
    window.innerHeight / DESIGN_HEIGHT,
  );
  const { safeZone } = new LayoutManager(
    window.innerWidth,
    window.innerHeight,
  ).getMetrics();
  return {
    safeZone,
    scale,
    offsetX: (DESIGN_WIDTH * scale - window.innerWidth) / 2,
    offsetY: (DESIGN_HEIGHT * scale - window.innerHeight) / 2,
  };
}

function toCss(
  projection: Projection,
  designX: number,
  designY: number,
): OverlayPoint {
  return {
    x: designX * projection.scale - projection.offsetX,
    y: designY * projection.scale - projection.offsetY,
  };
}

/**
 * Centre of the quick-chat trigger.
 *
 * Vertically this is the old Phaser anchor, `safeZone.bottom - 0.3 * height` —
 * up and to the left of the corner, which is what keeps it off the hand cards.
 *
 * Horizontally it sits further in than the original `safeZone.right - 0.1 *
 * width`. A full 10-player room grows a second column of player icons, and at
 * 0.1 the button landed in the gap between the two, overlapping the lower
 * icons of the inner column. Twice as far in clears both columns at every
 * viewport we support.
 */
export function chatWheelPoint(): OverlayPoint {
  const p = projection();
  const { safeZone } = p;
  return toCss(
    p,
    safeZone.right - safeZone.width * 0.2,
    safeZone.bottom - safeZone.height * 0.3,
  );
}

/**
 * Convert a point in the 1920x1080 design space to CSS pixels.
 *
 * Exposed for DOM widgets that have to line up with a *Phaser* object rather
 * than with a fraction of the safe zone — the mini-games launcher sits beside
 * the in-game menu button, whose position the scene computes in design units.
 */
export function designToCss(designX: number, designY: number): OverlayPoint {
  return toCss(projection(), designX, designY);
}

/**
 * Horizontal centre and top edge of the in-game message stack.
 *
 * The old scene anchored its stack's *left* edge at `safeZone.centerX - 120`,
 * which is the middle of the 240–300px box it drew — i.e. effectively the
 * centre of the screen, slightly below the middle vertically
 * (`centerY + height * 0.05`). The DOM stack sizes itself, so it is centred on
 * `centerX` instead of being pinned by a left edge that only suited one width.
 */
export function chatMessagesPoint(): OverlayPoint {
  const p = projection();
  const { safeZone } = p;
  return toCss(p, safeZone.centerX, safeZone.centerY + safeZone.height * 0.05);
}
