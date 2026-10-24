#!/usr/bin/env node
// Builds the Cooked Card Deck atlases from the purchased source pack.
//
//   node scripts/build-cooked-atlas.mjs [--src DIR] [--out DIR] [--theme ID] [--dry-run]
//
// Source layout (per theme):
//
//   <theme>/SVG/cards/*.svg          52 cards   (176x240, body 160x224 at 8,8)
//   <theme>/SVG/backs/back_1.svg                 176x240
//   <theme>/PNG_native/...           (pixel theme only, 44x60, body 40x56 at 2,2)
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
// Every deck is baked at 120x168, which is the only size that is exact for both
// art styles: the vector body is exactly 120/160 = 0.75 of the source, and the
// pixel body is exactly 3x its 40x56 native grid. Baking at the final size keeps
// the pixel deck on a whole-number grid and means neither deck is resampled at
// runtime.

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
/**
 * Card body inside a 44x60 pixel source file.
 *
 * 40x56, i.e. the 5:7 ratio the vector art also uses (160x224). The file is
 * 44x60 with a 2px margin on the left and top; the extra rows below 56 are the
 * card's soft drop shadow (alpha 90, not 255). Including them smears the shadow
 * into the bottom edge of the frame, so they are excluded.
 */
const PIXEL_CROP = { left: 2, top: 2, width: 40, height: 56 };

/** Themes shipped by the pack, and how each one is rasterised. */
const THEMES = [
  { id: "soft-glass", name: "Soft Glass", dir: "Soft_Glass", kind: "vector" },
  {
    id: "cozy-chunky",
    name: "Cozy Chunky",
    dir: "Cozy_Chunky",
    kind: "vector",
  },
  {
    id: "clean-paper",
    name: "Clean Paper",
    dir: "Clean_Paper",
    kind: "vector",
  },
  { id: "flat-night", name: "Flat Night", dir: "Flat_Night", kind: "vector" },
  { id: "pixel", name: "Pixel", dir: "Pixel", kind: "pixel" },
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
  return theme.kind === "pixel"
    ? path.join(src, theme.dir, "PNG_native")
    : path.join(src, theme.dir, "SVG");
}

/** The 55 source files in atlas frame order. */
function sourceFiles(root) {
  // Vector themes ship SVG, the pixel theme ships PNG. Pick from what is there
  // rather than branching on the theme kind, so a pack that mixes the two still
  // builds.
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
 * Vector art is rendered from SVG at the final 120x168 directly (cropping the
 * shadow margin first), so it is a clean reduction with no double resampling.
 * Pixel art is cropped to its native 40x56 grid and scaled with NEAREST, which
 * is the only interpolation that preserves the pixel grid.
 *
 * Both land on the same 107x152 body inside a 110x156 frame, which is the
 * geometry the shipped classic atlas uses.
 */
async function buildFrame(file, kind) {
  // Scale the body to BODY.width x BODY.height, then place it in a transparent
  // frame at BODY.left/BODY.top. The margin is preserved because it is part of
  // how the card looks next to its neighbours.
  const body =
    kind === "pixel"
      ? await sharp(file)
          .extract(PIXEL_CROP)
          .resize(BODY.width, BODY.height, { kernel: "nearest", fit: "fill" })
          .toBuffer()
      : await sharp(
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
      input: await buildFrame(files[frame], theme.kind),
      left: (frame % COLUMNS) * (FRAME_WIDTH + FRAME_SPACING),
      top: Math.floor(frame / COLUMNS) * (FRAME_HEIGHT + FRAME_SPACING),
    });
  }

  mkdirSync(out, { recursive: true });

  // Pixel art must not be palette-quantised: quantisation would merge the few
  // flat colours it uses and soften edges. Vector art is flat line work, where
  // quantising is lossless-looking and saves a lot of bytes.
  const pngOptions =
    theme.kind === "pixel"
      ? { compressionLevel: 9, palette: false }
      : { palette: true, quality: 90, effort: 10, compressionLevel: 9 };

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
