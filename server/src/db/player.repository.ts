import { eq, count, sql, and } from "drizzle-orm";
import { db } from "../db";
import { players, matches, matchParticipants } from "../db/schema";
import { QUALIFIED_MATCH_MIN_HUMANS } from "../../../shared/constants/game-config";

export async function findByAccountId(accountId: string) {
  const rows = await db
    .select()
    .from(players)
    .where(eq(players.metaAccountId, accountId))
    .limit(1);
  return rows[0] ?? null;
}

export async function findById(id: string) {
  const rows = await db
    .select()
    .from(players)
    .where(eq(players.id, id))
    .limit(1);
  return rows[0] ?? null;
}

export async function updateDisplayName(playerId: string, newName: string) {
  await db
    .update(players)
    .set({ displayName: newName })
    .where(eq(players.id, playerId));
}

export async function getAvatarUrl(playerId: string): Promise<string | null> {
  const rows = await db
    .select({ avatarUrl: players.avatarUrl })
    .from(players)
    .where(eq(players.id, playerId))
    .limit(1);
  return rows[0]?.avatarUrl ?? null;
}

export async function updateAvatarUrl(playerId: string, url: string) {
  // Defense in depth: only accept locally-served re-encoded avatars.
  if (url && !url.startsWith("/uploads/avatars/avatar_")) {
    throw new Error("Invalid avatar URL prefix");
  }
  await db
    .update(players)
    .set({ avatarUrl: url || null })
    .where(eq(players.id, playerId));
}

export async function clearAvatarUrl(playerId: string) {
  await db
    .update(players)
    .set({ avatarUrl: null })
    .where(eq(players.id, playerId));
}

export async function getChatWheel(playerId: string): Promise<string[]> {
  const rows = await db
    .select({ messages: players.chatWheelMessages })
    .from(players)
    .where(eq(players.id, playerId))
    .limit(1);
  return rows[0]?.messages ?? [];
}

export async function setChatWheel(playerId: string, messages: string[]) {
  await db
    .update(players)
    .set({ chatWheelMessages: messages })
    .where(eq(players.id, playerId));
}

/** Visual preferences, as stored. Null means the player never chose one. */
export interface StoredPreferences {
  themeId: string | null;
  cardDeckId: string | null;
  cardBackId: string | null;
}

export async function getPreferences(
  playerId: string,
): Promise<StoredPreferences> {
  const rows = await db
    .select({
      themeId: players.themeId,
      cardDeckId: players.cardDeckId,
      cardBackId: players.cardBackId,
    })
    .from(players)
    .where(eq(players.id, playerId))
    .limit(1);
  return {
    themeId: rows[0]?.themeId ?? null,
    cardDeckId: rows[0]?.cardDeckId ?? null,
    cardBackId: rows[0]?.cardBackId ?? null,
  };
}

export async function setPreferences(
  playerId: string,
  prefs: StoredPreferences,
) {
  await db
    .update(players)
    .set({
      themeId: prefs.themeId,
      cardDeckId: prefs.cardDeckId,
      cardBackId: prefs.cardBackId,
    })
    .where(eq(players.id, playerId));
}

export async function getStatsByPlayerId(playerId: string): Promise<{
  displayName: string;
  wins: number;
  games: number;
  winRate: number;
  elo: number;
}> {
  const [player] = await db
    .select({ displayName: players.displayName, elo: players.elo })
    .from(players)
    .where(eq(players.id, playerId))
    .limit(1);
  if (!player)
    return { displayName: "", wins: 0, games: 0, winRate: 0, elo: 1000 };

  const [w] = await db
    .select({ wins: count() })
    .from(matches)
    .where(
      and(
        eq(matches.winnerId, playerId),
        sql`(
          SELECT count(*)::int FROM ${matchParticipants} mp2
          WHERE mp2."match_id" = ${matches.id}
            AND mp2."is_bot" = false
        ) >= ${QUALIFIED_MATCH_MIN_HUMANS}`,
      ),
    );

  const [g] = await db
    .select({ games: count() })
    .from(matchParticipants)
    .where(
      and(
        eq(matchParticipants.playerId, playerId),
        eq(matchParticipants.isBot, false),
        sql`(
          SELECT count(*)::int FROM ${matchParticipants} mp2
          WHERE mp2."match_id" = ${matchParticipants.matchId}
            AND mp2."is_bot" = false
        ) >= ${QUALIFIED_MATCH_MIN_HUMANS}`,
      ),
    );

  const wins = Number(w?.wins ?? 0);
  const games = Number(g?.games ?? 0);
  const winRate = games === 0 ? 0 : Math.round((wins / games) * 100);
  return {
    displayName: player.displayName,
    wins,
    games,
    winRate,
    elo: player.elo,
  };
}
