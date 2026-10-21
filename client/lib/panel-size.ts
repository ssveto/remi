// client/lib/panel-size.ts
//
// Size of the settings panels (match history, rankings).
//
// The panels used to take 70% of the viewport width and 60% of its height at
// every size. On a phone held sideways that is the worst possible split: width is
// plentiful and height is scarce, so the panel ended up as a short box floating
// in a wide screen, with type sized for a desktop reading distance. The height
// cap below the header was also only applied when it happened to be generous,
// so the tabs could ride up over the title.
//
// A landscape phone has very little vertical room, so there the panel should use
// nearly the whole width and every pixel of height the header leaves.

export interface PanelSizeInput {
  viewportWidth: number;
  viewportHeight: number;
  /**
   * Bottom edge of the screen header in viewport pixels, when it can be
   * measured. The panel must start below it.
   */
  headerBottom?: number;
  /** Space to leave for sibling chrome (rankings tabs). */
  reserve?: number;
  /** Gap below the panel, in px. */
  gutter?: number;
}

/** Below this height the layout is the compact landscape one. */
export const SHORT_LANDSCAPE_MAX_HEIGHT = 480;
/** Below this height the panel is not useful at all; do not shrink past it. */
export const MIN_USEFUL_HEIGHT = 160;

export function isShortLandscape(width: number, height: number): boolean {
  return height <= SHORT_LANDSCAPE_MAX_HEIGHT && width > height;
}

export function computePanelSize({
  viewportWidth,
  viewportHeight,
  headerBottom,
  reserve = 0,
  gutter = 16,
}: PanelSizeInput): { width: number; height: number } {
  const short = isShortLandscape(viewportWidth, viewportHeight);

  // Landscape: fill the width (the panel is the only thing on screen), and take
  // all the height under the header.
  const width = Math.round(short ? viewportWidth * 0.94 : viewportWidth * 0.7);

  let height = Math.round(short ? viewportHeight * 0.82 : viewportHeight * 0.6);

  if (headerBottom !== undefined) {
    const available = Math.round(
      viewportHeight - headerBottom - reserve - gutter,
    );
    // In short landscape the header leaves almost nothing, so trust the
    // measurement even when it is small; elsewhere keep the old "only cap it
    // when there is still room left" behaviour so a tall screen is unaffected.
    const floor = short ? 0 : MIN_USEFUL_HEIGHT;
    if (available > floor) height = Math.min(height, available);
  }

  return {
    width,
    // Never below the smallest height that can show a row plus the header.
    height: Math.max(height, MIN_USEFUL_HEIGHT),
  };
}
