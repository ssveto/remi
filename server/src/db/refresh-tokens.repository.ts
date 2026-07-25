import { db } from "../db";
import { refreshTokens } from "../db/schema";
import { eq, and, lte } from "drizzle-orm";

interface RefreshTokenRecord {
  id: string;
  playerId: string;
  expiresAt: Date;
  revoked: boolean;
}

export async function insert(playerId: string, tokenHash: string, expiresAt: Date): Promise<void> {
  await db.insert(refreshTokens).values({ playerId, tokenHash, expiresAt });
}

export async function findByHash(tokenHash: string): Promise<RefreshTokenRecord | undefined> {
  const rows = await db
    .select({ id: refreshTokens.id, playerId: refreshTokens.playerId, expiresAt: refreshTokens.expiresAt, revoked: refreshTokens.revoked })
    .from(refreshTokens)
    .where(eq(refreshTokens.tokenHash, tokenHash))
    .limit(1);
  return rows[0];
}

export async function revoke(id: string): Promise<void> {
  await db.update(refreshTokens).set({ revoked: true }).where(eq(refreshTokens.id, id));
}

export async function revokeAllByPlayer(playerId: string): Promise<void> {
  await db
    .update(refreshTokens)
    .set({ revoked: true })
    .where(and(eq(refreshTokens.playerId, playerId), eq(refreshTokens.revoked, false)));
}
