// bench/lib/stats.ts
//
// Shared measurement helpers for the load/perf harness: percentiles, a simple
// fixed-width table printer, and JSON result writing.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

export interface Summary {
  count: number;
  min: number;
  mean: number;
  p50: number;
  p90: number;
  p95: number;
  p99: number;
  max: number;
}

const round = (n: number): number => Math.round(n * 100) / 100;

/** Nearest-rank percentile over an already-sorted array. */
export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return sorted[idx];
}

export function summarize(values: number[]): Summary {
  if (values.length === 0) {
    return {
      count: 0,
      min: 0,
      mean: 0,
      p50: 0,
      p90: 0,
      p95: 0,
      p99: 0,
      max: 0,
    };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    count: sorted.length,
    min: round(sorted[0]),
    mean: round(sum / sorted.length),
    p50: round(percentile(sorted, 50)),
    p90: round(percentile(sorted, 90)),
    p95: round(percentile(sorted, 95)),
    p99: round(percentile(sorted, 99)),
    max: round(sorted[sorted.length - 1]),
  };
}

/** Render a compact table; columns are padded to their widest cell. */
export function printTable(
  headers: string[],
  rows: Array<Array<string | number>>,
): void {
  const cells = [headers, ...rows.map((r) => r.map(String))];
  const widths = headers.map((_, i) =>
    Math.max(...cells.map((row) => (row[i] ?? "").length)),
  );
  const line = (row: string[]): string =>
    row.map((cell, i) => cell.padEnd(widths[i])).join("  ");

  console.log(line(headers));
  console.log(widths.map((w) => "─".repeat(w)).join("  "));
  for (const row of rows.map((r) => r.map(String))) console.log(line(row));
}

export const RESULTS_DIR = path.resolve(import.meta.dirname, "../results");

export function writeResults(name: string, data: unknown): string {
  mkdirSync(RESULTS_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const file = path.join(RESULTS_DIR, `${stamp}-${name}.json`);
  writeFileSync(file, JSON.stringify(data, null, 2));
  return file;
}

/** Milliseconds as a short string for tables. */
export function ms(value: number): string {
  return `${round(value)}ms`;
}

/** Byte count as a short human-readable string. */
export function bytes(value: number): string {
  if (value < 1024) return `${value}B`;
  if (value < 1024 * 1024) return `${round(value / 1024)}KB`;
  return `${round(value / (1024 * 1024))}MB`;
}
