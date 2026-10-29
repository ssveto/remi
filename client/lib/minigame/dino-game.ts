// client/lib/minigame/dino-game.ts
//
// Dino Run: adapter and drawing. The rules live in `dino-core.ts`.
import type { GameInstance, MiniGameDefinition } from "./contracts";
import {
  DINO_CONFIG,
  createState,
  jump,
  step,
  type DinoState,
} from "./dino-core";
import { drawFelt, drawScore, drawText, roundRectPath } from "./draw-helpers";

export function createDinoGame(): GameInstance {
  let state: DinoState = createState(DINO_CONFIG);

  return {
    get phase() {
      return state.phase;
    },
    get score() {
      return state.score;
    },
    reset() {
      state = createState(DINO_CONFIG);
    },
    tap() {
      jump(state, DINO_CONFIG);
    },
    update(dtMs, random) {
      return step(state, dtMs, DINO_CONFIG, random);
    },
    draw(ctx) {
      drawDinoRun(ctx, state);
    },
  };
}

function drawDinoRun(ctx: CanvasRenderingContext2D, state: DinoState): void {
  const { width, height, groundY } = DINO_CONFIG;
  drawFelt(ctx, width, height);

  // The track.
  ctx.fillStyle = "rgba(0,0,0,0.26)";
  ctx.fillRect(0, groundY, width, height - groundY);
  ctx.strokeStyle = "rgba(255,255,255,0.14)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(0, groundY + 0.5);
  ctx.lineTo(width, groundY + 0.5);
  ctx.stroke();

  for (const obstacle of state.obstacles) {
    drawStack(ctx, obstacle.x, obstacle.height);
  }

  drawRunner(ctx, state);
  drawScore(ctx, state.score, width);

  if (state.phase === "ready") {
    drawText(ctx, "Dodirni da skočiš", width / 2, height * 0.66, {
      size: 16,
    });
  } else if (state.phase === "dead") {
    drawText(ctx, "Kraj igre", width / 2, height * 0.32, {
      size: 22,
      bold: true,
    });
    drawText(
      ctx,
      state.score > 0 ? `Rezultat: ${state.score}` : "Bez poena",
      width / 2,
      height * 0.32 + 30,
      { size: 14 },
    );
    drawText(ctx, "Klikni za novu igru", width / 2, height * 0.32 + 58, {
      size: 13,
      color: "rgba(255,255,255,0.65)",
    });
  }
}

/** An obstacle: a short stack of cards standing on the table. */
function drawStack(
  ctx: CanvasRenderingContext2D,
  x: number,
  height: number,
): void {
  const { groundY, obstacleWidth: w } = DINO_CONFIG;
  const top = groundY - height;

  ctx.save();
  roundRectPath(ctx, x, top, w, height, 4);
  ctx.clip();

  ctx.fillStyle = "#f0e9d8";
  ctx.fillRect(x, top, w, height);

  // Banding, so it reads as a stack rather than a plank.
  ctx.fillStyle = "rgba(0,0,0,0.16)";
  for (let y = top + 9; y < groundY; y += 14) {
    ctx.fillRect(x, y, w, 3);
  }

  ctx.restore();

  ctx.strokeStyle = "rgba(0,0,0,0.4)";
  ctx.lineWidth = 2;
  roundRectPath(ctx, x, top, w, height, 4);
  ctx.stroke();
}

/** The runner, drawn as a card that leans into the jump. */
function drawRunner(ctx: CanvasRenderingContext2D, state: DinoState): void {
  const { playerX, playerWidth: w, playerHeight: h } = DINO_CONFIG;
  const tilt = state.grounded
    ? 0
    : Math.max(-0.28, Math.min(0.28, state.vy / 1600));

  ctx.save();
  ctx.translate(playerX, state.playerY);
  ctx.rotate(tilt);

  ctx.fillStyle = "#fdfaf2";
  roundRectPath(ctx, -w / 2, -h / 2, w, h, 4);
  ctx.fill();

  ctx.strokeStyle = "rgba(0,0,0,0.5)";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // A red pip, matching the card in Flappy so the set feels related.
  ctx.fillStyle = "#b02525";
  ctx.beginPath();
  ctx.arc(0, 0, 3.2, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

export const DINO_GAME: MiniGameDefinition = {
  id: "dino",
  label: "Dino",
  bestKey: "remi.minigame.dino.best",
  width: DINO_CONFIG.width,
  height: DINO_CONFIG.height,
  hint: "Klikni ili pritisni <kbd>Space</kbd> da skočiš.",
  create: createDinoGame,
};
