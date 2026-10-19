import { db } from "../db";
import { accounts, players, matches, matchParticipants } from "./schema";
import { eq, and, inArray, desc, sql, count, asc } from "drizzle-orm";
import type {
  MatchHistoryEntry,
  PersistMatchParticipantInput,
} from "../../../shared/types/player.types";
import { QUALIFIED_MATCH_MIN_HUMANS } from "../../../shared/constants/game-config";
import { computeEloUpdates, ParticipantForElo } from "./elo";

interface RecordMatchInput {
  rounds: number;
  gameLengthSeconds: number | null;
  totalTurns: number | null;
  participants: PersistMatchParticipantInput[];
  /**
   * When the match was played. Defaults to now — set only when importing a
   * match that already happened (e.g. the demo seeder).
   */
  playedAt?: Date;
}

export async function recordMatch(input: RecordMatchInput) {
  const sorted = [...input.participants].sort(
    (a, b) => a.finalScore - b.finalScore,
  );
  const positioned = sorted.map((p, i) => ({ ...p, position: i + 1 }));

  await db.transaction(async (tx) => {
    // 1. Upsert players + accounts for authed participants (batched: three
    //    statements total regardless of participant count).
    const authed = positioned.filter(
      (
        p,
      ): p is PersistMatchParticipantInput & {
        accountId: string;
        position: number;
      } => !!p.accountId,
    );
    const playerIdByAccount = new Map<string, string>();

    if (authed.length > 0) {
      // Validate + split "provider:providerAccountId" up front.
      const providerByAccount = new Map<
        string,
        { provider: string; providerAccountId: string }
      >();
      for (const p of authed) {
        if (!/^[a-z]+:[A-Za-z0-9_-]+$/.test(p.accountId)) {
          throw new Error(
            `Malformed accountId "${p.accountId}" — expected provider:providerAccountId`,
          );
        }
        const colonIdx = p.accountId.indexOf(":");
        providerByAccount.set(p.accountId, {
          provider: p.accountId.slice(0, colonIdx),
          providerAccountId: p.accountId.slice(colonIdx + 1),
        });
      }

      // 1a. Insert new players in one statement; existing ones are skipped.
      await tx
        .insert(players)
        .values(
          authed.map((p) => ({
            metaAccountId: p.accountId,
            displayName: p.displayName,
          })),
        )
        .onConflictDoNothing({ target: players.metaAccountId });

      // 1b. Read back ids for every participant (fresh insert or pre-existing).
      const rows = await tx
        .select({ id: players.id, metaAccountId: players.metaAccountId })
        .from(players)
        .where(
          inArray(
            players.metaAccountId,
            authed.map((p) => p.accountId),
          ),
        );
      for (const r of rows) playerIdByAccount.set(r.metaAccountId, r.id);

      // 1c. Ensure account links exist in one statement.
      await tx
        .insert(accounts)
        .values(
          authed.map((p) => {
            const meta = providerByAccount.get(p.accountId)!;
            return {
              playerId: playerIdByAccount.get(p.accountId)!,
              provider: meta.provider,
              providerAccountId: meta.providerAccountId,
            };
          }),
        )
        .onConflictDoNothing({
          target: [accounts.provider, accounts.providerAccountId],
        });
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
        ...(input.playedAt ? { playedAt: input.playedAt } : {}),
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
        isBot: p.isBot ?? false,
      })),
    );
    // 5. Elo — only for qualified matches (≥ QUALIFIED_MATCH_MIN_HUMANS authed players).
    //    Compute inside the transaction so rating writes are atomic with the insert.
    const eloInputs: ParticipantForElo[] = positioned.map((p) => ({
      playerId: p.accountId
        ? (playerIdByAccount.get(p.accountId) ?? null)
        : null,
      position: p.position,
      isBot: p.isBot ?? false,
    }));

    // Load current ratings for authed participants (batch, single query).
    const authedPlayerIds = eloInputs
      .map((e) => e.playerId)
      .filter((id): id is string => id !== null);

    if (authedPlayerIds.length > 0) {
      const ratingRows = await tx
        .select({ id: players.id, elo: players.elo })
        .from(players)
        .where(inArray(players.id, authedPlayerIds));
      const ratingsByPlayerId = new Map(ratingRows.map((r) => [r.id, r.elo]));

      const updates = computeEloUpdates(
        eloInputs,
        ratingsByPlayerId,
        input.rounds,
      );

      for (const u of updates) {
        // Update the player's persisted rating.
        await tx
          .update(players)
          .set({ elo: u.newRating })
          .where(eq(players.id, u.playerId));

        // Record the per-participant delta (for history badges).
        // u.delta is already an integer (derived in elo.ts) — no Math.round.
        await tx
          .update(matchParticipants)
          .set({ eloDelta: u.delta })
          .where(
            and(
              eq(matchParticipants.matchId, match.id),
              eq(matchParticipants.playerId, u.playerId),
            ),
          );
      }
    }
  });
}
export async function getMatchHistoryByPlayer(
  playerId: string,
  limit = 50,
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
        eloDelta: p.eloDelta,
      })),
  }));
}

export async function getLeaderboardByWins(limit = 50) {
  const rows = await db
    .select({
      playerId: players.id,
      displayName: players.displayName,
      wins: count(matches.id),
    })
    .from(players)
    .innerJoin(matches, eq(matches.winnerId, players.id))
    .where(
      sql`(
        SELECT count(*)::int FROM ${matchParticipants} mp2
        WHERE mp2."match_id" = ${matches.id}
          AND mp2."is_bot" = false
      ) >= ${QUALIFIED_MATCH_MIN_HUMANS}`,
    )
    .groupBy(players.id, players.displayName)
    .orderBy(desc(count(matches.id)), asc(players.displayName))
    .limit(limit);
  return rows.map((r) => ({
    playerId: r.playerId,
    displayName: r.displayName,
    wins: Number(r.wins),
  }));
}
export async function getLeaderboardByElo(limit = 50) {
  // NB: `${players.id}` inside a raw `sql` template renders as an *unqualified*
  // `"id"`. Inside the correlated subquery that binds to `matches.id`, not the
  // outer player row — the condition became `winner_id = id`, which matched
  // nothing and reported 0 wins for every entry. Qualify it explicitly.
  const playerIdRef = sql.raw(`"players"."id"`);
  const rows = await db
    .select({
      playerId: players.id,
      displayName: players.displayName,
      elo: players.elo,
      // Count only qualified wins (matches with enough human participants),
      // matching getLeaderboardByWins so the two metrics agree.
      wins: sql<number>`(
        SELECT count(*)::int FROM ${matches} m
        WHERE m."winner_id" = ${playerIdRef}
          AND (
            SELECT count(*)::int FROM ${matchParticipants} mp2
            WHERE mp2."match_id" = m."id"
              AND mp2."is_bot" = false
          ) >= ${QUALIFIED_MATCH_MIN_HUMANS}
      )`,
    })
    .from(players)
    .orderBy(desc(players.elo), asc(players.displayName))
    .limit(limit);
  return rows.map((r) => ({
    playerId: r.playerId,
    displayName: r.displayName,
    elo: r.elo,
    wins: Number(r.wins),
  }));
}
