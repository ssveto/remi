import { db, pool } from "./index";
import { sql } from "drizzle-orm";
import {
  findByAccountId,
  findById,
  getChatWheel,
  getStatsByPlayerId,
  setChatWheel,
  updateDisplayName,
} from "./player.repository";
import { recordMatch } from "./match.repository";
import { players } from "./schema";

// Requires a live Postgres (see match.repository.test.ts) — skip without one.
const describeDb = process.env.DATABASE_URL ? describe : describe.skip;

describeDb("player.repository", () => {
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
          accountId: "google:meta-1",
        },
      ],
    });

    const result = await findByAccountId("google:meta-1");
    expect(result).not.toBeNull();
    expect(result!.metaAccountId).toBe("google:meta-1");
    expect(result!.displayName).toBe("Alice");
    expect(typeof result!.id).toBe("string");
  });

  it("not-found — findByAccountId returns null", async () => {
    const result = await findByAccountId("nonexistent");
    expect(result).toBeNull();
  });
  it("updateDisplayName — renames the row", async () => {
    const [row] = await db
      .insert(players)
      .values({
        metaAccountId: "meta-x",
        displayName: "Old",
      })
      .returning({ id: players.id });
    await updateDisplayName(row.id, "New");
    const after = await findById(row.id);
    expect(after?.displayName).toBe("New");
  });

  it("getChatWheel — returns [] when unset, returns saved array", async () => {
    const [row] = await db
      .insert(players)
      .values({
        metaAccountId: "meta-x",
        displayName: "P",
      })
      .returning({ id: players.id });
    expect(await getChatWheel(row.id)).toEqual([]);
    await setChatWheel(row.id, ["a", "b", "c"]);
    expect(await getChatWheel(row.id)).toEqual(["a", "b", "c"]);
  });

  it("getStatsByPlayerId — counts wins, games, and computes winRate", async () => {
    // Game 1: Alice (100) beats Bob (200) -> Alice Win #1
    await recordMatch({
      rounds: 5,
      gameLengthSeconds: null,
      totalTurns: null,
      participants: [
        {
          externalPlayerId: "sock-alice-1",
          displayName: "Alice",
          finalScore: 100,
          accountId: "google:meta-alice",
        },
        {
          externalPlayerId: "sock-bob-1",
          displayName: "Bob",
          finalScore: 200,
        },
      ],
    });

    // Retrieve Alice's generated ID so we can query her stats
    const alice = await findByAccountId("google:meta-alice");
    expect(alice).not.toBeNull();
    const aliceId = alice!.id;

    // Game 2: Alice (100) beats Bob (200) -> Alice Win #2
    await recordMatch({
      rounds: 5,
      gameLengthSeconds: null,
      totalTurns: null,
      participants: [
        {
          externalPlayerId: "sock-alice-2",
          displayName: "Alice",
          finalScore: 100,
          accountId: "google:meta-alice",
        },
        {
          externalPlayerId: "sock-bob-2",
          displayName: "Bob",
          finalScore: 200,
        },
      ],
    });

    // Fetch stats and verify 2 wins out of 2 games (100% win rate)
    const stats = await getStatsByPlayerId(aliceId);

    expect(stats).toBeDefined();
    expect(stats.wins).toBe(2);
    expect(stats.games).toBe(2);
    expect(stats.winRate).toBe(100);
    expect(stats.elo).toBeDefined();
    expect(stats.elo).toBe(1000); // new player, default
  });
});
