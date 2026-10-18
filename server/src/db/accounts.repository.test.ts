import { db, pool } from "./index";
import { sql, eq } from "drizzle-orm";
import { players } from "./schema";
import { upsertByProvider } from "./accounts.repository";

// Requires a live Postgres (see match.repository.test.ts) — skip without one.
const describeDb = process.env.DATABASE_URL ? describe : describe.skip;

describeDb("accounts.repository", () => {
  beforeAll(async () => {
    await db.execute(sql`SELECT 1 FROM accounts LIMIT 0`);
  });
  beforeEach(async () => {
    await db.execute(
      sql`TRUNCATE TABLE match_participants, matches, accounts, players CASCADE`,
    );
  });
  afterAll(async () => {
    try {
      await pool.end();
    } catch {}
  });

  it("upsert idempotency — existing player keeps their displayName, ignores provider profile", async () => {
    const r1 = await upsertByProvider("google", "12345", "Alice");
    const r2 = await upsertByProvider("google", "12345", "Alice Jr"); // provider re-sends "Alice Jr"
    expect(r2.playerId).toBe(r1.playerId);
    expect(r2.displayName).toBe("Alice"); // ← persisted (renamed) value survives
    const [row] = await db
      .select()
      .from(players)
      .where(eq(players.id, r1.playerId))
      .limit(1);
    expect(row.displayName).toBe("Alice"); // ← DB never clobbered
  });
});
