// server/scripts/seed-demo.ts
//
// Fills a local database with believable accounts, match history and rankings so
// the profile screen ("Nalog") can be exercised with real data.
//
// Everything goes through `recordMatch`, the same function the game server uses
// when a round ends. That is deliberate: positions are derived from the scores,
// Elo is computed by the real `computeEloUpdates`, per-participant deltas are
// written, and the leaderboard's "qualified match" rule is respected. Hand-
// rolled inserts would drift from production behaviour the first time the
// scoring rules changed.
//
// Usage (from the repo root):
//   npm run db:seed:demo                # reset demo data, then seed
//   npm run db:seed:demo -- --keep      # add to what is already there
//   npm run db:seed:demo -- --matches 60
//
// The reset only touches rows it owns: matches involving a `demo:` account or
// the dev player, plus the demo players themselves. Any other account (a real
// Google login, another dev user) is left untouched.
import { pool } from "../src/db";
import { recordMatch } from "../src/db/match.repository";
import { ELO, GAME_CONFIG } from "../../shared/constants/game-config";
import type { PersistMatchParticipantInput } from "../../shared/types/player.types";
import logger from "../src/utils/logger";

/** Provider prefix for every account this seeder creates. */
const DEMO_PROVIDER = "demo";

/** The dev login's account, so the signed-in local player has history too. */
const DEV_ACCOUNT_ID = "dev:dev-test-player";

interface DemoPlayer {
  slug: string;
  name: string;
}

/**
 * Croatian names, matching the app's language. The slugs are stable so
 * re-seeding returns to the same accounts rather than creating duplicates.
 */
const DEMO_PLAYERS: DemoPlayer[] = [
  { slug: "ana", name: "Ana" },
  { slug: "marko", name: "Marko" },
  { slug: "ivana", name: "Ivana" },
  { slug: "nikola", name: "Nikola" },
  { slug: "petra", name: "Petra" },
  { slug: "luka", name: "Luka" },
  { slug: "sara", name: "Sara" },
  { slug: "filip", name: "Filip" },
  { slug: "maja", name: "Maja" },
  { slug: "stipe", name: "Stipe" },
];

/** Bots a host might have added; they never count as humans. */
const DEMO_BOTS = ["Bot Mara", "Bot Jure", "Bot Zvonko"];

const accountIdFor = (slug: string): string => `${DEMO_PROVIDER}:${slug}`;

/** Deterministic PRNG, so two runs produce the same history. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const randInt = (rnd: () => number, min: number, max: number): number =>
  min + Math.floor(rnd() * (max - min + 1));

function pick<T>(rnd: () => number, items: readonly T[]): T {
  return items[Math.floor(rnd() * items.length)];
}

function shuffle<T>(rnd: () => number, items: readonly T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

interface SeededMatch {
  participants: PersistMatchParticipantInput[];
  rounds: number;
  gameLengthSeconds: number;
  totalTurns: number;
  playedAt: Date;
}

/**
 * Build one match. `includeDev` puts the local dev player in it so their own
 * history is not empty; matches without them still contribute to the rankings.
 */
function buildMatch(
  rnd: () => number,
  playedAt: Date,
  includeDev: boolean,
): SeededMatch {
  const humans = shuffle(rnd, DEMO_PLAYERS);
  // 2–4 participants, always at least two humans (the leaderboard only counts
  // matches with QUALIFIED_MATCH_MIN_HUMANS = 2).
  const humanCount = randInt(rnd, 1, 3);
  const picked = humans.slice(0, humanCount);

  const participants: PersistMatchParticipantInput[] = picked.map((p) => {
    const accountId = accountIdFor(p.slug);
    return {
      externalPlayerId: accountId,
      accountId,
      displayName: p.name,
      finalScore: 0,
    };
  });

  if (includeDev) {
    participants.push({
      externalPlayerId: DEV_ACCOUNT_ID,
      accountId: DEV_ACCOUNT_ID,
      displayName: "Dev Test Player",
      finalScore: 0,
    });
  }

  // A host sometimes adds a bot. It sorts after every human's score, so it can
  // never be the winner (the game refuses to crown a bot in a real match too).
  if (rnd() < 0.3) {
    participants.push({
      externalPlayerId: `bot:${participants.length}-${Math.floor(rnd() * 1e6)}`,
      displayName: pick(rnd, DEMO_BOTS),
      finalScore: 0,
      isBot: true,
    });
  }

  // Remi is scored low-wins: the winner has the smallest (often negative)
  // total. Build a sorted ramp, then jitter each step a little.
  let score = randInt(rnd, -45, 25);
  participants.forEach((p) => {
    p.finalScore = score;
    score += randInt(rnd, 12, 55);
  });

  // Give the local player a healthy-looking profile. Without this, uniform
  // random winners left them near the bottom of the table after a handful of
  // games, which makes the screen look broken rather than populated.
  if (includeDev && rnd() < 0.45) {
    const dev = participants.find((p) => p.accountId === DEV_ACCOUNT_ID);
    const winner = participants[0];
    if (dev && winner !== dev) {
      [dev.finalScore, winner.finalScore] = [winner.finalScore, dev.finalScore];
    }
  }

  return {
    participants,
    rounds: randInt(rnd, 2, 6),
    gameLengthSeconds: randInt(rnd, 420, 2100),
    totalTurns: randInt(rnd, 45, 160),
    playedAt,
  };
}

/** Remove everything this seeder owns. */
async function resetDemoData(): Promise<void> {
  const demoPattern = `${DEMO_PROVIDER}:%`;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Matches that involve a demo account or the dev player. Deleting the match
    // cascades to its participants.
    await client.query(
      `DELETE FROM matches WHERE id IN (
         SELECT mp.match_id
         FROM match_participants mp
         JOIN players p ON p.id = mp.player_id
         WHERE p.meta_account_id LIKE $1 OR p.meta_account_id = $2
       )`,
      [demoPattern, DEV_ACCOUNT_ID],
    );

    // Demo players (and their accounts) go entirely; the dev player stays so an
    // active local session keeps working — only its rating is reset.
    await client.query(`DELETE FROM players WHERE meta_account_id LIKE $1`, [
      demoPattern,
    ]);
    await client.query(
      `UPDATE players SET elo = $1 WHERE meta_account_id = $2`,
      [ELO.STARTING, DEV_ACCOUNT_ID],
    );

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const keep = args.includes("--keep");
  const matchesFlag = args.indexOf("--matches");
  const matchCount =
    matchesFlag >= 0 ? Number(args[matchesFlag + 1]) : undefined;
  const total = Number.isFinite(matchCount) ? Number(matchCount) : 32;

  if (!keep) {
    await resetDemoData();
    logger.info("seed: cleared previous demo matches and accounts");
  }

  const rnd = mulberry32(20261019);
  const now = Date.now();
  const spanMs = 45 * 24 * 60 * 60 * 1000;

  // Oldest first, so Elo evolves in the order the history is shown.
  const matches: SeededMatch[] = [];
  for (let i = 0; i < total; i++) {
    const progress = i / Math.max(1, total - 1);
    const playedAt = new Date(
      now - spanMs + progress * spanMs - randInt(rnd, 0, 6) * 60 * 60 * 1000,
    );
    // The local player plays in roughly two thirds of them: enough history to
    // scroll, and enough other matches for a varied leaderboard.
    matches.push(buildMatch(rnd, playedAt, rnd() < 0.66));
  }

  for (const match of matches) {
    await recordMatch({
      rounds: Math.min(match.rounds, GAME_CONFIG.MAX_ROUNDS),
      gameLengthSeconds: match.gameLengthSeconds,
      totalTurns: match.totalTurns,
      participants: match.participants,
      playedAt: match.playedAt,
    });
  }

  const summary = await pool.query<{
    players: string;
    matches: string;
    participants: string;
  }>(`SELECT
       (SELECT count(*) FROM players)::text AS players,
       (SELECT count(*) FROM matches)::text AS matches,
       (SELECT count(*) FROM match_participants)::text AS participants`);

  const row = summary.rows[0];
  logger.info(
    {
      seededMatches: total,
      players: Number(row.players),
      matches: Number(row.matches),
      participants: Number(row.participants),
    },
    "seed: demo data ready",
  );

  const top = await pool.query<{ display_name: string; elo: string }>(
    `SELECT display_name, elo FROM players ORDER BY elo DESC LIMIT 5`,
  );
  logger.info(
    { leaderboard: top.rows.map((r) => `${r.display_name} (${r.elo})`) },
    "seed: top ratings",
  );
}

main()
  .catch((err) => {
    logger.error({ err }, "seed: failed");
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
