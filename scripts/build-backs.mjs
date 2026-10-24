#!/usr/bin/env node
// Builds every card back as a standalone 110x156 image.
//
//   node scripts/build-backs.mjs [--src DIR] [--out DIR] [--dry-run]
//
// Backs are a separate axis from the deck: any back combines with any deck's
// faces, so they are their own textures rather than a frame inside a deck atlas.
//
// Three purchased packs contribute backs, each with its own source geometry:
//
//   playing-cards-kit/backs/png-250x350/*.png   8 backs, art fills the canvas
//   Cooked_Card_Deck/<theme>/SVG/backs/*.svg    2 per vector theme (10)
//   Cooked_Card_Deck/Pixel/PNG_native/backs/*   2 (native pixel grid)
//   Hand Drawn Cards/*.png                      2
//
// All of them are normalised to the same frame: a 107x152 card body at (3,4)
// inside a 110x156 image. That inset is what every deck atlas already carries,
// so a back lines up with the faces around it regardless of which pack it came
// from.

import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import sharp from "sharp";

const HOME = process.env.HOME ?? "";
const DEFAULT_OUT = path.resolve(
  import.meta.dirname,
  "../public/assets/images",
);

/** Frame and body geometry, matching the deck atlases. */
const FRAME_WIDTH = 110;
const FRAME_HEIGHT = 156;
const BODY = { left: 3, top: 4, width: 107, height: 152 };

/**
 * Where each back comes from.
 *
 * The card body is found from each file's own alpha bounding box rather than a
 * hardcoded rectangle: the packs disagree on their margins, and several have a
 * 1-2px transparent edge inside the visible art. Measuring each one keeps every
 * back the same size on screen; a fixed crop left some 2px smaller.
 */
const SOURCES = [
  // --- Playing Cards Kit: eight backs, full-bleed 250x350 ---------------
  ...[
    "classic-red",
    "classic-blue",
    "green-rosette",
    "purple-stars",
    "teal-hex",
    "orange-sunburst",
    "fantasy-crest",
    "black-gold-deco",
  ].map((id) => ({
    id,
    name: titleCase(id),
    pack: "Playing Cards Kit",
    file: path.join(
      HOME,
      "Downloads/playing-cards-kit/backs/png-250x350",
      `${id}.png`,
    ),
    kernel: "lanczos3",
  })),

  // --- Cooked Card Deck: two backs per theme ----------------------------
  ...["Soft_Glass", "Cozy_Chunky", "Clean_Paper", "Flat_Night"].flatMap(
    (theme) =>
      ["back_1", "back_2"].map((file) => ({
        id: `cooked-${slug(theme)}-${file.slice(-1)}`,
        name: `${titleCase(theme)} ${file.slice(-1)}`,
        pack: "Cooked Card Deck",
        file: path.join(
          HOME,
          `Downloads/Cooked_Card_Deck/${theme}/SVG/backs/${file}.svg`,
        ),
        render: { width: 176, height: 240 },
        kernel: "lanczos3",
      })),
  ),

  // The pixel theme's backs are drawn on its own 40x56 grid.
  ...["back_1", "back_2"].map((file) => ({
    id: `cooked-pixel-${file.slice(-1)}`,
    name: `Pixel ${file.slice(-1)}`,
    pack: "Cooked Card Deck",
    file: path.join(
      HOME,
      `Downloads/Cooked_Card_Deck/Pixel/PNG_native/backs/${file}.png`,
    ),
    kernel: "nearest",
  })),

  // --- Hand Drawn Cards: two backs --------------------------------------
  ...[
    ["Back Red", "handdrawn-red", "Hand Drawn Red"],
    ["Back Blue", "handdrawn-blue", "Hand Drawn Blue"],
  ].map(([file, id, name]) => ({
    id,
    name,
    pack: "Hand Drawn Cards",
    file: path.join(HOME, `Downloads/Hand Drawn Cards/${file}.png`),
    kernel: "lanczos3",
  })),
];

function slug(value) {
  return value.toLowerCase().replace(/_/g, "-");
}

function titleCase(value) {
  return value.replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function parseArgs(argv) {
  const args = { out: DEFAULT_OUT, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--out") args.out = path.resolve(argv[++i]);
    else if (arg === "--dry-run") args.dryRun = true;
    else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/build-backs.mjs [--out DIR] [--dry-run]",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return args;
}

/**
 * Bounding box of the visible (non-transparent) pixels.
 *
 * Every pack ships its back with a different margin, and the vector ones carry
 * an extra 1-2px transparent edge inside the artwork. Measuring each file is the
 * only way to land all of them on the same drawn size.
 */
async function alphaBounds(buffer) {
  const { data, info } = await sharp(buffer)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3] > 16) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) throw new Error("back has no opaque pixels");
  return {
    left: minX,
    top: minY,
    width: maxX - minX + 1,
    height: maxY - minY + 1,
  };
}

/** Rasterise one back into the shared 110x156 frame with a 107x152 body. */
async function buildBack(source) {
  let pipeline = sharp(source.file);

  // Vector sources are rendered at their authored size first, so the measured
  // crop applies to real pixels rather than to the SVG's own units.
  if (source.file.endsWith(".svg")) {
    const size = source.render ?? { width: 176, height: 240 };
    pipeline = sharp(
      await pipeline
        .resize(size.width, size.height, { fit: "fill" })
        .png()
        .toBuffer(),
    );
  }

  const rendered = await pipeline.png().toBuffer();
  const box = await alphaBounds(rendered);

  const body = await sharp(rendered)
    .extract(box)
    .resize(BODY.width, BODY.height, { kernel: source.kernel, fit: "fill" })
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
    .png({ palette: true, quality: 90, effort: 10, compressionLevel: 9 })
    .toBuffer();
}

async function main() {
  const { out, dryRun } = parseArgs(process.argv.slice(2));

  const missing = SOURCES.filter((s) => !existsSync(s.file));
  if (missing.length > 0) {
    throw new Error(
      `Missing ${missing.length} source file(s):\n  ` +
        missing.map((s) => s.file).join("\n  "),
    );
  }

  console.log(`${SOURCES.length} backs from 3 packs -> ${out}`);

  for (const source of SOURCES) {
    if (dryRun) {
      console.log(`  back-${source.id}  (${source.pack})`);
      continue;
    }
    mkdirSync(out, { recursive: true });
    const png = await buildBack(source);
    const file = path.join(out, `back-${source.id}@1x.png`);
    await sharp(png).toFile(file);
    console.log(
      `  back-${source.id.padEnd(22)} ${(png.length / 1024).toFixed(1)} KB`,
    );
  }

  if (dryRun) console.log("Dry run — no files written.");
}

main().catch((err) => {
  console.error(`build-backs: ${err.message}`);
  process.exit(1);
});
