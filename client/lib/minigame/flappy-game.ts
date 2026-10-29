// client/lib/minigame/flappy-game.ts
//
// Flappy Card: the adapter between the pure core and the modal, plus its
// drawing. The physics live in `flappy-core.ts`; everything here is wiring.
import type { GameInstance, MiniGameDefinition } from "./contracts";
import {
  FLAPPY_CONFIG,
  createState,
  flap,
  step,
  type FlappyState,
} from "./flappy-core";
import { drawFelt, drawScore, drawText, roundRectPath } from "./draw-helpers";

export function createFlappyGame(): GameInstance {
  let state: FlappyState = createState(FLAPPY_CONFIG);

  return {
    get phase() {
      return state.phase;
    },
    get score() {
      return state.score;
    },
    reset() {
      state = createState(FLAPPY_CONFIG);
    },
    tap() {
      flap(state, FLAPPY_CONFIG);
    },
    update(dtMs, random) {
      return step(state, dtMs, FLAPPY_CONFIG, random);
    },
    draw(ctx) {
      drawFlappy(ctx, state);
    },
  };
}

function drawFlappy(ctx: CanvasRenderingContext2D, state: FlappyState): void {
  const { width, height, gapHeight } = FLAPPY_CONFIG;
  drawFelt(ctx, width, height);

  for (const obstacle of state.obstacles) {
    drawChipStack(ctx, obstacle.x, 0, obstacle.gapTop);
    drawChipStack(ctx, obstacle.x, obstacle.gapTop + gapHeight, height);
  }

  drawCard(ctx, state);
  drawScore(ctx, state.score, width);

  if (state.phase === "ready") {
    drawText(ctx, "Dodirni da poletiš", width / 2, height * 0.72, { size: 16 });
  } else if (state.phase === "dead") {
    drawText(ctx, "Kraj igre", width / 2, height * 0.38, {
      size: 22,
      bold: true,
    });
    drawText(
      ctx,
      state.score > 0 ? `Rezultat: ${state.score}` : "Bez poena",
      width / 2,
      height * 0.38 + 30,
      { size: 14 },
    );
  }
}

/** A stack of chips, drawn as bands so the scroll reads as motion. */
function drawChipStack(
  ctx: CanvasRenderingContext2D,
  x: number,
  top: number,
  bottom: number,
): void {
  if (bottom <= top) return;
  const w = FLAPPY_CONFIG.obstacleWidth;

  ctx.save();
  roundRectPath(ctx, x, top, w, bottom - top, 6);
  ctx.clip();

  ctx.fillStyle = "#7a1f1f";
  ctx.fillRect(x, top, w, bottom - top);

  ctx.fillStyle = "rgba(255,255,255,0.16)";
  for (let y = top + 10; y < bottom; y += 18) {
    ctx.fillRect(x, y, w, 7);
  }

  ctx.restore();

  ctx.strokeStyle = "rgba(0,0,0,0.35)";
  ctx.lineWidth = 2;
  roundRectPath(ctx, x, top, w, bottom - top, 6);
  ctx.stroke();
}

/** The bird, as the card itself. */
function drawCard(ctx: CanvasRenderingContext2D, state: FlappyState): void {
  const { birdWidth: w, birdHeight: h } = FLAPPY_CONFIG;
  const x = FLAPPY_CONFIG.width * 0.28;
  const tilt = state.phase === "ready" ? 0 : state.tilt;

  ctx.save();
  ctx.translate(x, state.birdY);
  ctx.rotate(tilt);

  ctx.fillStyle = "#fdfaf2";
  roundRectPath(ctx, -w / 2, -h / 2, w, h, 4);
  ctx.fill();

  ctx.strokeStyle = "rgba(0,0,0,0.5)";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // A single pip, so it reads as a playing card rather than a white box.
  ctx.fillStyle = "#b02525";
  ctx.beginPath();
  ctx.arc(0, 0, 3.2, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

export const FLAPPY_GAME: MiniGameDefinition = {
  id: "flappy",
  label: "Flappy Karta",
  bestKey: "remi.minigame.flappy.best",
  width: FLAPPY_CONFIG.width,
  height: FLAPPY_CONFIG.height,
  hint: "Klikni ili pritisni <kbd>Space</kbd> da poletiš.",
  create: createFlappyGame,
};
