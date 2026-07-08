import { eq } from "drizzle-orm";
import { db } from "../db";
import { players } from "../db/schema";

export async function findByAccountId(accountId: string) {
  const rows = await db
    .select()
    .from(players)
    .where(eq(players.metaAccountId, accountId))
    .limit(1);
  return rows[0] ?? null;
}
