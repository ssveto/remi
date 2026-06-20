import * as he from "he";

const MAX_NAME_LENGTH = 30;
const MAX_CHAT_LENGTH = 500;

export function sanitizeDisplayText(input: string, maxLength: number): string {
  if (typeof input !== "string") return "";
  return he
    .encode(input.trim(), { useNamedReferences: false })
    .slice(0, maxLength)
    .trim();
}

export function sanitizePlayerName(input: string): string {
  return sanitizeDisplayText(input, MAX_NAME_LENGTH);
}

export function sanitizeBotName(input: string): string {
  return sanitizeDisplayText(input, MAX_NAME_LENGTH);
}

export function sanitizeChatMessage(input: string): string {
  return sanitizeDisplayText(input, MAX_CHAT_LENGTH);
}

// For logs: strip control chars/newlines to prevent log injection
export function sanitizeForLog(input: string): string {
  if (typeof input !== "string") return "";
  return input
    .replace(/[\r\n\t]/g, " ")
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "");
}
