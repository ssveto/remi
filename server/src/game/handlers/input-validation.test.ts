import { describe, expect, it } from "@jest/globals";
import { hasDuplicateName, isValidRoomId } from "./input-validation";

describe("input validation", () => {
  describe("isValidRoomId", () => {
    it("accepts non-empty strings up to 50 characters", () => {
      expect(isValidRoomId("ABC123")).toBe(true);
      expect(isValidRoomId("x".repeat(50))).toBe(true);
    });

    it("rejects empty, over-long and non-string values", () => {
      expect(isValidRoomId("")).toBe(false);
      expect(isValidRoomId("x".repeat(51))).toBe(false);
      expect(isValidRoomId(undefined)).toBe(false);
      expect(isValidRoomId(42)).toBe(false);
    });
  });

  describe("hasDuplicateName", () => {
    const room = {
      players: [
        { id: "p1", name: "Alice" },
        { id: "p2", name: "Bob" },
      ],
    } as never;

    it("matches case-insensitively", () => {
      expect(hasDuplicateName(room, "alice", "p3")).toBe(true);
    });

    it("ignores the excluded player", () => {
      expect(hasDuplicateName(room, "Alice", "p1")).toBe(false);
    });

    it("returns false for an unknown room", () => {
      expect(hasDuplicateName(undefined, "Alice", "p1")).toBe(false);
    });

    it("returns false when the name is free", () => {
      expect(hasDuplicateName(room, "Carol", "p3")).toBe(false);
    });
  });
});
