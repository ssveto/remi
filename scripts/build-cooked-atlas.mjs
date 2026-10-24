#!/usr/bin/env node
// Builds the Cooked Card Deck atlases from the purchased source pack.
//
//   node scripts/build-cooked-atlas.mjs [--src DIR] [--out DIR] [--theme ID] [--dry-run]
//
// Source layout (per theme):
//
//   <theme>/SVG/cards/*.svg          52 cards   (176x240, body 160x224 at 8,8)
//   <theme>/SVG/backs/back_1.svg                 176x240
//
// Output is one spritesheet per theme in the same 55-frame order the game
// already uses (see client/lib/card-frames.ts):
//
//   0-12   clubs     A,2..10,J,Q,K
//   13-25  diamonds
//   26-38  hearts
//   39-51  spades
//   52     joker_1        (red)
//   53     joker_2        (black)
//   54     back_1
//
// The pack orders its files by suit name and ranks as a/2..10/j/q/k, which is
// neither our suit order (clubs, diamonds, hearts, spades) nor our rank order,
// so the mapping below is explicit rather than relying on a filename sort.
//
// Every deck is baked at 110x156 with a 107x152 body, matching the shipped
// classic atlas so switching decks does not resize or re-space the board.

import { existsSync, mkdirSync, readdirSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import sharp from "sharp";

const DEFAULT_SRC = path.join(
  process.env.HOME ?? "",
  "Downloads/Cooked_Card_Deck",
);
const DEFAULT_OUT = path.resolve(
  import.meta.dirname,
  "../public/assets/images",
);

/**
 * Atlas geometry, matched to the shipped classic atlas so a deck change does not
 * resize the board.
 *
 * Classic packs a 107x152 card body at (3,4) inside a 110x156 frame — a 3px
 * left and 4px top margin, with none on the right or bottom, left over from the
 * +4px crop the old builder applies. Reproducing that inset matters twice over:
 *
 *  - the drawn card is 107px wide, not 110, so a full-bleed 120px card read as
 *    12% larger;
 *  - the transparent margin is part of the visible gap between hand cards, so a
 *    full-bleed card looked cramped even at the same spacing.
 */
const FRAME_WIDTH = 110;
const FRAME_HEIGHT = 156;
const FRAME_SPACING = 2;
const COLUMNS = 9;
const FRAME_COUNT = 55;

/** Where the card body sits inside a frame, and how big it is. */
const BODY = { left: 3, top: 4, width: 107, height: 152 };

/** Card body inside a 176x240 source file. */
const VECTOR_CROP = { left: 8, top: 8, width: 160, height: 224 };
/** Themes shipped by the pack, and how each one is rasterised. */
const THEMES = [
  { id: "soft-glass", name: "Soft Glass", dir: "Soft_Glass" },
  {
    id: "cozy-chunky",
    name: "Cozy Chunky",
    dir: "Cozy_Chunky",
  },
  {
    id: "clean-paper",
    name: "Clean Paper",
    dir: "Clean_Paper",
  },
  { id: "flat-night", name: "Flat Night", dir: "Flat_Night" },
];

/** Our suit order, which the atlas frame indices assume. */
const SUITS = ["clubs", "diamonds", "hearts", "spades"];

/** Rank file suffix -> card value (ace low, as the game's frame map expects). */
const RANKS = [
  ["a", 1],
  ["2", 2],
  ["3", 3],
  ["4", 4],
  ["5", 5],
  ["6", 6],
  ["7", 7],
  ["8", 8],
  ["9", 9],
  ["10", 10],
  ["j", 11],
  ["q", 12],
  ["k", 13],
];

function parseArgs(argv) {
  const args = {
    src: DEFAULT_SRC,
    out: DEFAULT_OUT,
    theme: null,
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--src") args.src = path.resolve(argv[++i]);
    else if (arg === "--out") args.out = path.resolve(argv[++i]);
    else if (arg === "--theme") args.theme = argv[++i];
    else if (arg === "--dry-run") args.dryRun = true;
    else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/build-cooked-atlas.mjs [--src DIR] [--out DIR] [--theme ID] [--dry-run]",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return args;
}

/** Directory holding one theme's art, including the cards/ and backs/ folders. */
function themeRoot(src, theme) {
  return path.join(src, theme.dir, "SVG");
}

/** The 55 source files in atlas frame order. */
function sourceFiles(root) {
  // Pick the extension from what is present rather than assuming, so a theme
  // that ships PNG instead of SVG still builds.
  const cardsDir = path.join(root, "cards");
  const names = readdirSync(cardsDir);
  const sample =
    names.find((f) => f.endsWith(".svg")) ??
    names.find((f) => f.endsWith(".png"));
  if (!sample) {
    throw new Error(`No .svg or .png files in ${cardsDir}`);
  }
  const ext = path.extname(sample);
  const card = (name) => path.join(cardsDir, `${name}${ext}`);
  const back = (name) => path.join(root, "backs", `${name}${ext}`);

  const files = [];
  for (const suit of SUITS) {
    for (const [rank] of RANKS) files.push(card(`${suit}_${rank}`));
  }
  files.push(card("joker_1"));
  files.push(card("joker_2"));
  files.push(back("back_1"));
  return files;
}

/**
 * Rasterise one source file to the final frame size.
 *
 * The SVG is rendered at its authored size, cropped to the card body, then
 * reduced into a 107x152 body inside a 110x156 frame — the geometry the shipped
 * classic atlas uses, so cards line up and space identically.
 */
async function buildFrame(file) {
  const body = await sharp(
    await sharp(file).resize(176, 240, { fit: "fill" }).png().toBuffer(),
  )
    .extract(VECTOR_CROP)
    .resize(BODY.width, BODY.height, { kernel: "lanczos3", fit: "fill" })
    .toBuffer();

  return sharp({
    create: {
      width: FRAME_WIDTH,
      height: FRAME_HEIGHT,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite([{ input: body, left: BODY.left, top: BODY.top }])
    .png()
    .toBuffer();
}

async function buildTheme(src, out, theme, dryRun) {
  const root = themeRoot(src, theme);
  if (!existsSync(root)) {
    throw new Error(`Theme folder not found: ${root}`);
  }

  const files = sourceFiles(root);
  const missing = files.filter((f) => !existsSync(f));
  if (missing.length > 0) {
    throw new Error(
      `Theme ${theme.id} is missing ${missing.length} file(s):\n  ` +
        missing.map((f) => path.basename(f)).join("\n  "),
    );
  }

  const rows = Math.ceil(FRAME_COUNT / COLUMNS);
  const sheetWidth = COLUMNS * FRAME_WIDTH + (COLUMNS - 1) * FRAME_SPACING;
  const sheetHeight = rows * FRAME_HEIGHT + (rows - 1) * FRAME_SPACING;
  const outFile = path.join(out, `cooked-${theme.id}@1x.png`);

  console.log(
    `${theme.id.padEnd(12)} ${files.length} frames, ${sheetWidth}x${sheetHeight}`,
  );
  if (dryRun) return;

  const composites = [];
  for (let frame = 0; frame < files.length; frame++) {
    composites.push({
      input: await buildFrame(files[frame]),
      left: (frame % COLUMNS) * (FRAME_WIDTH + FRAME_SPACING),
      top: Math.floor(frame / COLUMNS) * (FRAME_HEIGHT + FRAME_SPACING),
    });
  }

  mkdirSync(out, { recursive: true });

  // Flat vector line work: quantising is lossless-looking and saves a lot of
  // bytes.
  const pngOptions = {
    palette: true,
    quality: 90,
    effort: 10,
    compressionLevel: 9,
  };

  const info = await sharp({
    create: {
      width: sheetWidth,
      height: sheetHeight,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite(composites)
    .png(pngOptions)
    .toFile(outFile);

  console.log(
    `  -> ${path.basename(outFile)}  ${info.width}x${info.height}  ` +
      `${(info.size / 1024).toFixed(1)} KB`,
  );
}

async function main() {
  const { src, out, theme, dryRun } = parseArgs(process.argv.slice(2));

  if (!existsSync(src)) {
    throw new Error(`Source folder not found: ${src}`);
  }

  const chosen = theme ? THEMES.filter((t) => t.id === theme) : THEMES;
  if (chosen.length === 0) {
    throw new Error(
      `Unknown theme "${theme}". Known: ${THEMES.map((t) => t.id).join(", ")}`,
    );
  }

  console.log(`Source: ${src}`);
  console.log(
    `Frame:  ${FRAME_WIDTH}x${FRAME_HEIGHT}, spacing ${FRAME_SPACING}`,
  );

  for (const t of chosen) {
    await buildTheme(src, out, t, dryRun);
  }

  if (dryRun) console.log("Dry run — no files written.");
}

main().catch((err) => {
  console.error(`build-cooked-atlas: ${err.message}`);
  process.exit(1);
});
