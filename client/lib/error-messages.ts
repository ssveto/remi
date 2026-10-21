// client/lib/error-messages.ts
//
// Phaser-free mapping of server error codes to player-facing messages.
// Extracted from MultiplayerHandler so the message path can be unit tested
// without importing Phaser (mirrors the existing lib/meld-selection.ts split).
import { ErrorCode, ERROR_MESSAGES } from "../../shared/constants/error-codes";

/**
 * Error codes that deserve a clearer (and partly Bosnian) message than the
 * generic shared ERROR_MESSAGES entry.
 */
export const ERROR_CODE_MESSAGES: Partial<Record<string, string>> = {
  FIRST_CYCLE:
    "Svi moraju odigrati prvi potez da bi mogao uzeti kartu sa stola",
  EMPTY_DISCARD: "Remi karta nije dostupna",
  WRONG_PHASE: "Pogrešna faza",
  NOT_YOUR_TURN: "Nije tvoj red",
  HAND_FULL: "Ruka je puna",
  HAND_TOO_SMALL: "Ne mozes uzeti tu kartu ukoliko imas samo jednu u ruci",
  EMPTY_DECK: "Nema vise karata u spilu",
  [ErrorCode.JOKER_LAST_CARD]: ERROR_MESSAGES[ErrorCode.JOKER_LAST_CARD],
  [ErrorCode.ACK_TIMEOUT]: ERROR_MESSAGES[ErrorCode.ACK_TIMEOUT],
  [ErrorCode.PROTOCOL_MISMATCH]: ERROR_MESSAGES[ErrorCode.PROTOCOL_MISMATCH],
};

/**
 * Resolve the message to show a player for a server ERROR payload.
 * Prefers the explicit per-code override, then the server-supplied message,
 * then a generic fallback.
 */
export function resolveErrorMessage(
  error: { code?: string; message?: string } | null | undefined,
): string {
  if (!error) return "Network error";
  if (error.code && ERROR_CODE_MESSAGES[error.code]) {
    return ERROR_CODE_MESSAGES[error.code]!;
  }
  return error.message || "Network error";
}
