#!/usr/bin/env node
// Precompresses the built client so the server can send Brotli/Gzip without
// paying CPU per request.
//
//   node scripts/precompress-dist.mjs [dir]
//
// Writes `<file>.br` and `<file>.gz` next to each text asset in the Vite output.
// The server serves those siblings when the client advertises support, and
// falls back to on-the-fly compression otherwise.
//
// Quality is maxed here on purpose: this runs once at build time, where ~200ms
// per file is irrelevant — unlike per-request compression, where it is not.

import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import zlib from "node:zlib";

/** Extensions worth compressing. Images/fonts/audio are already compressed. */
const COMPRESSIBLE = new Set([
  ".js",
  ".mjs",
  ".css",
  ".html",
  ".svg",
  ".json",
  ".webmanifest",
  ".txt",
  ".xml",
]);

/** Never rewrite a file if the result is not meaningfully smaller. */
const MIN_SAVING_RATIO = 0.98;

const DEFAULT_DIR = path.resolve(import.meta.dirname, "../client/dist");

async function* walk(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      yield* walk(full);
    } else if (entry.isFile()) {
      yield full;
    }
  }
}

async function main() {
  const dir = process.argv[2] ? path.resolve(process.argv[2]) : DEFAULT_DIR;

  let files = 0;
  let rawBytes = 0;
  let brBytes = 0;
  let gzBytes = 0;

  for await (const file of walk(dir)) {
    if (!COMPRESSIBLE.has(path.extname(file).toLowerCase())) continue;

    const source = await readFile(file);
    // Tiny files are not worth a second file (and often get worse).
    if (source.length < 1024) continue;

    const brotli = zlib.brotliCompressSync(source, {
      params: {
        [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
        [zlib.constants.BROTLI_PARAM_SIZE_HINT]: source.length,
      },
    });
    const gzip = zlib.gzipSync(source, { level: 9 });

    files += 1;
    rawBytes += source.length;

    if (brotli.length < source.length * MIN_SAVING_RATIO) {
      await writeFile(`${file}.br`, brotli);
      brBytes += brotli.length;
    }
    if (gzip.length < source.length * MIN_SAVING_RATIO) {
      await writeFile(`${file}.gz`, gzip);
      gzBytes += gzip.length;
    }
  }

  if (files === 0) {
    console.log(`precompress: no compressible files found in ${dir}`);
    return;
  }

  const pct = (n) => `${((n / rawBytes) * 100).toFixed(1)}%`;
  console.log(
    `precompress: ${files} files, ${rawBytes} B raw -> ` +
      `br ${brBytes} B (${pct(brBytes)}), gz ${gzBytes} B (${pct(gzBytes)})`,
  );
}

main().catch((err) => {
  console.error(`precompress: ${err.message}`);
  process.exit(1);
});
