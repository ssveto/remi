// client/lib/lobby-roster.ts
//
// The waiting-room roster is fed by two different server payloads:
//
//  - `ROOM_UPDATED` carries the full room (`RoomState`), including the tier each
//    bot was created with;
//  - `GAME_STATE_UPDATE` carries the in-game view (`PlayerState`), which has no
//    `isBot`, `isHost` or `botDifficulty`.
//
// Overwriting the roster with the second kind silently dropped every bot's
// difficulty (and its bot/host badge) from the lobby. These helpers merge a new
// roster over the previous one instead of replacing it, and turn a tier into the
// label shown next to the name.
import { AIDifficulty } from "@shared/index";
import { difficultyLabel, normalizeDifficulty } from "./ai-difficulty";

/** A row in the waiting-room list. */
export interface LobbyPlayerRow {
  id: string;
  name: string;
  isConnected: boolean;
  isHost?: boolean;
  isBot?: boolean;
  /** Tier the bot was created with; absent for humans. */
  botDifficulty?: string;
}

/**
 * Merge an incoming roster over the previous one.
 *
 * Identity fields that the incoming payload may omit (bot/host flags, tier) are
 * carried over from the matching previous row, so a lighter payload cannot erase
 * them.
 */
export function mergeRoster(
  previous: readonly LobbyPlayerRow[],
  incoming: readonly LobbyPlayerRow[],
): LobbyPlayerRow[] {
  const byId = new Map(previous.map((row) => [row.id, row]));

  return incoming.map((row) => {
    const old = byId.get(row.id);
    if (!old) return { ...row };
    return {
      ...old,
      ...row,
      // `undefined` means "this payload does not know", not "no longer true".
      isHost: row.isHost ?? old.isHost,
      isBot: row.isBot ?? old.isBot,
      botDifficulty: row.botDifficulty ?? old.botDifficulty,
    };
  });
}

/**
 * The label for a tier, or null when the row has none.
 *
 * Used next to a bot's name so the host can see the tier they actually added —
 * the selector applies per bot, so "bot 2" alone says nothing.
 */
export function botTierLabel(
  row: LobbyPlayerRow,
): { text: string; difficulty: AIDifficulty } | null {
  if (!row.isBot || !row.botDifficulty) return null;
  const difficulty = normalizeDifficulty(row.botDifficulty);
  return { text: difficultyLabel(difficulty), difficulty };
}
