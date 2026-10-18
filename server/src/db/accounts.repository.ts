import { db } from "../db";
import { accounts, players } from "../db/schema";
import { eq, and } from "drizzle-orm";

export function buildMetaAccountId(
  provider: string,
  providerAccountId: string,
): string {
  return `${provider}:${providerAccountId}`;
}

interface UpsertResult {
  playerId: string;
  accountId: string; // "${provider}:${providerAccountId}"
  displayName: string;
}

export async function upsertByProvider(
  provider: string,
  providerAccountId: string,
  displayName: string,
): Promise<UpsertResult> {
  const existing = await getByProvider(provider, providerAccountId);
  if (existing) {
    return {
      playerId: existing.playerId,
      accountId: buildMetaAccountId(provider, providerAccountId),
      displayName: existing.displayName, // ← persisted (post-rename) name
    };
  }

  return db.transaction(async (tx) => {
    const [player] = await tx
      .insert(players)
      .values({
        metaAccountId: buildMetaAccountId(provider, providerAccountId), // backward compat
        displayName,
      })
      .returning({ id: players.id });

    await tx.insert(accounts).values({
      playerId: player.id,
      provider,
      providerAccountId,
    });

    return {
      playerId: player.id,
      accountId: buildMetaAccountId(provider, providerAccountId),
      displayName,
    };
  });
}

export async function getByProvider(
  provider: string,
  providerAccountId: string,
): Promise<{ playerId: string; displayName: string } | null> {
  const rows = await db
    .select({
      playerId: accounts.playerId,
      displayName: players.displayName,
    })
    .from(accounts)
    .innerJoin(players, eq(players.id, accounts.playerId))
    .where(
      and(
        eq(accounts.provider, provider),
        eq(accounts.providerAccountId, providerAccountId),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}
