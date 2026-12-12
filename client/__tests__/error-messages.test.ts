// client/__tests__/error-messages.test.ts
//
// Phaser-free coverage of the server ERROR → player message mapping, including
// the "Džoker ne može biti tvoja posljednja karta." rejection.
import { describe, expect, it } from "@jest/globals";
import { ErrorCode, ERROR_MESSAGES } from "../../shared/constants/error-codes";
import {
  ERROR_CODE_MESSAGES,
  resolveErrorMessage,
} from "../lib/error-messages";

describe("resolveErrorMessage", () => {
  it("maps JOKER_LAST_CARD to a clear user-facing message", () => {
    expect(resolveErrorMessage({ code: ErrorCode.JOKER_LAST_CARD })).toBe(
      "Džoker ne može biti tvoja posljednja karta.",
    );
    expect(ERROR_CODE_MESSAGES[ErrorCode.JOKER_LAST_CARD]).toBe(
      ERROR_MESSAGES[ErrorCode.JOKER_LAST_CARD],
    );
  });

  it("prefers a known per-code override", () => {
    expect(resolveErrorMessage({ code: ErrorCode.NOT_YOUR_TURN })).toBe(
      ERROR_CODE_MESSAGES[ErrorCode.NOT_YOUR_TURN],
    );
  });

  it("falls back to the server-supplied message for unknown codes", () => {
    expect(
      resolveErrorMessage({ code: "SOMETHING_NEW", message: "custom text" }),
    ).toBe("custom text");
  });

  it("falls back to a generic message when nothing is available", () => {
    expect(resolveErrorMessage(null)).toBe("Greška mreže");
    expect(resolveErrorMessage({})).toBe("Greška mreže");
  });
});
