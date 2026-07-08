import { db, pool } from "./index";
import { sql } from "drizzle-orm";
import { findByAccountId } from "./player.repository";
import { recordMatch } from "./match.repository";

describe("player.repository", () => {
  beforeAll(async () => {
    try {
      await db.execute(sql`SELECT 1 FROM players LIMIT 0`);
    } catch {
      throw new Error(
        'Schema not found. Run "cd server && npm run db:migrate" first.',
      );
    }
  });

  beforeEach(async () => {
    await db.execute(
      sql`TRUNCATE TABLE match_participants, matches, players CASCADE`,
    );
  });

  afterAll(async () => {
    try {
      await pool.end();
    } catch {
      /* already closed by another test file */
    }
  });

  it("success — findByAccountId returns player with correct fields", async () => {
    await recordMatch({
      rounds: 10,
      gameLengthSeconds: null,
      totalTurns: null,
      participants: [
        {
          externalPlayerId: "sock-alice",
          displayName: "Alice",
          finalScore: 100,
          accountId: "meta-1",
        },
      ],
    });

    const result = await findByAccountId("meta-1");
    expect(result).not.toBeNull();
    expect(result!.metaAccountId).toBe("meta-1");
    expect(result!.displayName).toBe("Alice");
    expect(typeof result!.id).toBe("string");
  });

  it("not-found — findByAccountId returns null", async () => {
    const result = await findByAccountId("nonexistent");
    expect(result).toBeNull();
  });
});
