// server/src/http/admin-logs.ts
//
// Bounded tail reader for the pino log files, behind the admin panel.
//
// Two hard rules:
//
//  1. **Never read outside the log directory.** The client may ask for a level or
//     a search term, never a path. Files are chosen from the server's own
//     listing and matched against the configured basename, so `../../etc/passwd`
//     is not a rejected path — it is not a path at all.
//  2. **Never read a whole file.** pino-roll caps a file at 10 MB by default;
//     loading that into memory on every poll would be its own outage. Only the
//     newest few files and only their last N bytes are read.
import fs from "node:fs";
import path from "node:path";

/** pino's numeric levels, for display and for `minLevel` filtering. */
export const LEVEL_NAMES: Record<number, string> = {
  10: "trace",
  20: "debug",
  30: "info",
  40: "warn",
  50: "error",
  60: "fatal",
};

const NAME_LEVELS: Record<string, number> = {
  trace: 10,
  debug: 20,
  info: 30,
  warn: 40,
  error: 50,
  fatal: 60,
};

/** A parsed pino line. Unknown extra keys are preserved verbatim. */
export interface LogEntry {
  level: number;
  /** Human-readable level, e.g. "warn". "unknown" when pino did not set one. */
  levelName: string;
  time?: string;
  msg?: string;
  [key: string]: unknown;
}

export interface LogFilter {
  /** Minimum level name ("warn" keeps warn, error, fatal). */
  level?: string;
  /** Case-insensitive substring across msg, roomId and correlationId. */
  q?: string;
  /** Maximum entries to return. */
  limit?: number;
}

/** Defaults, exported so the route and the tests agree on them. */
export const LOG_READ_DEFAULTS = {
  maxBytesPerFile: 256 * 1024,
  maxFiles: 3,
  limit: 200,
  maxLimit: 500,
} as const;

/** Map a level name to its pino number, or undefined for anything unknown. */
export function levelToNumber(name: string | undefined): number | undefined {
  if (!name) return undefined;
  return NAME_LEVELS[name.trim().toLowerCase()];
}

/**
 * Parse newline-delimited JSON.
 *
 * Malformed lines are skipped rather than throwing: pino can leave a partial
 * line behind at a rotation boundary, and that must not break the whole view.
 */
export function parseLogLines(text: string): LogEntry[] {
  const entries: LogEntry[] = [];

  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;

    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      continue;
    const record = parsed as Record<string, unknown>;
    if (typeof record.level !== "number") continue;

    entries.push({
      ...record,
      level: record.level,
      levelName: LEVEL_NAMES[record.level] ?? "unknown",
      time: typeof record.time === "string" ? record.time : undefined,
      msg: typeof record.msg === "string" ? record.msg : undefined,
    });
  }

  return entries;
}

/** The fields a free-text query is matched against, besides `msg`. */
const SEARCH_FIELDS = ["roomId", "correlationId", "socketId", "playerName"];

/**
 * Filter and cap entries, newest first.
 *
 * `truncated` reports whether anything matched but was dropped by `limit`, so
 * the UI can say "showing the last N" instead of silently lying.
 */
export function filterLogEntries(
  entries: readonly LogEntry[],
  filter: LogFilter = {},
): { entries: LogEntry[]; truncated: boolean } {
  const minLevel = levelToNumber(filter.level);
  const needle = (filter.q ?? "").trim().toLowerCase();
  const limit = Math.min(
    Math.max(1, Math.floor(filter.limit ?? LOG_READ_DEFAULTS.limit)),
    LOG_READ_DEFAULTS.maxLimit,
  );

  const matched = entries.filter((entry) => {
    if (minLevel !== undefined && entry.level < minLevel) return false;
    if (!needle) return true;

    if ((entry.msg ?? "").toLowerCase().includes(needle)) return true;
    return SEARCH_FIELDS.some((field) => {
      const value = entry[field];
      return typeof value === "string" && value.toLowerCase().includes(needle);
    });
  });

  // Newest first. Entries are appended chronologically, so reversing is enough.
  const newestFirst = [...matched].reverse();

  return {
    entries: newestFirst.slice(0, limit),
    truncated: newestFirst.length > limit,
  };
}

/**
 * Which files in a log directory belong to this logger.
 *
 * pino-roll writes `<base>.<n>.log`; the base name itself is the live file. Only
 * an exact match of those two shapes is accepted, which is what makes a
 * traversal attempt fail: the input never becomes part of a path.
 */
export function selectLogFiles(
  names: readonly string[],
  baseName: string,
): string[] {
  const base = path.basename(baseName);
  const stem = base.replace(/\.log$/i, "");
  if (!stem) return [];

  const escaped = stem.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`^(?:${escaped}(?:\\.\\d+)?\\.log)$`, "i");

  return names.filter((name) => pattern.test(name));
}

/** Read at most the last `maxBytes` of a file. Returns "" when unreadable. */
function readTail(filePath: string, maxBytes: number): string {
  let fd: number | undefined;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size === 0) return "";

    const start = Math.max(0, stat.size - maxBytes);
    const length = stat.size - start;
    const buffer = Buffer.alloc(length);

    fd = fs.openSync(filePath, "r");
    fs.readSync(fd, buffer, 0, length, start);

    const text = buffer.toString("utf8");
    // A partial first line is expected when the window starts mid-file; drop it
    // so a truncated JSON object is not mistaken for a corrupt one.
    return start > 0 ? text.slice(text.indexOf("\n") + 1 || 0) : text;
  } catch {
    return "";
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        /* nothing useful to do */
      }
    }
  }
}

export interface LogReadResult {
  entries: LogEntry[];
  /** Rotation files that were considered, newest first. */
  files: Array<{ name: string; size: number; modified: number }>;
  truncated: boolean;
}

/**
 * Read the tail of the newest log files and return filtered entries.
 *
 * `logPath` is the configured file (`logs/app.log`), used only to locate the
 * directory and derive the basename. Nothing the caller passes ends up in a
 * filesystem path.
 */
export function readLogTail(
  options: {
    logPath: string;
    limit?: number;
    level?: string;
    q?: string;
    maxBytesPerFile?: number;
    maxFiles?: number;
  } = { logPath: "" },
): LogReadResult {
  const { logPath } = options;
  const dir = path.dirname(logPath);
  const baseName = path.basename(logPath);

  let names: string[] = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return { entries: [], files: [], truncated: false };
  }

  const maxBytes = options.maxBytesPerFile ?? LOG_READ_DEFAULTS.maxBytesPerFile;
  const maxFiles = options.maxFiles ?? LOG_READ_DEFAULTS.maxFiles;

  const candidates = selectLogFiles(names, baseName)
    .map((name) => {
      const filePath = path.join(dir, name);
      try {
        const stat = fs.statSync(filePath);
        return { name, filePath, size: stat.size, modified: stat.mtimeMs };
      } catch {
        return null;
      }
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
    .sort((a, b) => b.modified - a.modified);

  // Newest first, but read oldest-first so the reconstructed order stays
  // chronological before `filterLogEntries` reverses it.
  const chosen = candidates.slice(0, maxFiles).reverse();

  const entries: LogEntry[] = [];
  for (const file of chosen) {
    entries.push(...parseLogLines(readTail(file.filePath, maxBytes)));
  }

  const filtered = filterLogEntries(entries, {
    level: options.level,
    q: options.q,
    limit: options.limit,
  });

  return {
    entries: filtered.entries,
    files: candidates.slice(0, maxFiles).map(({ name, size, modified }) => ({
      name,
      size,
      modified,
    })),
    truncated: filtered.truncated,
  };
}
