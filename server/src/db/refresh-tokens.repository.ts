import { db } from "../db";
import { refreshTokens } from "../db/schema";
import { eq, and, lte } from "drizzle-orm";

interface RefreshTokenRecord {
  id: string;
  playerId: string;
  expiresAt: Date;
  revoked: boolean;
}

export async function insert(
  playerId: string,
  tokenHash: string,
  expiresAt: Date,
): Promise<void> {
  await db.insert(refreshTokens).values({ playerId, tokenHash, expiresAt });
}

export async function findByHash(
  tokenHash: string,
): Promise<RefreshTokenRecord | undefined> {
  const rows = await db
    .select({
      id: refreshTokens.id,
      playerId: refreshTokens.playerId,
      expiresAt: refreshTokens.expiresAt,
      revoked: refreshTokens.revoked,
    })
    .from(refreshTokens)
    .where(eq(refreshTokens.tokenHash, tokenHash))
    .limit(1);
  return rows[0];
}

export async function revoke(id: string): Promise<void> {
  await db
    .update(refreshTokens)
    .set({ revoked: true })
    .where(eq(refreshTokens.id, id));
}

/**
 * Compare-and-set revoke: returns true only if this call flipped
 * revoked from false -> true. A return of false means the token was
 * already revoked (rotated/revoked by a concurrent request), which
 * callers MUST treat as a replay/breach signal.
 */
export async function revokeIfActive(id: string): Promise<boolean> {
  const result = await db
    .update(refreshTokens)
    .set({ revoked: true })
    .where(and(eq(refreshTokens.id, id), eq(refreshTokens.revoked, false)));

  return (result.rowCount ?? 0) > 0;
}

export async function revokeAllByPlayer(playerId: string): Promise<void> {
  await db
    .update(refreshTokens)
    .set({ revoked: true })
    .where(eq(refreshTokens.playerId, playerId));
}

/**
 * Delete tokens whose expiry has already passed. Rows are otherwise only ever
 * marked revoked, so without this the table grows unbounded. Safe to call on a
 * schedule (see index.ts).
 */
export async function deleteExpired(now: Date = new Date()): Promise<number> {
  const result = await db
    .delete(refreshTokens)
    .where(lte(refreshTokens.expiresAt, now));
  return result.rowCount ?? 0;
}
