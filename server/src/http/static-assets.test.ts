// server/src/http/static-assets.test.ts
//
// Regression coverage for precompressed asset serving. The ETag matters: these
// responses bypass `express.static`, so without one on this path `index.html`
// (Cache-Control: no-cache) can never return 304 and is re-downloaded in full.
import express from "express";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import type { Server } from "node:http";
import {
  pickEncoding,
  servePrecompressed,
  setClientCacheHeaders,
} from "./static-assets";

describe("pickEncoding", () => {
  it("prefers brotli when both are accepted", () => {
    expect(pickEncoding("gzip, deflate, br")).toBe("br");
    expect(pickEncoding("gzip, br")).toBe("br");
  });

  it("falls back to gzip", () => {
    expect(pickEncoding("gzip, deflate")).toBe("gzip");
  });

  it("honours q=0 refusals", () => {
    expect(pickEncoding("br;q=0, gzip")).toBe("gzip");
  });

  it("returns null when nothing usable is accepted", () => {
    expect(pickEncoding(undefined)).toBeNull();
    expect(pickEncoding("identity")).toBeNull();
    expect(pickEncoding("br;q=0")).toBeNull();
  });
});

describe("setClientCacheHeaders", () => {
  const headers = (filePath: string): Record<string, string> => {
    const set: Record<string, string> = {};
    setClientCacheHeaders(
      {
        setHeader: (name: string, value: string) => {
          set[name] = value;
        },
      } as never,
      filePath,
    );
    return set;
  };

  it("marks hashed build output immutable", () => {
    expect(
      headers(path.join("/x", "build", "a.js"))["Cache-Control"],
    ).toContain("immutable");
  });

  it("revalidates unhashed assets and disables caching on shell/manifest/sw", () => {
    expect(
      headers(path.join("/x", "assets", "a.png"))["Cache-Control"],
    ).toContain("must-revalidate");
    expect(headers(path.join("/x", "index.html"))["Cache-Control"]).toBe(
      "no-cache",
    );
    expect(headers(path.join("/x", "sw.js"))["Cache-Control"]).toBe("no-cache");
    expect(headers(path.join("/x", "manifest.json"))["Cache-Control"]).toBe(
      "no-cache",
    );
  });
});

describe("servePrecompressed", () => {
  let dir: string;
  let server: Server;
  let base: string;
  const SOURCE = "console.log('hello');";

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "remi-static-"));
    fs.writeFileSync(path.join(dir, "app.js"), SOURCE);
    // Real compressed bytes: the client (undici/supertest) will decompress.
    fs.writeFileSync(
      path.join(dir, "app.js.br"),
      zlib.brotliCompressSync(Buffer.from(SOURCE)),
    );
    fs.writeFileSync(
      path.join(dir, "app.js.gz"),
      zlib.gzipSync(Buffer.from(SOURCE)),
    );
    fs.writeFileSync(path.join(dir, "image.png"), Buffer.from([0x89, 0x50]));

    const app = express();
    app.use(servePrecompressed(dir));
    app.use(express.static(dir));

    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => resolve());
    });
    const address = server.address();
    if (typeof address === "string" || address === null) {
      throw new Error("no port");
    }
    base = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("serves the brotli sibling with the right content type", async () => {
    const res = await fetch(`${base}/app.js`, {
      headers: { "Accept-Encoding": "br" },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-encoding")).toBe("br");
    expect(res.headers.get("content-type")).toContain("javascript");
    expect(await res.text()).toBe(SOURCE);
  });

  it("serves the gzip sibling when brotli is refused", async () => {
    const res = await fetch(`${base}/app.js`, {
      headers: { "Accept-Encoding": "gzip" },
    });
    expect(res.headers.get("content-encoding")).toBe("gzip");
    expect(await res.text()).toBe(SOURCE);
  });

  it("emits an ETag and answers If-None-Match with 304", async () => {
    const first = await fetch(`${base}/app.js`, {
      headers: { "Accept-Encoding": "br" },
    });
    const etag = first.headers.get("etag");
    expect(etag).toBeTruthy();
    await first.arrayBuffer();

    const second = await fetch(`${base}/app.js`, {
      headers: { "Accept-Encoding": "br", "If-None-Match": etag! },
    });
    expect(second.status).toBe(304);
    expect((await second.arrayBuffer()).byteLength).toBe(0);
  });

  it("leaves non-compressible assets to express.static", async () => {
    const res = await fetch(`${base}/image.png`, {
      headers: { "Accept-Encoding": "br" },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-encoding")).toBeNull();
  });
});
