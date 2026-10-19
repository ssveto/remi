#!/usr/bin/env node
// Builds the 1x card atlas from the per-card source art.
//
//   node scripts/build-card-atlas.mjs [--src DIR] [--out FILE] [--dry-run]
//
// Source: 01.png … 55.png (219x312), mapped to frames 0…54 in the same order
// the game already uses (A♣…K♠, jokers, card back).
//
// The current sheet stores each card inside a 219x312 cell that sits 4px into
// a 223x316 pitch, while Phaser is configured with `margin: 0`. Phaser
// therefore samples each cell shifted by +4px, clipping 4px off the right and
// bottom. That crop is part of how the game looks today, so this script
// reproduces it before scaling: the output is a pure 1/2 reduction of what the
// renderer currently displays, with no change in card placement.

import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import sharp from "sharp";

const DEFAULT_SRC = "/home/sveto/GitHub/remi_cards";
const DEFAULT_OUT = path.resolve(
  import.meta.dirname,
  "../public/assets/images/spritesheet@1x.png",
);

const SOURCE_WIDTH = 219;
const SOURCE_HEIGHT = 312;
/** Mirrors the +4px offset the renderer applies today (see header comment). */
const SOURCE_SHIFT = 4;

const FRAME_WIDTH = 110;
const FRAME_HEIGHT = 156;
const FRAME_SPACING = 2;
const COLUMNS = 9;
const FRAME_COUNT = 55;

function parseArgs(argv) {
  const args = { src: DEFAULT_SRC, out: DEFAULT_OUT, dryRun: false };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--src") args.src = path.resolve(argv[++i]);
    else if (arg === "--out") args.out = path.resolve(argv[++i]);
    else if (arg === "--dry-run") args.dryRun = true;
    else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/build-card-atlas.mjs [--src DIR] [--out FILE] [--dry-run]",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return args;
}

async function buildFrame(sourcePath) {
  // Reproduce the exact window Phaser samples today: the art is shifted +4px
  // inside its cell, and the frame window still starts at the cell origin, so
  // 4px is added top-left and clipped bottom-right. Pad, then crop that window,
  // then halve it — a pure 2:1 reduction of what currently renders.
  const padded = await sharp(sourcePath)
    .ensureAlpha()
    .extend({
      left: SOURCE_SHIFT,
      top: SOURCE_SHIFT,
      right: 0,
      bottom: 0,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .toBuffer();

  const frame = await sharp(padded)
    .extract({
      left: 0,
      top: 0,
      width: SOURCE_WIDTH,
      height: SOURCE_HEIGHT,
    })
    .resize(FRAME_WIDTH, FRAME_HEIGHT, {
      fit: "fill",
      kernel: "lanczos3",
    })
    .toBuffer();

  return frame;
}

async function main() {
  const { src, out, dryRun } = parseArgs(process.argv.slice(2));

  if (!existsSync(src)) {
    throw new Error(`Source directory not found: ${src}`);
  }

  const columns = COLUMNS;
  const rows = Math.ceil(FRAME_COUNT / columns);
  const sheetWidth = columns * FRAME_WIDTH + (columns - 1) * FRAME_SPACING;
  const sheetHeight = rows * FRAME_HEIGHT + (rows - 1) * FRAME_SPACING;

  const composites = [];

  for (let frame = 0; frame < FRAME_COUNT; frame++) {
    const file = path.join(src, `${String(frame + 1).padStart(2, "0")}.png`);
    if (!existsSync(file)) {
      throw new Error(`Missing source card: ${file}`);
    }

    const input = await buildFrame(file);
    composites.push({
      input,
      left: (frame % columns) * (FRAME_WIDTH + FRAME_SPACING),
      top: Math.floor(frame / columns) * (FRAME_HEIGHT + FRAME_SPACING),
    });
  }

  console.log(`Frames:  ${FRAME_COUNT} (${columns}x${rows})`);
  console.log(
    `Frame:   ${FRAME_WIDTH}x${FRAME_HEIGHT}, spacing ${FRAME_SPACING}`,
  );
  console.log(`Sheet:   ${sheetWidth}x${sheetHeight}`);
  console.log(`Source:  ${src}`);

  if (dryRun) {
    console.log("Dry run — no file written.");
    return;
  }

  mkdirSync(path.dirname(out), { recursive: true });

  const info = await sharp({
    create: {
      width: sheetWidth,
      height: sheetHeight,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite(composites)
    // The art is flat-colour line work; Lanczos leaves soft edges with
    // thousands of intermediate colours. Quantizing to a palette keeps the
    // size down without visible change (measured mean error < 0.5/255).
    .png({
      palette: true,
      quality: 90,
      effort: 10,
      compressionLevel: 9,
    })
    .toFile(out);

  console.log(`Written: ${out}`);
  console.log(
    `Size:    ${info.width}x${info.height}, ${(info.size / 1024).toFixed(1)} KB`,
  );
}

main().catch((err) => {
  console.error(`build-card-atlas: ${err.message}`);
  process.exit(1);
});
