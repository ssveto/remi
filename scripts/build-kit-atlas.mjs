#!/usr/bin/env node
// Builds the Playing Cards Kit atlases from the purchased source pack.
//
//   node scripts/build-kit-atlas.mjs [--src DIR] [--out DIR] [--deck ID] [--dry-run]
//
// Source layout:
//
//   cards-classic/png-250x350/*.png   54 cards, 250x350, art fills the frame
//   cards-modern/png-250x350/*.png    54 cards, same geometry
//   backs/png-250x350/*.png           8 backs, same geometry
//
// File names are `<suit>-<rank>.png` (suit: spades hearts diamonds clubs; rank:
// a 2-10 j q k) plus `joker-1` / `joker-2`.
//
// Output is one spritesheet per deck in the 55-frame order the game uses (see
// client/lib/card-frames.ts):
//
//   0-12   clubs     A,2..10,J,Q,K
//   13-25  diamonds
//   26-38  hearts
//   39-51  spades
//   52     joker-1        (red)
//   53     joker-2        (black)
//   54     back
//
// The pack orders its atlas spades -> clubs, jokers last, which is neither our
// suit order nor our frame layout, so the mapping below is explicit.
//
// Geometry matches the shipped classic atlas: a 107x152 card body at (3,4)
// inside a 110x156 frame. The kit's art has no built-in margin (it fills all
// 250x350), so the inset is added here — that is what keeps hand spacing and
// card size identical to every other deck.

import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import sharp from "sharp";

const DEFAULT_SRC = path.join(
  process.env.HOME ?? "",
  "Downloads/playing-cards-kit",
);
const DEFAULT_OUT = path.resolve(
  import.meta.dirname,
  "../public/assets/images",
);

/**
 * Atlas geometry, matched to the shipped classic atlas so a deck change does not
 * resize or re-space the board.
 */
const FRAME_WIDTH = 110;
const FRAME_HEIGHT = 156;
const FRAME_SPACING = 2;
const COLUMNS = 9;
const FRAME_COUNT = 55;

/** Where the card body sits inside a frame, and how big it is. */
const BODY = { left: 3, top: 4, width: 107, height: 152 };

/**
 * Decks shipped by the kit.
 *
 * `back` is only what gets baked into frame 54 of each atlas, as a fallback.
 * The visible back is chosen independently and built by `build-backs.mjs`, so
 * this baked copy is never what the player sees.
 */
const DECKS = [
  {
    id: "kit-classic",
    name: "Classic",
    dir: "cards-classic",
    back: "classic-red",
  },
  {
    id: "kit-modern",
    name: "Modern",
    dir: "cards-modern",
    back: "teal-hex",
  },
];

/** Our suit order, which the atlas frame indices assume. */
const SUITS = ["clubs", "diamonds", "hearts", "spades"];

/** Rank file suffix -> card value (ace low, as the frame map expects). */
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
    deck: null,
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--src") args.src = path.resolve(argv[++i]);
    else if (arg === "--out") args.out = path.resolve(argv[++i]);
    else if (arg === "--deck") args.deck = argv[++i];
    else if (arg === "--dry-run") args.dryRun = true;
    else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/build-kit-atlas.mjs [--src DIR] [--out DIR] [--deck ID] [--dry-run]",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return args;
}

/** The 55 source files in atlas frame order. */
function sourceFiles(src, deck) {
  const card = (name) => path.join(src, deck.dir, "png-250x350", `${name}.png`);

  const files = [];
  for (const suit of SUITS) {
    for (const [rank] of RANKS) files.push(card(`${suit}-${rank}`));
  }
  files.push(card("joker-1"));
  files.push(card("joker-2"));
  files.push(path.join(src, "backs", "png-250x350", `${deck.back}.png`));
  return files;
}

/**
 * Rasterise one source file to a 107x152 body and place it in a 110x156 frame.
 *
 * The kit's art fills its 250x350 canvas exactly, so this is a plain reduction
 * into the body box; the transparent frame margin is added afterwards to match
 * classic.
 */
async function buildFrame(file) {
  const body = await sharp(file)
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

async function buildDeck(src, out, deck, dryRun) {
  const files = sourceFiles(src, deck);
  const missing = files.filter((f) => !existsSync(f));
  if (missing.length > 0) {
    throw new Error(
      `Deck ${deck.id} is missing ${missing.length} file(s):\n  ` +
        missing.map((f) => path.basename(f)).join("\n  "),
    );
  }

  const rows = Math.ceil(FRAME_COUNT / COLUMNS);
  const sheetWidth = COLUMNS * FRAME_WIDTH + (COLUMNS - 1) * FRAME_SPACING;
  const sheetHeight = rows * FRAME_HEIGHT + (rows - 1) * FRAME_SPACING;
  const outFile = path.join(out, `${deck.id}@1x.png`);

  console.log(
    `${deck.id.padEnd(14)} ${files.length} frames, ${sheetWidth}x${sheetHeight}, back ${deck.back}`,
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

  const info = await sharp({
    create: {
      width: sheetWidth,
      height: sheetHeight,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite(composites)
    // Flat vector art with a small palette: quantising is visually lossless and
    // saves a lot of bytes (same reasoning as the other atlas builders).
    .png({ palette: true, quality: 90, effort: 10, compressionLevel: 9 })
    .toFile(outFile);

  console.log(
    `  -> ${path.basename(outFile)}  ${info.width}x${info.height}  ` +
      `${(info.size / 1024).toFixed(1)} KB`,
  );
}

async function main() {
  const { src, out, deck, dryRun } = parseArgs(process.argv.slice(2));

  if (!existsSync(src)) {
    throw new Error(`Source folder not found: ${src}`);
  }

  const chosen = deck ? DECKS.filter((d) => d.id === deck) : DECKS;
  if (deck && chosen.length === 0) {
    throw new Error(
      `Unknown deck "${deck}". Known: ${DECKS.map((d) => d.id).join(", ")}`,
    );
  }

  console.log(`Source: ${src}`);
  console.log(
    `Frame:  ${FRAME_WIDTH}x${FRAME_HEIGHT}, spacing ${FRAME_SPACING}`,
  );

  // Backs are built by scripts/build-backs.mjs, which covers all three packs
  // and owns the shared cropped-to-body geometry.
  for (const d of chosen) {
    await buildDeck(src, out, d, dryRun);
  }

  if (dryRun) console.log("Dry run — no files written.");
}

main().catch((err) => {
  console.error(`build-kit-atlas: ${err.message}`);
  process.exit(1);
});
