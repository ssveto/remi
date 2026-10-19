import { db, pool } from "./index";
import { eq, sql } from "drizzle-orm";
import { players, matches, matchParticipants } from "./schema";
import {
  recordMatch,
  getMatchHistoryByPlayer,
  getLeaderboardByWins,
  getLeaderboardByElo,
} from "./match.repository";
import type { PersistMatchParticipantInput } from "../../../shared/types/player.types";

// These tests need a live Postgres. `DATABASE_URL` is only present when the
// developer has a .env (docker compose up -d + npm run db:migrate); without it
// the suite is skipped so `npm test` stays green on a bare checkout.
const describeDb = process.env.DATABASE_URL ? describe : describe.skip;

describeDb("match.repository", () => {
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

  it("authed branch — sets FKs and returns history with full shape", async () => {
    const participants: PersistMatchParticipantInput[] = [
      {
        externalPlayerId: "sock-a",
        displayName: "Alice",
        finalScore: 150,
        accountId: "google:meta-1",
      },
      { externalPlayerId: "sock-b", displayName: "Bob", finalScore: 200 },
    ];

    await recordMatch({
      rounds: 10,
      gameLengthSeconds: 600,
      totalTurns: 120,
      participants,
    });

    const [aliceRow] = await db
      .select()
      .from(players)
      .where(eq(players.metaAccountId, "google:meta-1"))
      .limit(1);
    expect(aliceRow).toBeDefined();
    expect(aliceRow.displayName).toBe("Alice");

    const allParticipants = await db.select().from(matchParticipants);
    expect(allParticipants).toHaveLength(2);

    const alice = allParticipants.find((p) => p.externalPlayerId === "sock-a")!;
    expect(alice.playerId).toBe(aliceRow.id);

    const bob = allParticipants.find((p) => p.externalPlayerId === "sock-b")!;
    expect(bob.playerId).toBeNull();

    const [matchRow] = await db.select().from(matches).limit(1);
    expect(matchRow.winnerId).toBe(aliceRow.id);

    const history = await getMatchHistoryByPlayer(aliceRow.id);
    expect(history).toHaveLength(1);

    const entry = history[0];
    expect(entry.matchId).toEqual(matchRow.id);
    expect(entry.playedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(entry.rounds).toBe(10);
    expect(entry.winnerDisplayName).toBe("Alice");
    expect(entry.gameLengthSeconds).toBe(600);
    expect(entry.totalTurns).toBe(120);
    expect(entry.participants).toHaveLength(2);
    expect(entry.participants[0]).toEqual({
      displayName: "Alice",
      finalScore: 150,
      position: 1,
      eloDelta: null, // null = not rated in matches without ≥2 authed humans, or bot
    });
    expect(entry.participants[1]).toEqual({
      displayName: "Bob",
      finalScore: 200,
      position: 2,
      eloDelta: null, // null = not rated in matches without ≥2 authed humans, or bot
    });
  });

  it("anonymous branch — no players rows, all FKs null, empty history", async () => {
    const participants: PersistMatchParticipantInput[] = [
      { externalPlayerId: "sock-a", displayName: "Alice", finalScore: 150 },
      { externalPlayerId: "sock-b", displayName: "Bob", finalScore: 200 },
    ];

    await recordMatch({
      rounds: 10,
      gameLengthSeconds: 600,
      totalTurns: 120,
      participants,
    });

    const allPlayers = await db.select().from(players);
    expect(allPlayers).toHaveLength(0);

    const allParticipants = await db.select().from(matchParticipants);
    expect(allParticipants).toHaveLength(2);
    for (const p of allParticipants) expect(p.playerId).toBeNull();

    const [matchRow] = await db.select().from(matches).limit(1);
    expect(matchRow.winnerId).toBeNull();

    const history = await getMatchHistoryByPlayer(
      "00000000-0000-0000-0000-000000000000",
    );
    expect(history).toHaveLength(0);
  });

  it("upsert idempotency — one players row, latest displayName", async () => {
    await recordMatch({
      rounds: 10,
      gameLengthSeconds: null,
      totalTurns: null,
      participants: [
        {
          externalPlayerId: "sock-a",
          displayName: "Alice",
          finalScore: 100,
          accountId: "google:meta-1",
        },
        { externalPlayerId: "sock-b", displayName: "Bob", finalScore: 200 },
      ],
    });
    await recordMatch({
      rounds: 10,
      gameLengthSeconds: null,
      totalTurns: null,
      participants: [
        {
          externalPlayerId: "sock-c",
          displayName: "Alice II",
          finalScore: 100,
          accountId: "google:meta-1",
        },
        {
          externalPlayerId: "sock-d",
          displayName: "Carol",
          finalScore: 200,
        },
      ],
    });

    const allPlayers = await db.select().from(players);
    expect(allPlayers).toHaveLength(1);
    expect(allPlayers[0].displayName).toBe("Alice");
  });

  it("authed participant, anonymous winner — winnerId null but FK set", async () => {
    await recordMatch({
      rounds: 10,
      gameLengthSeconds: null,
      totalTurns: null,
      participants: [
        { externalPlayerId: "sock-anon", displayName: "Anon", finalScore: 100 },
        {
          externalPlayerId: "sock-alice",
          displayName: "Alice",
          finalScore: 200,
          accountId: "google:meta-1",
        },
      ],
    });

    const [matchRow] = await db.select().from(matches).limit(1);
    expect(matchRow.winnerId).toBeNull();
    expect(matchRow.winnerDisplayName).toBe("Anon");

    const [alicePlayer] = await db
      .select()
      .from(players)
      .where(eq(players.metaAccountId, "google:meta-1"))
      .limit(1);
    expect(alicePlayer).toBeDefined();

    const [alicePart] = await db
      .select()
      .from(matchParticipants)
      .where(eq(matchParticipants.externalPlayerId, "sock-alice"))
      .limit(1);
    expect(alicePart.playerId).toBe(alicePlayer.id);

    const history = await getMatchHistoryByPlayer(alicePlayer.id);
    expect(history).toHaveLength(1);
    expect(history[0].participants).toHaveLength(2);
    expect(history[0].participants[0].displayName).toBe("Anon");
    expect(history[0].participants[1].displayName).toBe("Alice");
  });

  it("as-played snapshot preserved across later displayName upserts", async () => {
    await recordMatch({
      rounds: 10,
      gameLengthSeconds: null,
      totalTurns: null,
      participants: [
        {
          externalPlayerId: "sock-bob",
          displayName: "Bob Sr",
          finalScore: 100,
          accountId: "google:meta-bob",
        },
        {
          externalPlayerId: "sock-alice",
          displayName: "Alice",
          finalScore: 200,
        },
      ],
    });
    await recordMatch({
      rounds: 10,
      gameLengthSeconds: null,
      totalTurns: null,
      participants: [
        {
          externalPlayerId: "sock-bob2",
          displayName: "Bob Jr",
          finalScore: 50,
          accountId: "google:meta-bob",
        },
        {
          externalPlayerId: "sock-alice2",
          displayName: "Alice",
          finalScore: 100,
        },
      ],
    });

    const [bobPlayer] = await db
      .select()
      .from(players)
      .where(eq(players.metaAccountId, "google:meta-bob"))
      .limit(1);
    expect(bobPlayer.displayName).toBe("Bob Sr");

    const history = await getMatchHistoryByPlayer(bobPlayer.id);
    expect(history).toHaveLength(2);
    const snapshotNames = history
      .flatMap((m) => m.participants)
      .filter((p) => p.displayName?.startsWith("Bob"))
      .map((p) => p.displayName)
      .sort();
    expect(snapshotNames).toEqual(["Bob Jr", "Bob Sr"]);
  });

  it("limit + ordering by playedAt DESC", async () => {
    for (let i = 0; i < 3; i++) {
      await recordMatch({
        rounds: 10,
        gameLengthSeconds: null,
        totalTurns: null,
        participants: [
          {
            externalPlayerId: `sock-a-${i}`,
            displayName: "Alice",
            finalScore: 100 + i,
            accountId: "google:meta-1",
          },
          {
            externalPlayerId: `sock-b-${i}`,
            displayName: "Bob",
            finalScore: 200 + i,
          },
        ],
      });
    }

    const [alicePlayer] = await db
      .select()
      .from(players)
      .where(eq(players.metaAccountId, "google:meta-1"))
      .limit(1);

    const inserted = await db.select().from(matches).orderBy(matches.playedAt);
    expect(inserted).toHaveLength(3);

    await db
      .update(matches)
      .set({ playedAt: new Date("2025-01-01") })
      .where(eq(matches.id, inserted[0].id));
    await db
      .update(matches)
      .set({ playedAt: new Date("2025-01-02") })
      .where(eq(matches.id, inserted[1].id));
    await db
      .update(matches)
      .set({ playedAt: new Date("2025-01-03") })
      .where(eq(matches.id, inserted[2].id));

    const all = await getMatchHistoryByPlayer(alicePlayer.id);
    expect(all).toHaveLength(3);
    expect(all[0].matchId).toBe(inserted[2].id);
    expect(all[1].matchId).toBe(inserted[1].id);
    expect(all[2].matchId).toBe(inserted[0].id);

    const limited = await getMatchHistoryByPlayer(alicePlayer.id, 2);
    expect(limited).toHaveLength(2);
    expect(limited[0].matchId).toBe(inserted[2].id);
    expect(limited[1].matchId).toBe(inserted[1].id);
  });

  it("tied scores — first-in-input wins", async () => {
    const participants: PersistMatchParticipantInput[] = [
      {
        externalPlayerId: "sock-alice",
        displayName: "Alice",
        finalScore: 150,
        accountId: "google:meta-1",
      },
      { externalPlayerId: "sock-bob", displayName: "Bob", finalScore: 150 },
    ];

    await recordMatch({
      rounds: 10,
      gameLengthSeconds: null,
      totalTurns: null,
      participants,
    });

    const [matchRow] = await db.select().from(matches).limit(1);
    expect(matchRow.winnerDisplayName).toBe("Alice");
  });

  it("getLeaderboardByWins — returns players ranked by win count", async () => {
    // Insert two players via recordMatch, give alice 2 wins, bob 1 win

    // Match 1: Alice (100) beats Bob (200) -> Alice Win #1
    await recordMatch({
      rounds: 10,
      gameLengthSeconds: null,
      totalTurns: null,
      participants: [
        {
          externalPlayerId: "sock-a-1",
          displayName: "Alice",
          finalScore: 100,
          accountId: "google:meta-alice",
        },
        {
          externalPlayerId: "sock-b-1",
          displayName: "Bob",
          finalScore: 200,
          accountId: "google:meta-bob",
        },
      ],
    });

    // Match 2: Alice (100) beats Bob (200) -> Alice Win #2
    await recordMatch({
      rounds: 10,
      gameLengthSeconds: null,
      totalTurns: null,
      participants: [
        {
          externalPlayerId: "sock-a-2",
          displayName: "Alice",
          finalScore: 100,
          accountId: "google:meta-alice",
        },
        {
          externalPlayerId: "sock-b-2",
          displayName: "Bob",
          finalScore: 200,
          accountId: "google:meta-bob",
        },
      ],
    });

    // Match 3: Bob (100) beats Alice (200) -> Bob Win #1
    await recordMatch({
      rounds: 10,
      gameLengthSeconds: null,
      totalTurns: null,
      participants: [
        {
          externalPlayerId: "sock-a-3",
          displayName: "Alice",
          finalScore: 200,
          accountId: "google:meta-alice",
        },
        {
          externalPlayerId: "sock-b-3",
          displayName: "Bob",
          finalScore: 100,
          accountId: "google:meta-bob",
        },
      ],
    });

    const board = await getLeaderboardByWins(10);

    // Assertions
    expect(board).toHaveLength(2);

    // Alice should be rank 1
    expect(board[0].displayName).toBe("Alice");
    expect(board[0].wins).toBe(2);

    // Bob should be rank 2
    expect(board[1].displayName).toBe("Bob");
    expect(board[1].wins).toBe(1);
  });
  it("Elo — qualified 2-human match: ratings move symmetrically, eloDelta set", async () => {
    const participants: PersistMatchParticipantInput[] = [
      {
        externalPlayerId: "sock-a",
        displayName: "Alice",
        finalScore: 100,
        accountId: "google:meta-1",
      },
      {
        externalPlayerId: "sock-b",
        displayName: "Bob",
        finalScore: 200,
        accountId: "google:meta-2",
      },
    ];
    await recordMatch({
      rounds: 8,
      gameLengthSeconds: 600,
      totalTurns: 120,
      participants,
    });

    // Both should have non-default ratings now.
    const [alice] = await db
      .select()
      .from(players)
      .where(eq(players.metaAccountId, "google:meta-1"))
      .limit(1);
    const [bob] = await db
      .select()
      .from(players)
      .where(eq(players.metaAccountId, "google:meta-2"))
      .limit(1);
    expect(alice.elo).not.toBe(1000);
    expect(bob.elo).not.toBe(1000);

    // Symmetric: winner up, loser down by equal magnitude.
    const aliceDelta = alice.elo - 1000;
    const bobDelta = bob.elo - 1000;
    expect(aliceDelta).toBe(-bobDelta);

    // eloDelta column set on both participant rows.
    const rows = await db
      .select()
      .from(matchParticipants)
      .where(
        eq(
          matchParticipants.matchId,
          (await db.select({ id: matches.id }).from(matches).limit(1))[0].id,
        ),
      );
    const aliceRow = rows.find((r) => r.externalPlayerId === "sock-a")!;
    const bobRow = rows.find((r) => r.externalPlayerId === "sock-b")!;
    expect(aliceRow.eloDelta).not.toBeNull();
    expect(bobRow.eloDelta).not.toBeNull();
    expect(aliceRow.eloDelta).toBe(aliceDelta);
    expect(bobRow.eloDelta).toBe(bobDelta);
  });
  it("Elo — solo-vs-bots: ratings unchanged, eloDelta null", async () => {
    const participants: PersistMatchParticipantInput[] = [
      {
        externalPlayerId: "sock-a",
        displayName: "Alice",
        finalScore: 100,
        accountId: "google:meta-1",
      },
      {
        externalPlayerId: "bot-1",
        displayName: "Bot1",
        finalScore: 200,
        isBot: true,
      },
      {
        externalPlayerId: "bot-2",
        displayName: "Bot2",
        finalScore: 300,
        isBot: true,
      },
    ];
    await recordMatch({
      rounds: 8,
      gameLengthSeconds: 600,
      totalTurns: 120,
      participants,
    });

    const [alice] = await db
      .select()
      .from(players)
      .where(eq(players.metaAccountId, "google:meta-1"))
      .limit(1);
    expect(alice.elo).toBe(1000); // unchanged

    const rows = await db.select().from(matchParticipants);
    for (const r of rows) {
      expect(r.eloDelta).toBeNull(); // no one rated in a bot-only-qualified match
    }
  });
  it("Elo — returning player gets rating updated (not reset)", async () => {
    const p1: PersistMatchParticipantInput[] = [
      {
        externalPlayerId: "sock-a",
        displayName: "Alice",
        finalScore: 100,
        accountId: "google:meta-1",
      },
      {
        externalPlayerId: "sock-b",
        displayName: "Bob",
        finalScore: 200,
        accountId: "google:meta-2",
      },
    ];
    await recordMatch({
      rounds: 8,
      gameLengthSeconds: 600,
      totalTurns: 120,
      participants: p1,
    });

    const [aliceAfter1] = await db
      .select()
      .from(players)
      .where(eq(players.metaAccountId, "google:meta-1"))
      .limit(1);
    const ratingAfter1 = aliceAfter1.elo;
    expect(ratingAfter1).not.toBe(1000);

    // Play a second match — Alice loses this time.
    const p2: PersistMatchParticipantInput[] = [
      {
        externalPlayerId: "sock-a",
        displayName: "Alice",
        finalScore: 300,
        accountId: "google:meta-1",
      },
      {
        externalPlayerId: "sock-b",
        displayName: "Bob",
        finalScore: 100,
        accountId: "google:meta-2",
      },
    ];
    await recordMatch({
      rounds: 8,
      gameLengthSeconds: 600,
      totalTurns: 120,
      participants: p2,
    });

    const [aliceAfter2] = await db
      .select()
      .from(players)
      .where(eq(players.metaAccountId, "google:meta-1"))
      .limit(1);
    // Rating changed again — proves the conflict path + Elo update both work.
    expect(aliceAfter2.elo).not.toBe(ratingAfter1);
  });

  it("getLeaderboardByElo — returns players ordered by elo DESC, tiebreaker displayName ASC", async () => {
    // seed two players with different elo values, then assert order
    const participants: PersistMatchParticipantInput[] = [
      {
        externalPlayerId: "sock-a",
        displayName: "Alice",
        finalScore: 100,
        accountId: "google:meta-1",
      },
      {
        externalPlayerId: "sock-b",
        displayName: "Bob",
        finalScore: 200,
        accountId: "google:meta-2",
      },
    ];
    await recordMatch({
      rounds: 8,
      gameLengthSeconds: null,
      totalTurns: 10,
      participants,
    });

    const entries = await getLeaderboardByElo(10);
    expect(entries.length).toBeGreaterThanOrEqual(1);
    for (const e of entries) {
      expect(e.elo).toBeDefined();
      expect(typeof e.wins).toBe("number");
      expect(e.wins).toBeGreaterThanOrEqual(0);
    }
    // Verify descending order
    for (let i = 1; i < entries.length; i++) {
      expect(entries[i - 1].elo).toBeGreaterThanOrEqual(entries[i].elo);
    }

    // Regression: the wins subquery compared `winner_id` against an unqualified
    // `"id"`, which bound to `matches.id` inside the subquery. Every entry
    // reported 0 wins even when the player had won.
    const alice = entries.find((e) => e.displayName === "Alice");
    const bob = entries.find((e) => e.displayName === "Bob");
    expect(alice?.wins).toBe(1);
    expect(bob?.wins).toBe(0);

    // The two metrics must agree on the same match data.
    const byWins = await getLeaderboardByWins(10);
    const winsByName = new Map(byWins.map((e) => [e.displayName, e.wins]));
    for (const entry of entries) {
      if (winsByName.has(entry.displayName)) {
        expect(entry.wins).toBe(winsByName.get(entry.displayName));
      }
    }
  });
});
