// client/lib/minigame/chip-game.ts
//
// Chip Toss: adapter and drawing. The rules live in `chip-core.ts`.
import type { GameInstance, MiniGameDefinition } from "./contracts";
import {
  CHIP_CONFIG,
  createState,
  step,
  toss,
  type ChipState,
} from "./chip-core";
import { drawFelt, drawScore, drawText, roundRectPath } from "./draw-helpers";

export function createChipGame(): GameInstance {
  let state: ChipState = createState(CHIP_CONFIG);

  return {
    get phase() {
      if (state.phase === "dead") return "dead";
      return state.phase === "aim" ? "ready" : "playing";
    },
    get score() {
      return state.hits;
    },
    reset() {
      state = createState(CHIP_CONFIG);
    },
    tap() {
      toss(state, CHIP_CONFIG);
    },
    update(dtMs, random) {
      const events = step(state, dtMs, CHIP_CONFIG, random);
      return {
        scored: events.scored,
        died: events.died,
      };
    },
    draw(ctx) {
      drawChipToss(ctx, state);
    },
  };
}

function drawChipToss(ctx: CanvasRenderingContext2D, state: ChipState): void {
  const { width, height, groundY } = CHIP_CONFIG;
  drawFelt(ctx, width, height);

  // Ground, so the cup and the chip agree on where the table is.
  ctx.fillStyle = "rgba(0,0,0,0.28)";
  ctx.fillRect(0, groundY, width, height - groundY);
  ctx.strokeStyle = "rgba(255,255,255,0.12)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, groundY + 0.5);
  ctx.lineTo(width, groundY + 0.5);
  ctx.stroke();

  drawCup(ctx, state);
  drawChip(ctx, state);
  drawLives(ctx, state);
  drawScore(ctx, state.hits, width);
  drawMeter(ctx, state);

  if (state.phase === "dead") {
    drawText(ctx, "Kraj igre", width / 2, height * 0.34, {
      size: 22,
      bold: true,
    });
    drawText(
      ctx,
      state.hits > 0 ? `Pogođeno: ${state.hits}` : "Bez pogodaka",
      width / 2,
      height * 0.34 + 30,
      { size: 14 },
    );
    drawText(ctx, "Klikni za novu igru", width / 2, height * 0.34 + 58, {
      size: 13,
      color: "rgba(255,255,255,0.65)",
    });
    return;
  }

  // The hit/miss flash right after a throw.
  if (state.phase === "result") {
    drawText(
      ctx,
      state.lastHit ? "U čašu!" : "Promašaj",
      width / 2,
      height * 0.3,
      {
        size: 20,
        bold: true,
        color: state.lastHit ? "#8ff0b0" : "#ff9b8a",
      },
    );
  }
}

/** The cup: a shallow drum sitting on the felt. */
function drawCup(ctx: CanvasRenderingContext2D, state: ChipState): void {
  const { groundY, cupWidth } = CHIP_CONFIG;
  const w = cupWidth;
  const h = 20;
  const x = state.cupX - w / 2;
  const y = groundY - h;

  ctx.save();
  roundRectPath(ctx, x, y, w, h, 5);
  ctx.clip();

  ctx.fillStyle = "#22405f";
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = "rgba(255,255,255,0.22)";
  for (let sx = x + 4; sx < x + w; sx += 12) {
    ctx.fillRect(sx, y, 5, h);
  }

  ctx.restore();

  ctx.strokeStyle = "rgba(0,0,0,0.45)";
  ctx.lineWidth = 2;
  roundRectPath(ctx, x, y, w, h, 5);
  ctx.stroke();

  // Opening, so it reads as a container rather than a block.
  ctx.strokeStyle = "#e8b73a";
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(x + 2, y + 1);
  ctx.lineTo(x + w - 2, y + 1);
  ctx.stroke();
}

/** The chip: in the hand it rests at the launch point, in flight it arcs. */
function drawChip(ctx: CanvasRenderingContext2D, state: ChipState): void {
  const radius = 7;

  ctx.save();
  ctx.beginPath();
  ctx.arc(state.chipX, state.chipY, radius, 0, Math.PI * 2);
  ctx.fillStyle = state.phase === "dead" ? "#7f7f7f" : "#e8b73a";
  ctx.fill();
  ctx.strokeStyle = "rgba(0,0,0,0.45)";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Inner ring, the usual chip marking.
  ctx.beginPath();
  ctx.arc(state.chipX, state.chipY, radius * 0.45, 0, Math.PI * 2);
  ctx.strokeStyle = "rgba(0,0,0,0.3)";
  ctx.stroke();
  ctx.restore();
}

/** Remaining lives, as pips in the top-left. */
function drawLives(ctx: CanvasRenderingContext2D, state: ChipState): void {
  for (let i = 0; i < CHIP_CONFIG.lives; i++) {
    const alive = i < state.lives;
    ctx.beginPath();
    ctx.arc(20 + i * 16, 22, 5.5, 0, Math.PI * 2);
    ctx.fillStyle = alive ? "#e8b73a" : "rgba(255,255,255,0.16)";
    ctx.fill();
  }
}

/** The power meter along the bottom edge. */
function drawMeter(ctx: CanvasRenderingContext2D, state: ChipState): void {
  const { width, height } = CHIP_CONFIG;
  const pad = 24;
  const barW = width - pad * 2;
  const barH = 10;
  const y = height - 26;

  roundRectPath(ctx, pad, y, barW, barH, barH / 2);
  ctx.fillStyle = "rgba(255,255,255,0.14)";
  ctx.fill();

  // Fill, coloured by how hard the throw would be.
  const filled = Math.max(0, Math.min(1, state.power));
  if (filled > 0.002) {
    roundRectPath(ctx, pad, y, barW * filled, barH, barH / 2);
    ctx.fillStyle =
      filled > 0.85 ? "#e8734a" : filled > 0.45 ? "#8ff0b0" : "#7fb2d8";
    ctx.fill();
  }

  drawText(ctx, "SNAGA", pad, y - 9, {
    size: 10,
    color: "rgba(255,255,255,0.5)",
    align: "left",
  });
}

export const CHIP_GAME: MiniGameDefinition = {
  id: "chip",
  label: "Čips",
  bestKey: "remi.minigame.chip.best",
  width: CHIP_CONFIG.width,
  height: CHIP_CONFIG.height,
  hint: "Klikni da zaustaviš snagu — pogodi čašu.",
  create: createChipGame,
};
