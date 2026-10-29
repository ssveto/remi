// client/lib/room-link.ts
//
// Shareable room links: `https://remi.ba/?room=ABC123`.
//
// The invite flow used to be "copy a 6-character code, send it, hope the
// recipient finds the join form and types it correctly". A link collapses that
// to one tap, which is the cheapest possible fix for the biggest drop-off in the
// funnel — rooms that are created and never filled.
//
// Parser and URL builder live here, Phaser- and DOM-free, so both the boot path
// (`main.ts`) and the lobby can share one definition of what a valid link is.
import { GAME_CONFIG } from "@shared/index";

/** Query parameter carrying the room code. */
export const ROOM_PARAM = "room";

/**
 * Normalise a candidate room code, or null if it cannot be one.
 *
 * Codes are always uppercase on the server, and links get retyped by hand, so
 * case and surrounding whitespace are forgiving. Length and character set are
 * not: a code is exactly ROOM_CODE_LENGTH alphanumerics, and anything else is
 * rejected rather than sent to the server to fail.
 */
export function parseRoomCode(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const code = raw.trim().toUpperCase();
  if (code.length !== GAME_CONFIG.ROOM_CODE_LENGTH) return null;
  if (!/^[A-Z0-9]+$/.test(code)) return null;
  return code;
}

/** Extract the room code from a query string (`?room=abc123&x=1`). */
export function roomCodeFromSearch(search: string): string | null {
  if (!search) return null;
  // Tolerate a bare "room=ABC" without the leading "?".
  const query = search.startsWith("?") ? search : `?${search}`;
  try {
    return parseRoomCode(new URLSearchParams(query).get(ROOM_PARAM));
  } catch {
    return null;
  }
}

/**
 * Build the shareable link for a room.
 *
 * `origin` is passed in rather than read from `location` so this stays pure and
 * so tests can pin the shape. The room code goes in the query, not the hash: the
 * OAuth callback writes to the hash, and a code there would be lost or collide.
 */
export function buildRoomLink(origin: string, roomCode: string): string {
  const base = origin.replace(/\/+$/, "");
  return `${base}/?${ROOM_PARAM}=${encodeURIComponent(roomCode.trim().toUpperCase())}`;
}

/** The message shared alongside the link. */
export function roomInviteText(roomCode: string): string {
  return `Pridruži mi se u Remiju! Kod sobe: ${roomCode}`;
}

/**
 * Remove the room parameter from a URL, leaving everything else intact.
 *
 * Used once the player has acted on a link, so a refresh or a back-navigation
 * does not silently re-join a room they already left.
 */
export function stripRoomParam(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.searchParams.delete(ROOM_PARAM);
    const query = parsed.searchParams.toString();
    return `${parsed.pathname}${query ? `?${query}` : ""}${parsed.hash}`;
  } catch {
    return url;
  }
}
