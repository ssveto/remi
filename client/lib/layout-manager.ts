// client/lib/layout-manager.ts

/**
 * Card size in game pixels. The card atlas is authored at exactly this size,
 * so every card is sampled 1:1 under FilterMode.NEAREST. Keep it integral:
 * fractional display sizes make NEAREST drop texels unevenly (shimmer on card
 * borders) and would require the atlas to be resampled.
 */
export const CARD_RASTER = {
  width: 110,
  height: 156,
} as const;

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
  handVerticalFraction: number;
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
  ) {
    this.gameWidth = Math.max(1, gameWidth);
    this.gameHeight = Math.max(1, gameHeight);
    this.metrics = this.calcMetrics();
  }

  /** Call every time the screen size changes */
  public resize(screenWidth: number, screenHeight: number): LayoutMetrics {
    this.gameWidth = screenWidth;
    this.gameHeight = screenHeight;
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

    const safeTop = cssInsets.top / scaleFactor;
    const safeRight = cssInsets.right / scaleFactor;
    const safeBottom = cssInsets.bottom / scaleFactor;
    const safeLeft = cssInsets.left / scaleFactor;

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
    const uiScale = isTablet || isMobile ? 1 : 0.9;
    const handVerticalFraction = isMobile ? 0.8 : 0.8;
    const cardWidth = CARD_RASTER.width;
    const cardHeight = CARD_RASTER.height;
    // Hand spacing is the step between card origins, so it must match the
    // drawn card width for the cards to sit edge-to-edge (as they always have).
    // It used to be `cardWidth * 1.1` because the sprites were drawn 10% wider;
    // now that they draw at exactly `cardWidth`, multiplying here would leave
    // an 11px gap.
    const handGap = cardWidth;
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
      handVerticalFraction,
      isMobile,
    };
  }
}
