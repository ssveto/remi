// server/src/http/static-assets.ts
//
// Static-asset serving for the built client: cache policy, precompressed
// (.br/.gz) negotiation and the image-type sniffer used by avatar upload.
import type { RequestHandler, Response } from "express";
import fs from "node:fs";
import path from "node:path";

export type AvatarImageType = "jpeg" | "png" | "webp";

export function detectImageType(buf: Buffer): AvatarImageType | null {
  if (buf.length < 12) return null;
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpeg";
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  )
    return "png";
  // WebP: "RIFF....WEBP"
  if (
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  )
    return "webp";
  return null;
}

/** Text assets that `scripts/precompress-dist.mjs` writes .br/.gz for. */
const PRECOMPRESSIBLE_EXTS = new Set([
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

const NO_CACHE_FILES = new Set(["index.html", "sw.js", "manifest.json"]);

/**
 * Cache policy for the built client.
 *
 * `/build/*` filenames are content-hashed by Vite, so they can be immutable.
 * `index.html`, `sw.js`, and `manifest.json` must not be cached stale, and
 * everything else (public/ images, fonts, audio) keeps a fixed path and
 * revalidates — a cheap 304 rather than a stale asset.
 */
export function setClientCacheHeaders(res: Response, filePath: string): void {
  if (filePath.includes(`${path.sep}build${path.sep}`)) {
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
  } else if (NO_CACHE_FILES.has(path.basename(filePath))) {
    res.setHeader("Cache-Control", "no-cache");
  } else {
    res.setHeader("Cache-Control", "public, max-age=86400, must-revalidate");
  }
}

/** Parse Accept-Encoding, honouring q=0 refusals. Brotli wins over gzip. */
export function pickEncoding(header: string | undefined): "br" | "gzip" | null {
  if (!header) return null;

  const accepted = header.split(",").map((part) => {
    const [token, ...params] = part.trim().split(";");
    let q = 1;
    for (const param of params) {
      const match = /^\s*q=([0-9.]+)\s*$/i.exec(param);
      if (match) q = Number(match[1]);
    }
    return { token: token.trim().toLowerCase(), q };
  });

  const allows = (name: string): boolean =>
    accepted.some((a) => (a.token === name || a.token === "*") && a.q > 0);

  if (allows("br")) return "br";
  if (allows("gzip")) return "gzip";
  return null;
}

/**
 * Serve `<asset>.br` / `<asset>.gz` when the client accepts them. Falls through
 * to `express.static` (and thus on-the-fly `compression`) when no precompressed
 * sibling exists, e.g. in `vite dev` or for a stale build.
 */
export function servePrecompressed(root: string): RequestHandler {
  return (req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      next();
      return;
    }

    const encoding = pickEncoding(req.headers["accept-encoding"]);
    if (!encoding) {
      next();
      return;
    }

    let pathname: string;
    try {
      pathname = decodeURIComponent(
        new URL(req.url, "http://localhost").pathname,
      );
    } catch {
      next();
      return;
    }
    if (pathname.endsWith("/")) pathname += "index.html";

    const filePath = path.join(root, pathname);
    // Never serve outside the client root.
    if (!filePath.startsWith(root + path.sep)) {
      next();
      return;
    }
    if (!PRECOMPRESSIBLE_EXTS.has(path.extname(filePath).toLowerCase())) {
      next();
      return;
    }

    const compressedPath = `${filePath}.${encoding === "br" ? "br" : "gz"}`;
    let size: number;
    let etag: string;
    try {
      const compressedStat = fs.statSync(compressedPath);
      if (!compressedStat.isFile()) {
        next();
        return;
      }
      size = compressedStat.size;

      // ETag derived from the UNCOMPRESSED file, using the same weak form
      // express/`send` produces. Without this, revalidation is impossible on
      // this path: `index.html` is `no-cache` and therefore re-downloaded in
      // full on every visit instead of returning 304.
      const stat = fs.statSync(filePath);
      etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
    } catch {
      next();
      return;
    }

    setClientCacheHeaders(res, filePath);
    // Resolve the type from the *uncompressed* extension: `res.type` treats any
    // string containing "/" as a literal MIME type, and an absolute path does.
    res.type(path.extname(filePath));
    res.setHeader("ETag", etag);
    // Append rather than replace: CORS may already have added `Origin`.
    const vary = res.getHeader("Vary");
    res.setHeader(
      "Vary",
      vary ? `${String(vary)}, Accept-Encoding` : "Accept-Encoding",
    );

    // Conditional request: same resource, still fresh.
    const ifNoneMatch = req.headers["if-none-match"];
    if (ifNoneMatch) {
      const candidates = String(ifNoneMatch)
        .split(",")
        .map((value) => value.trim());
      if (
        candidates.includes("*") ||
        candidates.some((value) => value === etag || value === etag.slice(2))
      ) {
        res.status(304).end();
        return;
      }
    }

    res.setHeader("Content-Encoding", encoding);
    res.setHeader("Content-Length", size);

    if (req.method === "HEAD") {
      res.end();
      return;
    }
    fs.createReadStream(compressedPath).pipe(res);
  };
}
