// client/lib/layout-manager.ts

/**
 * Card size in game pixels. The card atlas is authored at exactly this size.
 * Keep it integral: the frame is drawn at this exact pixel size on desktop, and
 * every sprite position is snapped so the atlas is sampled 1:1.
 */
export const CARD_RASTER = {
  width: 110,
  height: 156,
} as const;

/**
 * Card size multiplier on touch devices (phones and tablets), where the canvas
 * is scaled down the most and the cards read smallest.
 *
 * Anything above 1 draws the frame at a non-1:1 scale, which is why the atlas
 * is sampled with LINEAR rather than NEAREST (see `CardPreloadScene`).
 *
 * The ceiling is the meld rows' width, not the hand: melds are laid out from
 * `safeZone.left + 0.27 * width` with a fixed 26.9px step between cards inside
 * a meld, so a full row of five 5-card melds runs past the safe-zone right edge
 * once the card is wider than ~125px. 110 * 1.05 = 115.5 leaves ~46px of it.
 */
export const CARD_SCALE = 1.05;

/**
 * Visible space between neighbouring cards in the player's hand, in **CSS
 * pixels** (not design pixels). The hand step is `cardWidth + gap`.
 *
 * It is a CSS-pixel target because that is what the eye compares: the canvas is
 * scaled to fit the viewport, so a fixed design-pixel gap renders twice as wide
 * on a desktop as on a phone. 4.4px is what the phone already showed
 * (10 design px at the 0.44 ENVELOP scale of an 844x390 screen), so taking it
 * as the target keeps phones exactly as they were and tightens desktop, where
 * 10 design px is a full 10 CSS px.
 *
 * The gap is converted to design pixels with the canvas's real display scale in
 * `calcMetrics`. Callers that only pass a viewport (the DOM overlays) fall back
 * to the derived ENVELOP factor, which is what they are actually drawn at.
 */
export const HAND_CARD_GAP_CSS = 4.4;

export interface LayoutMetrics {
  /** Visible area in game coordinates (design pixels) */
  visibleArea: {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
    centerX: number;
    centerY: number;
  };
  /** Safe zone (visible area minus a generous margin) */
  safeZone: {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
    centerX: number;
    centerY: number;
  };
  /** Card and UI scaling for mobile vs desktop */
  uiScale: number; // overall UI size multiplier (1.0 on desktop, 0.75 on mobile)
  cardWidth: number;
  cardHeight: number;
  gap: number;
  fontSize: {
    tiny: number;
    small: number;
    normal: number;
    large: number;
    score: number;
  };
  button: {
    width: number;
    height: number;
  };
  padding: number; // safe zone inset amount
  handGap: number;
  isMobile: boolean;
  /** Touch-first layout (phone or tablet): larger UI and cards. */
  isTouchLayout: boolean;
}

export class LayoutManager {
  private metrics!: LayoutMetrics;
  private static safeAreaInsets: {
    top: number;
    right: number;
    bottom: number;
    left: number;
  } | null = null;

  constructor(
    private gameWidth: number,
    private gameHeight: number,
    /**
     * CSS pixels per design pixel (Phaser's `scale.displayScale`). Under
     * ENVELOP the canvas is scaled in CSS, but `scale.width/height` keep
     * reporting the design size, so this is the only way to convert CSS-pixel
     * safe-area insets into design space. Defaults to the derived envelope
     * factor for callers that only pass a viewport (e.g. DOM overlays).
     */
    private displayScale?: number,
  ) {
    this.gameWidth = Math.max(1, gameWidth);
    this.gameHeight = Math.max(1, gameHeight);
    this.metrics = this.calcMetrics();
  }

  /** Call every time the screen size changes */
  public resize(
    screenWidth: number,
    screenHeight: number,
    displayScale?: number,
  ): LayoutMetrics {
    this.gameWidth = screenWidth;
    this.gameHeight = screenHeight;
    if (displayScale !== undefined) this.displayScale = displayScale;
    // Insets are read once and cached; a rotation swaps the top/bottom values,
    // so drop the cache on every resize before recomputing.
    LayoutManager.safeAreaInsets = null;
    this.metrics = this.calcMetrics();
    return this.metrics;
  }

  /**
   * Retrieve CSS safe-area-insets in physical pixels.
   * Values are cached after the first successful read.
   */
  private static getSafeAreaInsets(): {
    top: number;
    right: number;
    bottom: number;
    left: number;
  } {
    if (LayoutManager.safeAreaInsets) {
      return LayoutManager.safeAreaInsets;
    }

    // Default – no insets (desktop browsers)
    const insets = { top: 0, right: 0, bottom: 0, left: 0 };

    // Check if safe-area-inset-* is supported
    if (CSS.supports("top", "env(safe-area-inset-top)")) {
      // Create a temporary element to read computed style
      const div = document.createElement("div");
      div.style.position = "fixed";
      div.style.top = "env(safe-area-inset-top)";
      div.style.right = "env(safe-area-inset-right)";
      div.style.bottom = "env(safe-area-inset-bottom)";
      div.style.left = "env(safe-area-inset-left)";
      div.style.width = "1px";
      div.style.height = "1px";
      div.style.visibility = "hidden";
      document.body.appendChild(div);

      const computed = getComputedStyle(div);
      insets.top = parseFloat(computed.top) || 0;
      insets.right = parseFloat(computed.right) || 0;
      insets.bottom = parseFloat(computed.bottom) || 0;
      insets.left = parseFloat(computed.left) || 0;

      document.body.removeChild(div);
    }

    LayoutManager.safeAreaInsets = insets;
    return insets;
  }

  public getMetrics(): Readonly<LayoutMetrics> {
    return this.metrics;
  }

  private calcMetrics(): LayoutMetrics {
    const DESIGN_WIDTH = 1920;
    const DESIGN_HEIGHT = 1080;

    // 1. Calculate ENVELOP scale factor (same as before)
    const scaleFactor = Math.max(
      this.gameWidth / DESIGN_WIDTH,
      this.gameHeight / DESIGN_HEIGHT,
    );
    const canvasDisplayWidth = DESIGN_WIDTH * scaleFactor;
    const canvasDisplayHeight = DESIGN_HEIGHT * scaleFactor;

    // 2. Visible area in design coordinates (centre‑cropped)
    const visibleX = (canvasDisplayWidth - this.gameWidth) / (2 * scaleFactor);
    const visibleY =
      (canvasDisplayHeight - this.gameHeight) / (2 * scaleFactor);
    const visibleWidth = this.gameWidth / scaleFactor;
    const visibleHeight = this.gameHeight / scaleFactor;

    const visibleArea = {
      left: visibleX,
      top: visibleY,
      right: visibleX + visibleWidth,
      bottom: visibleY + visibleHeight,
      width: visibleWidth,
      height: visibleHeight,
      centerX: visibleX + visibleWidth / 2,
      centerY: visibleY + visibleHeight / 2,
    };

    // 3. Determine safe area insets (convert from CSS px to design coordinates)
    const cssInsets = LayoutManager.getSafeAreaInsets();

    // The browser reports insets in CSS pixels. Under ENVELOP the design space
    // is drawn at `displayScale` CSS px per design px, so dividing by that is
    // what puts an inset into design coordinates. Without it (scale 1) a notch
    // would reserve ~2.3x too little room on a phone.
    const cssToDesign = this.displayScale
      ? 1 / this.displayScale
      : 1 / scaleFactor;

    const safeTop = cssInsets.top * cssToDesign;
    const safeRight = cssInsets.right * cssToDesign;
    const safeBottom = cssInsets.bottom * cssToDesign;
    const safeLeft = cssInsets.left * cssToDesign;

    // For mobile we add a larger fallback padding if the browser didn't report insets
    const isTouchDevice =
      "ontouchstart" in window || navigator.maxTouchPoints > 0;
    const isMobile =
      /Mobi|Android/i.test(navigator.userAgent) || this.gameWidth < 1300;
    const isTablet = isTouchDevice && this.gameWidth >= 1024;

    const minDim = Math.min(visibleWidth, visibleHeight);
    const fallbackHorizPercent = isMobile ? 0.06 : 0.06;
    const fallbackVertPercent = isMobile ? 0.12 : 0.1; // tune this (0.10–0.15)

    const padding = {
      top: Math.max(safeTop, minDim * fallbackVertPercent),
      right: Math.max(safeRight, minDim * fallbackHorizPercent),
      bottom: Math.max(safeBottom, minDim * fallbackVertPercent),
      left: Math.max(safeLeft, minDim * fallbackHorizPercent),
    };

    const safeZone = {
      left: visibleArea.left + padding.left,
      top: visibleArea.top + padding.top,
      right: visibleArea.right - padding.right,
      bottom: visibleArea.bottom - padding.bottom,
      width: visibleArea.width - padding.left - padding.right,
      height: visibleArea.height - padding.top - padding.bottom,
      centerX: visibleArea.centerX,
      centerY: visibleArea.centerY,
    };

    // 4. UI scaling (unchanged)
    const isTouchLayout = isTablet || isMobile;
    const uiScale = isTouchLayout ? 1 : 0.9;
    // Rounded so the sprite still lands on whole pixels.
    const cardScale = isTouchLayout ? CARD_SCALE : 1;
    const cardWidth = Math.round(CARD_RASTER.width * cardScale);
    const cardHeight = Math.round(CARD_RASTER.height * cardScale);
    // Hand spacing is the step between card origins: the drawn card width plus
    // a small visible gap. `HAND_CARD_GAP_CSS` is a CSS-pixel target, so it is
    // divided by the scale the canvas is actually drawn at; without a display
    // scale (DOM overlays that only know a viewport) the derived ENVELOP factor
    // stands in for it.
    const designScale = this.displayScale ?? scaleFactor;
    const handGapDesign = Math.max(
      1,
      Math.round(HAND_CARD_GAP_CSS / designScale),
    );
    const handGap = cardWidth + handGapDesign;
    const gap = Math.round(50 * uiScale);
    const fontSize = {
      tiny: Math.round(22 * uiScale),
      small: Math.round(28 * uiScale),
      normal: Math.round(36 * uiScale),
      large: Math.round(52 * uiScale),
      score: Math.round(32 * uiScale),
    };
    const button = {
      width: Math.round(400 * uiScale),
      height: Math.round(80 * uiScale),
    };

    return {
      visibleArea,
      safeZone,
      uiScale,
      cardWidth,
      cardHeight,
      gap,
      fontSize,
      button,
      padding: Math.max(
        padding.top,
        padding.right,
        padding.bottom,
        padding.left,
      ),
      handGap,
      isMobile,
      isTouchLayout,
    };
  }
}
