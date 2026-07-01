import { GAME_CONFIG } from "../../../shared/constants/game-config";

// Strip: control (Cc), format/bidi/zero-width/ZWJ/variation-selectors (Cf),
// private-use (Co), surrogate (Cs). These enable spoofing & layout breakage.
const STRIP_REGEX = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}]/gu;
// Strip emoji: extended pictographic + regional indicators (flag emoji).
const EMOJI_REGEX = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}]/gu;

function sanitizeDisplayText(input: string, minLen: number, maxLen: number): string {
  if (typeof input !== "string") return "";
  // 1. NFC: fold combining sequences into precomposed form (e + U+0301 -> é)
  let text = input.normalize("NFC");
  // 2. Strip dangerous invisible / control code points
  text = text.replace(STRIP_REGEX, "");
  // 3. Strip emoji
  text = text.replace(EMOJI_REGEX, "");
  // 4. Collapse whitespace runs to a single space, trim ends
  text = text.replace(/\s+/g, " ").trim();
  // 5. Cap by code point (Array.from splits on code points, not UTF-16 units)
  const chars = Array.from(text);
  if (chars.length > maxLen) text = chars.slice(0, maxLen).join("");
  // 6. Reject if too short after sanitization
  if (Array.from(text).length < minLen) return "";
  return text;
}

export function sanitizePlayerName(input: string): string {
  return sanitizeDisplayText(
    input,
    GAME_CONFIG.PLAYER_NAME_MIN_LENGTH,
    GAME_CONFIG.PLAYER_NAME_MAX_LENGTH,
  );
}

export function sanitizeBotName(input: string): string {
  return sanitizeDisplayText(
    input,
    GAME_CONFIG.PLAYER_NAME_MIN_LENGTH,
    GAME_CONFIG.PLAYER_NAME_MAX_LENGTH,
  );
}

export function sanitizeChatMessage(input: string): string {
  return sanitizeDisplayText(input, 1, GAME_CONFIG.CHAT_MESSAGE_MAX_LENGTH);
}

// For logs: strip newlines + control/format chars to prevent log injection.
export function sanitizeForLog(input: string): string {
  if (typeof input !== "string") return "";
  return input
    .replace(/[\r\n\t]/g, " ")
    .replace(/[\p{Cc}\p{Cf}]/gu, "");
}
