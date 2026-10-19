// bench/load-http.ts
//
// HTTP tier: how much does the client download, how long does it take, and do
// the caching/compression rules actually work?
//
//   npm run bench:load:http            # against http://127.0.0.1:3000
//   LOAD_URL=http://host:3000 npm run bench:load:http
//
// Measures, in order:
//   1. cold load  — every critical-path asset, serially
//   2. warm reload — conditional requests must return 304 with no body
//   3. throughput — concurrency 1 / 10 / 50 on the largest bundle
import { readFileSync } from "node:fs";
import http from "node:http";
import { summarize, printTable, writeResults, ms, bytes } from "./lib/stats";

const BASE = (process.env.LOAD_URL ?? "http://127.0.0.1:3000").replace(
  /\/$/,
  "",
);
const CONCURRENCY = (process.env.LOAD_CONCURRENCY ?? "1,10,50")
  .split(",")
  .map((v) => Number(v.trim()))
  .filter((v) => Number.isFinite(v) && v > 0);

interface AssetResult {
  url: string;
  status: number;
  encoding: string;
  contentType: string;
  /** Bytes on the wire, i.e. what the client actually downloads. */
  wireBytes: number;
  /** Decoded size, for reference. */
  decodedBytes: number;
  totalMs: number;
  etag?: string;
}

/** Ask for Brotli first, exactly like a browser would. */
const REQUEST_HEADERS: Record<string, string> = {
  "Accept-Encoding": "br, gzip",
};

async function timedFetch(url: string, headers: Record<string, string> = {}) {
  const started = performance.now();
  const res = await fetch(url, {
    headers: { ...REQUEST_HEADERS, ...headers },
    redirect: "follow",
  });
  const body = await res.arrayBuffer();
  const totalMs = performance.now() - started;
  // `body` is decompressed; the wire size is what the client actually transfers.
  const wireSize = Number(res.headers.get("content-length")) || body.byteLength;
  return { res, body, totalMs, wireSize };
}

/** Discover the assets the page actually requests. */
function discoverAssets(html: string): string[] {
  const urls = new Set<string>();
  const patterns = [/<script[^>]+src="([^"]+)"/g, /<link[^>]+href="([^"]+)"/g];
  for (const re of patterns) {
    for (const match of html.matchAll(re)) {
      const url = match[1];
      if (!url || url.startsWith("data:") || url.startsWith("http")) continue;
      urls.add(url.startsWith("/") ? url : `/${url}`);
    }
  }
  return [...urls].sort();
}

async function coldLoad(): Promise<AssetResult[]> {
  const index = await timedFetch(`${BASE}/`);
  const html = new TextDecoder().decode(index.body);

  const results: AssetResult[] = [
    {
      url: "/",
      status: index.res.status,
      encoding: index.res.headers.get("content-encoding") ?? "identity",
      contentType: index.res.headers.get("content-type") ?? "",
      wireBytes: index.wireSize,
      decodedBytes: index.body.byteLength,
      totalMs: index.totalMs,
      etag: index.res.headers.get("etag") ?? undefined,
    },
  ];

  for (const assetUrl of discoverAssets(html)) {
    const { res, body, totalMs, wireSize } = await timedFetch(
      `${BASE}${assetUrl}`,
    );
    results.push({
      url: assetUrl,
      status: res.status,
      encoding: res.headers.get("content-encoding") ?? "identity",
      contentType: res.headers.get("content-type") ?? "",
      wireBytes: wireSize,
      decodedBytes: body.byteLength,
      totalMs,
      etag: res.headers.get("etag") ?? undefined,
    });
  }
  return results;
}

/**
 * Raw HTTP GET.
 *
 * `fetch` cannot be used for revalidation measurements: undici transparently
 * resolves a 304 into a 200 with a body, so a correct `304` looks like a
 * cache miss. node:http reports the real status line.
 */
function rawGet(
  url: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; bytes: number; etag?: string }> {
  return new Promise((resolve, reject) => {
    const request = http.request(
      `${BASE}${url}`,
      { headers: { ...REQUEST_HEADERS, ...headers } },
      (res) => {
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
        });
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            bytes: size,
            etag: res.headers.etag,
          }),
        );
      },
    );
    request.on("error", reject);
    request.end();
  });
}

async function warmReload(cold: AssetResult[]): Promise<{
  results: Array<{ url: string; status: number; bytes: number }>;
  totalBytes: number;
}> {
  const results = [];
  let totalBytes = 0;
  for (const asset of cold) {
    const headers: Record<string, string> = {};
    if (asset.etag) headers["If-None-Match"] = asset.etag;
    const res = await rawGet(asset.url, headers);
    totalBytes += res.bytes;
    results.push({ url: asset.url, status: res.status, bytes: res.bytes });
  }
  return { results, totalBytes };
}

async function throughput(url: string, concurrency: number, durationMs = 3000) {
  const latencies: number[] = [];
  let requests = 0;
  const deadline = performance.now() + durationMs;

  const worker = async (): Promise<void> => {
    while (performance.now() < deadline) {
      const started = performance.now();
      const res = await fetch(`${BASE}${url}`, { headers: REQUEST_HEADERS });
      await res.arrayBuffer();
      latencies.push(performance.now() - started);
      requests += 1;
    }
  };

  const started = performance.now();
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  const elapsed = performance.now() - started;

  return {
    concurrency,
    requests,
    reqPerSec: requests / (elapsed / 1000),
    latency: summarize(latencies),
  };
}

async function main(): Promise<void> {
  console.log(`\nHTTP load test → ${BASE}\n`);

  const cold = await coldLoad();
  const totalBytes = cold.reduce((acc, r) => acc + r.wireBytes, 0);
  const totalMs = cold.reduce((acc, r) => acc + r.totalMs, 0);

  printTable(
    ["asset", "status", "encoding", "wire", "time"],
    cold.map((r) => [
      r.url.length > 42 ? `${r.url.slice(0, 39)}...` : r.url,
      r.status,
      r.encoding,
      bytes(r.wireBytes),
      ms(r.totalMs),
    ]),
  );
  console.log(
    `\nCold load: ${cold.length} requests, ${bytes(totalBytes)} on the wire, ${ms(totalMs)} serial`,
  );

  // --- correctness assertions -------------------------------------------------
  const problems: string[] = [];
  for (const r of cold) {
    const isText = /javascript|text\/html|text\/css|json/.test(r.contentType);
    const isImageOrFont = /image\/|font\//.test(r.contentType);
    if (isText && r.encoding === "identity" && r.wireBytes > 2048) {
      problems.push(`${r.url} is ${bytes(r.wireBytes)} and was not compressed`);
    }
    if (isImageOrFont && r.encoding !== "identity") {
      problems.push(`${r.url} (${r.contentType}) was needlessly re-compressed`);
    }
    // Revalidation is impossible without a validator.
    if (!r.etag) {
      problems.push(`${r.url} has no ETag — it can never return 304`);
    }
  }

  const warm = await warmReload(cold);
  const notRevalidated = warm.results.filter((r) => r.status !== 304);
  if (notRevalidated.length > 0) {
    problems.push(
      `${notRevalidated.length} asset(s) did not return 304 on revalidation: ` +
        notRevalidated.map((r) => r.url).join(", "),
    );
  }
  console.log(
    `Warm reload: ${warm.results.length} requests, ${bytes(warm.totalBytes)} downloaded ` +
      `(${warm.results.filter((r) => r.status === 304).length} × 304)`,
  );

  // --- throughput -------------------------------------------------------------
  const largest = [...cold].sort((a, b) => b.wireBytes - a.wireBytes)[0];
  const throughputResults = [];
  if (largest) {
    console.log("");
    for (const c of CONCURRENCY) {
      const result = await throughput(largest.url, c);
      throughputResults.push(result);
      console.log(
        `Throughput @${String(c).padStart(2)}: ${result.reqPerSec.toFixed(0)} req/s  ` +
          `p50 ${ms(result.latency.p50)}  p95 ${ms(result.latency.p95)}  ` +
          `p99 ${ms(result.latency.p99)}  (${largest.url})`,
      );
    }
  }

  const file = writeResults("http", {
    base: BASE,
    cold,
    warm,
    throughput: throughputResults,
    problems,
    hostLoad1m: Number(readFileSync("/proc/loadavg", "utf8").split(" ")[0]),
  });

  if (problems.length > 0) {
    console.log("\nProblems found:");
    for (const problem of problems) console.log(`  ✗ ${problem}`);
  } else {
    console.log("\nNo cache/compression problems found.");
  }
  console.log(`\nResults written to ${file}\n`);

  if (problems.length > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
