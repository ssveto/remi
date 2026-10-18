// server/src/utils/sanitize.test.ts
//
// Sanitization guards both chat and player/bot names, and sanitizeForLog guards
// the logs against injection. These are pure functions with security impact, so
// the edge cases (invisible/bidi code points, emoji, length caps, non-strings)
// are covered explicitly.
import {
  sanitizePlayerName,
  sanitizeBotName,
  sanitizeChatMessage,
  sanitizeForLog,
} from "./sanitize";
import { GAME_CONFIG } from "../../../shared/constants/game-config";

describe("sanitizePlayerName / sanitizeBotName", () => {
  test("trims and collapses internal whitespace", () => {
    expect(sanitizePlayerName("   Alice   ")).toBe("Alice");
    expect(sanitizePlayerName("Alice    Bob")).toBe("Alice Bob");
    // Newlines/tabs are Cc controls and are removed (not turned into spaces)
    // before whitespace collapsing runs.
    expect(sanitizePlayerName("Alice\n\tBob")).toBe("AliceBob");
  });

  test("strips control, bidi, and zero-width code points", () => {
    // NULL, BEL, RIGHT-TO-LEFT OVERRIDE (bidi spoof), ZERO-WIDTH SPACE
    expect(sanitizePlayerName("Ali\u0000ce")).toBe("Alice");
    expect(sanitizePlayerName("Ali\u202Ece")).toBe("Alice");
    expect(sanitizePlayerName("Ali\u200Bce")).toBe("Alice");
  });

  test("strips emoji (pictographs and flag sequences)", () => {
    expect(sanitizePlayerName("Bob😀")).toBe("Bob");
    expect(sanitizePlayerName("🇩🇪Hans")).toBe("Hans");
    expect(sanitizePlayerName("Hans 🇩🇪")).toBe("Hans");
  });

  test("normalizes to NFC so combining marks count as one code point", () => {
    // "cafe" + combining acute accents composes to "café" (4 code points).
    const decomposed = "cafe\u0301";
    expect(sanitizePlayerName(decomposed)).toBe("café");
  });

  test("returns empty string when below the minimum length after cleaning", () => {
    expect(sanitizePlayerName("")).toBe("");
    expect(sanitizePlayerName(" ")).toBe("");
    expect(sanitizePlayerName("A")).toBe(""); // min is 2
    expect(sanitizePlayerName("😀")).toBe(""); // emoji-only -> empty
    expect(sanitizePlayerName("\u200B")).toBe("");
  });

  test("caps length by code point at PLAYER_NAME_MAX_LENGTH", () => {
    const long = "a".repeat(GAME_CONFIG.PLAYER_NAME_MAX_LENGTH + 20);
    const result = sanitizePlayerName(long);
    expect(result).toHaveLength(GAME_CONFIG.PLAYER_NAME_MAX_LENGTH);
  });

  test("does not split surrogate pairs when capping", () => {
    // Astral-plane CJK ideographs (2 UTF-16 units, 1 code point each) beyond
    // the cap. Capping must happen on code points, not UTF-16 units.
    const astral = "\u{20000}".repeat(60); // 60 code points
    const result = sanitizePlayerName(astral);
    expect(Array.from(result).length).toBe(GAME_CONFIG.PLAYER_NAME_MAX_LENGTH);
    expect(result.length).toBe(GAME_CONFIG.PLAYER_NAME_MAX_LENGTH * 2);
    // No lone surrogate left dangling at the end.
    expect(/[\uD800-\uDBFF]$/.test(result)).toBe(false);
  });

  test("non-string input yields an empty string", () => {
    expect(sanitizePlayerName(null as unknown as string)).toBe("");
    expect(sanitizePlayerName(undefined as unknown as string)).toBe("");
    expect(sanitizePlayerName(42 as unknown as string)).toBe("");
  });

  test("sanitizeBotName applies the same rules", () => {
    expect(sanitizeBotName("  Bot\u202E1  ")).toBe("Bot1");
    expect(sanitizeBotName("A")).toBe("");
  });
});

describe("sanitizeChatMessage", () => {
  test("keeps normal text and trims surrounding space", () => {
    expect(sanitizeChatMessage("  hello there  ")).toBe("hello there");
  });

  test("rejects empty / whitespace-only messages", () => {
    expect(sanitizeChatMessage("")).toBe("");
    expect(sanitizeChatMessage("   ")).toBe("");
  });

  test("strips control and bidi characters and emoji", () => {
    expect(sanitizeChatMessage("hi\u0007\u202Ethere")).toBe("hithere");
    expect(sanitizeChatMessage("nice 😀")).toBe("nice");
  });

  test("caps at CHAT_MESSAGE_MAX_LENGTH", () => {
    const long = "x".repeat(GAME_CONFIG.CHAT_MESSAGE_MAX_LENGTH + 100);
    expect(sanitizeChatMessage(long)).toHaveLength(
      GAME_CONFIG.CHAT_MESSAGE_MAX_LENGTH,
    );
  });
});

describe("sanitizeForLog", () => {
  test("replaces newlines and tabs with spaces to prevent log injection", () => {
    expect(sanitizeForLog("line1\nline2")).toBe("line1 line2");
    expect(sanitizeForLog("a\r\nb\tc")).toBe("a  b c");
  });

  test("strips remaining control and format characters", () => {
    expect(sanitizeForLog("a\u0000b")).toBe("ab");
    expect(sanitizeForLog("a\u202Eb")).toBe("ab");
  });

  test("leaves ordinary text untouched and guards non-strings", () => {
    expect(sanitizeForLog("normal text")).toBe("normal text");
    expect(sanitizeForLog(null as unknown as string)).toBe("");
  });
});
