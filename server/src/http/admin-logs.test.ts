// server/src/http/admin-logs.test.ts
//
// The log tail is the only part of the admin surface that touches the
// filesystem, so the tests concentrate on the two boundaries: which files may be
// read at all, and how much of them.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  LOG_READ_DEFAULTS,
  filterLogEntries,
  parseLogLines,
  readLogTail,
  selectLogFiles,
} from "./admin-logs";

function line(level: number, msg: string, extra: Record<string, unknown> = {}) {
  return JSON.stringify({
    level,
    time: "2026-10-21T12:00:00.000Z",
    msg,
    ...extra,
  });
}

describe("parseLogLines", () => {
  it("parses newline-delimited pino JSON", () => {
    const entries = parseLogLines(
      [line(30, "Client connected"), line(40, "Rate limit exceeded")].join(
        "\n",
      ),
    );

    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({ level: 30, levelName: "info" });
    expect(entries[1]).toMatchObject({ level: 40, levelName: "warn" });
  });

  it("skips malformed and partial lines instead of throwing", () => {
    // A rotation boundary can leave half a JSON object behind.
    const text = [
      line(30, "ok"),
      '{"level":30,"msg":"trunc',
      "",
      "not json at all",
      "[1,2,3]",
      '"a string"',
      line(50, "after the mess"),
    ].join("\n");

    const entries = parseLogLines(text);

    expect(entries.map((entry) => entry.msg)).toEqual(["ok", "after the mess"]);
  });

  it("ignores objects without a numeric level", () => {
    expect(parseLogLines('{"msg":"no level"}')).toHaveLength(0);
  });

  it("keeps unknown extra fields", () => {
    const [entry] = parseLogLines(
      line(30, "x", { roomId: "ABC123", custom: 7 }),
    );

    expect(entry).toMatchObject({ roomId: "ABC123", custom: 7 });
  });

  it("labels an unrecognised level rather than dropping the line", () => {
    const [entry] = parseLogLines('{"level":99,"msg":"odd"}');

    expect(entry.levelName).toBe("unknown");
  });
});

describe("filterLogEntries", () => {
  const entries = parseLogLines(
    [
      line(30, "Room created", { roomId: "ABC123", correlationId: "corr-1" }),
      line(40, "Rate limit exceeded", { roomId: "ZZZ999" }),
      line(50, "Unhandled HTTP error"),
      line(60, "Graceful shutdown initiated"),
    ].join("\n"),
  );

  it("filters by minimum level", () => {
    const result = filterLogEntries(entries, { level: "warn" });

    expect(result.entries.map((entry) => entry.level)).toEqual([60, 50, 40]);
  });

  it("searches the message", () => {
    const result = filterLogEntries(entries, { q: "rate limit" });

    expect(result.entries).toHaveLength(1);
    expect(result.entries[0].msg).toBe("Rate limit exceeded");
  });

  it("searches room and correlation ids", () => {
    expect(filterLogEntries(entries, { q: "abc123" }).entries).toHaveLength(1);
    expect(filterLogEntries(entries, { q: "corr-1" }).entries).toHaveLength(1);
  });

  it("returns newest first", () => {
    const result = filterLogEntries(entries, {});

    expect(result.entries[0].msg).toBe("Graceful shutdown initiated");
  });

  it("caps the result and reports truncation", () => {
    const result = filterLogEntries(entries, { limit: 2 });

    expect(result.entries).toHaveLength(2);
    expect(result.truncated).toBe(true);
  });

  it("does not report truncation when everything fits", () => {
    expect(filterLogEntries(entries, { limit: 10 }).truncated).toBe(false);
  });

  it("clamps a limit above the maximum", () => {
    // The cap protects the server, not the caller's preference.
    const many = Array.from({ length: 900 }, (_, i) =>
      line(30, `line ${i}`),
    ).flatMap((raw) => parseLogLines(raw));

    expect(filterLogEntries(many, { limit: 10_000 }).entries).toHaveLength(
      LOG_READ_DEFAULTS.maxLimit,
    );
  });

  it("treats an unknown level name as no filter", () => {
    // The route validates level names; the pure function stays permissive.
    expect(
      filterLogEntries(entries, { level: "nonsense" }).entries,
    ).toHaveLength(4);
  });

  it("returns nothing for a query that matches nothing", () => {
    expect(
      filterLogEntries(entries, { q: "zzz-no-such-thing" }).entries,
    ).toEqual([]);
  });
});

describe("selectLogFiles", () => {
  it("accepts the live file and numbered rotations", () => {
    expect(
      selectLogFiles(
        ["app.log", "app.1.log", "app.42.log", "app.log.bak", "other.log"],
        "logs/app.log",
      ),
    ).toEqual(["app.log", "app.1.log", "app.42.log"]);
  });

  it("rejects traversal, absolute paths and lookalike names", () => {
    const hostile = [
      "../../etc/passwd",
      "/etc/passwd",
      "../app.log",
      "app.log.bak",
      "app.log.old",
      "notapp.1.log",
      "app.1.json",
      "..",
      ".",
    ];

    expect(selectLogFiles(hostile, "logs/app.log")).toEqual([]);
  });

  it("derives the stem from the configured basename", () => {
    expect(
      selectLogFiles(["server.log", "server.3.log"], "var/log/server.log"),
    ).toEqual(["server.log", "server.3.log"]);
  });

  it("returns nothing when the basename has no stem", () => {
    expect(selectLogFiles(["app.log"], ".log")).toEqual([]);
  });
});

describe("readLogTail", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "remi-admin-logs-"));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const write = (name: string, content: string) => {
    fs.writeFileSync(path.join(dir, name), content, "utf8");
  };

  it("reads and filters entries from the log directory", () => {
    write(
      "app.1.log",
      [
        line(30, "Room created", { roomId: "ABC123" }),
        line(40, "Slow turn"),
      ].join("\n"),
    );

    const result = readLogTail({
      logPath: path.join(dir, "app.log"),
      level: "warn",
    });

    expect(result.entries).toHaveLength(1);
    expect(result.entries[0].msg).toBe("Slow turn");
    expect(result.files.map((file) => file.name)).toEqual(["app.1.log"]);
  });

  it("returns an empty result when the directory is missing", () => {
    const result = readLogTail({
      logPath: path.join(dir, "does-not-exist", "app.log"),
    });

    expect(result).toEqual({ entries: [], files: [], truncated: false });
  });

  it("returns an empty result when no log files exist", () => {
    const result = readLogTail({ logPath: path.join(dir, "app.log") });

    expect(result.entries).toEqual([]);
    expect(result.files).toEqual([]);
  });

  it("only reads the tail of a large file", () => {
    // 2000 lines, a 1-line window. This is what keeps a 10 MB file off the heap.
    const content = Array.from({ length: 2000 }, (_, i) =>
      line(30, `entry ${i}`),
    ).join("\n");
    write("app.log", content);

    const result = readLogTail({
      logPath: path.join(dir, "app.log"),
      limit: 5,
      maxBytesPerFile: 400,
    });

    expect(result.entries.length).toBeGreaterThan(0);
    expect(result.entries.length).toBeLessThanOrEqual(5);
    // Whatever came back is the newest data, not the start of the file.
    expect(result.entries[0].msg).toBe("entry 1999");
  });

  it("drops the partial first line of a tail window", () => {
    const content = Array.from({ length: 50 }, (_, i) =>
      line(30, `entry ${i}`),
    ).join("\n");
    write("app.log", content);

    const result = readLogTail({
      logPath: path.join(dir, "app.log"),
      limit: 100,
      maxBytesPerFile: 300,
    });

    // Every returned entry must be a complete, parsed line.
    for (const entry of result.entries) {
      expect(entry.msg).toMatch(/^entry \d+$/);
    }
  });

  it("merges the newest files in chronological order", () => {
    write("app.1.log", line(30, "older"));
    write("app.2.log", line(30, "newer"));
    // Distinct mtimes so the "newest" ordering is deterministic.
    const older = path.join(dir, "app.1.log");
    const newer = path.join(dir, "app.2.log");
    fs.utimesSync(older, new Date(1000), new Date(1000));
    fs.utimesSync(newer, new Date(2000), new Date(2000));

    const result = readLogTail({
      logPath: path.join(dir, "app.log"),
      maxFiles: 2,
    });

    // Newest first after filtering reverses the chronological read.
    expect(result.entries.map((entry) => entry.msg)).toEqual([
      "newer",
      "older",
    ]);
  });

  it("ignores files that do not match the configured basename", () => {
    write("app.log", line(30, "mine"));
    write("unrelated.log", line(30, "not mine"));

    const result = readLogTail({ logPath: path.join(dir, "app.log") });

    expect(result.entries.map((entry) => entry.msg)).toEqual(["mine"]);
    expect(result.files.map((file) => file.name)).toEqual(["app.log"]);
  });
});
