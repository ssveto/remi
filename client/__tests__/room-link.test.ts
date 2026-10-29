// client/__tests__/room-link.test.ts
//
// Shareable invites. The parser decides whether a link does anything at all, so
// it is deliberately strict: a malformed code must not reach the server, and a
// stray `?room=` from an older link must not throw during boot.
import { describe, expect, it } from "@jest/globals";
import { GAME_CONFIG } from "@shared/index";
import {
  ROOM_PARAM,
  buildRoomLink,
  parseRoomCode,
  roomCodeFromSearch,
  roomInviteText,
  stripRoomParam,
} from "../lib/room-link";

const LEN = GAME_CONFIG.ROOM_CODE_LENGTH;

describe("parseRoomCode", () => {
  it("accepts a well-formed code", () => {
    expect(parseRoomCode("ABC123")).toBe("ABC123");
  });

  it("normalises case and surrounding whitespace", () => {
    // Links get retyped and forwarded; the server only knows uppercase.
    expect(parseRoomCode("  abc123 ")).toBe("ABC123");
  });

  it("rejects the wrong length", () => {
    expect(parseRoomCode("ABC12")).toBeNull();
    expect(parseRoomCode("ABC1234")).toBeNull();
  });

  it("rejects characters that cannot be in a code", () => {
    expect(parseRoomCode("ABC-12")).toBeNull();
    expect(parseRoomCode("ABC 12")).toBeNull();
    expect(parseRoomCode("ABC/12")).toBeNull();
    expect(parseRoomCode("../../x")).toBeNull();
  });

  it("rejects nothing at all", () => {
    expect(parseRoomCode(null)).toBeNull();
    expect(parseRoomCode(undefined)).toBeNull();
    expect(parseRoomCode("")).toBeNull();
    expect(parseRoomCode("   ")).toBeNull();
  });

  it("agrees with the configured code length", () => {
    expect(parseRoomCode("A".repeat(LEN))).toBe("A".repeat(LEN));
    expect(parseRoomCode("A".repeat(LEN - 1))).toBeNull();
  });
});

describe("roomCodeFromSearch", () => {
  it("reads the code from a query string", () => {
    expect(roomCodeFromSearch(`?${ROOM_PARAM}=abc123`)).toBe("ABC123");
  });

  it("ignores other parameters", () => {
    expect(roomCodeFromSearch("?utm=x&room=abc123&y=2")).toBe("ABC123");
  });

  it("tolerates a missing leading question mark", () => {
    expect(roomCodeFromSearch("room=abc123")).toBe("ABC123");
  });

  it("returns null when there is no room parameter", () => {
    expect(roomCodeFromSearch("")).toBeNull();
    expect(roomCodeFromSearch("?utm=x")).toBeNull();
  });

  it("returns null for a malformed value rather than throwing", () => {
    // `%` on its own makes URLSearchParams tolerate it, but the code is invalid.
    expect(roomCodeFromSearch("?room=%25%25%25")).toBeNull();
  });
});

describe("buildRoomLink", () => {
  it("builds a link on the given origin", () => {
    expect(buildRoomLink("https://remi.ba", "abc123")).toBe(
      "https://remi.ba/?room=ABC123",
    );
  });

  it("tolerates a trailing slash on the origin", () => {
    expect(buildRoomLink("https://remi.ba/", "ABC123")).toBe(
      "https://remi.ba/?room=ABC123",
    );
  });

  it("round-trips through the parser", () => {
    const link = buildRoomLink("https://remi.ba", "xy9z42");
    const code = roomCodeFromSearch(new URL(link).search);
    expect(code).toBe("XY9Z42");
  });
});

describe("roomInviteText", () => {
  it("names the game and includes the code", () => {
    const text = roomInviteText("ABC123");
    expect(text).toContain("Remi");
    expect(text).toContain("ABC123");
  });
});

describe("stripRoomParam", () => {
  it("removes only the room parameter", () => {
    expect(stripRoomParam("https://remi.ba/?room=ABC123&utm=x")).toBe(
      "/?utm=x",
    );
  });

  it("leaves a bare path clean", () => {
    expect(stripRoomParam("https://remi.ba/?room=ABC123")).toBe("/");
  });

  it("preserves a hash", () => {
    // The OAuth callback writes the access token to the hash; stripping the
    // invite must not drop it.
    expect(stripRoomParam("https://remi.ba/?room=ABC123#accessToken=t")).toBe(
      "/#accessToken=t",
    );
  });

  it("returns the input unchanged when it cannot be parsed", () => {
    expect(stripRoomParam("not a url")).toBe("not a url");
  });
});
