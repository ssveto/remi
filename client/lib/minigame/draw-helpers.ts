// client/lib/minigame/draw-helpers.ts
//
// Canvas primitives shared by the three mini-games, so they look like one set
// rather than three unrelated toys.

export const GAME_FONT = "'Outfit', Arial, sans-serif";

/** The felt the card table is played on. */
export function drawFelt(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
): void {
  const gradient = ctx.createLinearGradient(0, 0, 0, height);
  gradient.addColorStop(0, "#1d5c3a");
  gradient.addColorStop(1, "#123a26");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);
}

/**
 * Rounded rectangle path.
 *
 * `ctx.roundRect` only landed in Safari 16.4, and this app still runs on older
 * iOS, where calling it throws every frame and takes the whole game with it.
 * The fallback loses the rounding, not the game.
 */
export function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  ctx.beginPath();
  if (typeof ctx.roundRect === "function") {
    ctx.roundRect(x, y, width, height, radius);
  } else {
    ctx.rect(x, y, width, height);
  }
}

export interface TextOptions {
  size?: number;
  bold?: boolean;
  color?: string;
  align?: CanvasTextAlign;
  baseline?: CanvasTextBaseline;
}

export function drawText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  options: TextOptions = {},
): void {
  const { size = 14, bold = false, color = "rgba(255,255,255,0.92)" } = options;
  ctx.font = `${bold ? "bold " : ""}${size}px ${GAME_FONT}`;
  ctx.textAlign = options.align ?? "center";
  ctx.textBaseline = options.baseline ?? "middle";
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}

/** The running score, top centre — the same place in every game. */
export function drawScore(
  ctx: CanvasRenderingContext2D,
  score: number,
  width: number,
): void {
  drawText(ctx, String(score), width / 2, 26, {
    size: 26,
    bold: true,
    color: "rgba(255,255,255,0.9)",
  });
}
