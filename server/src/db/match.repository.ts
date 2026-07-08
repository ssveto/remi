import { db } from "../db";
import { players, matches, matchParticipants } from "../db/schema";
import { eq, inArray, desc, sql } from "drizzle-orm";
import type {
  MatchHistoryEntry,
  PersistMatchParticipantInput,
} from "../../../shared/types/player.types";

interface RecordMatchInput {
  rounds: number;
  gameLengthSeconds: number | null;
  totalTurns: number | null;
  participants: PersistMatchParticipantInput[];
}

export async function recordMatch(input: RecordMatchInput) {
  const sorted = [...input.participants].sort(
    (a, b) => a.finalScore - b.finalScore,
  );
  const positioned = sorted.map((p, i) => ({ ...p, position: i + 1 }));

  await db.transaction(async (tx) => {
    // 1. Bulk upsert all authed participants first
    const authed = positioned.filter((p) => p.accountId);
    const playerIdByAccount = new Map<string, string>();
    if (authed.length > 0) {
      const rows = await tx
        .insert(players)
        .values(
          authed.map((p) => ({
            metaAccountId: p.accountId!,
            displayName: p.displayName,
          })),
        )
        .onConflictDoUpdate({
          target: players.metaAccountId,
          set: { displayName: sql`excluded.display_name` },
        })
        .returning({ id: players.id, metaAccountId: players.metaAccountId });
      for (const r of rows) playerIdByAccount.set(r.metaAccountId, r.id);
    }

    // 2. Resolve winnerId
    const winnerAccountId = positioned[0].accountId;
    const winnerId = winnerAccountId
      ? (playerIdByAccount.get(winnerAccountId) ?? null)
      : null;

    // 3. Insert match with correct winnerId
    const [match] = await tx
      .insert(matches)
      .values({
        rounds: input.rounds,
        winnerId,
        winnerDisplayName: positioned[0].displayName,
        gameLengthSeconds: input.gameLengthSeconds,
        totalTurns: input.totalTurns,
      })
      .returning({ id: matches.id });

    // 4. Bulk insert participant rows
    await tx.insert(matchParticipants).values(
      positioned.map((p) => ({
        matchId: match.id,
        playerId: p.accountId
          ? (playerIdByAccount.get(p.accountId) ?? null)
          : null,
        displayName: p.displayName,
        externalPlayerId: p.externalPlayerId,
        finalScore: p.finalScore,
        position: p.position,
      })),
    );
  });
}

export async function getMatchHistoryByPlayer(
  playerId: string,
  limit = 20,
): Promise<MatchHistoryEntry[]> {
  const matchRows = await db
    .select()
    .from(matches)
    .where(
      inArray(
        matches.id,
        db
          .select({ matchId: matchParticipants.matchId })
          .from(matchParticipants)
          .where(eq(matchParticipants.playerId, playerId)),
      ),
    )
    .orderBy(desc(matches.playedAt))
    .limit(limit);

  if (matchRows.length === 0) return [];

  const matchIds = matchRows.map((m) => m.id);

  const participantRows = await db
    .select()
    .from(matchParticipants)
    .where(inArray(matchParticipants.matchId, matchIds));

  const byMatchId = new Map<string, typeof participantRows>();
  for (const p of participantRows) {
    const list = byMatchId.get(p.matchId);
    if (list) list.push(p);
    else byMatchId.set(p.matchId, [p]);
  }

  return matchRows.map((m) => ({
    matchId: m.id,
    playedAt: m.playedAt.toISOString(),
    rounds: m.rounds,
    winnerDisplayName: m.winnerDisplayName,
    gameLengthSeconds: m.gameLengthSeconds,
    totalTurns: m.totalTurns,
    participants: (byMatchId.get(m.id) ?? [])
      .sort((a, b) => a.position - b.position)
      .map((p) => ({
        displayName: p.displayName,
        finalScore: p.finalScore,
        position: p.position,
      })),
  }));
}
