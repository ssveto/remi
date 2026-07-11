// server/src/db/elo.ts
import { ELO, QUALIFIED_MATCH_MIN_HUMANS } from "../../../shared/constants/game-config";

export interface ParticipantForElo {
  playerId: string | null;   // authed human's players.id; null = guest or bot
  position: number;          // 1 = winner (lowest finalScore); may be non-distinct if upstream ties
  isBot: boolean;
}

export interface EloUpdate {
  playerId: string;          // authed humans only
  delta: number;             // INTEGER, derived from newRating - oldRating (no float drift)
  newRating: number;         // integer, clamped ≥ 100
}

const clamp = (v: number, min: number, max: number) =>
  Math.max(min, Math.min(max, v));

/**
 * Compute Elo updates for a single completed match.
 *
 * Position-based multiplayer Elo with difficulty-weighted K-factor.
 *
 * Authed-humans-only policy:
 *   - Qualification guard (≥ QUALIFIED_MATCH_MIN_HUMANS) counts ONLY authenticated
 *     humans (playerId !== null). This blocks the 1v1 self-farming exploit where
 *     an authed player opens an incognito guest window to farm Elo.
 *   - humansWeight difficulty multiplier also counts authed humans only, so a
 *     2-auth + 2-guest match earns the SAME swing as a 2-auth match (guests do
 *     not raise the difficulty multiplier). Prevents throw-guest farming.
 *
 * Ties:
 *   If upstream ever emits shared positions (e.g. [1, 2, 2, 4]), they are
 *   pre-normalised via standard fractional ranking (→ [1, 2.5, 2.5, 4]) so the
 *   actual-scores sum matches the expected sum and zero-sum balance holds.
 *   Today recordMatch emits distinct sequential positions, so this is a no-op.
 *
 * Persistence contract:
 *   delta is an INTEGER derived as newRating - oldRating. Since oldRating is
 *   always an integer (DB column or ELO constant), delta + oldRating === newRating
 *   holds exactly. Store both as-is; no separate rounding at write time.
 */
export function computeEloUpdates(
  participants: ParticipantForElo[],
  ratingsByPlayerId: Map<string, number>,
  totalRounds: number,
): EloUpdate[] {
  const N = participants.length;
  if (N < 2) return [];

  // Authed-humans-only count — used for qualification AND weight.
  // (playerId !== null implies authed human; bots and guests both have null.)
  const humanCountAuthed = participants.filter((p) => p.playerId !== null).length;
  if (humanCountAuthed < QUALIFIED_MATCH_MIN_HUMANS) return [];

  // Fractional ranking for any shared positions (defensive; no-op today).
  const avgPosByParticipant = new Map<number, number>();
  const positions = participants.map((p) => p.position);
  const seen = new Set<number>();
  for (const pos of positions) {
    if (seen.has(pos)) continue;
    seen.add(pos);
    const ties = positions.filter((x) => x === pos);
    // If pos=2 appears twice in a [1,2,2,4] field, ties occupy "slots" 2 and 3.
    const firstSlot = positions.filter((x) => x < pos).length + 1;
    const lastSlot = firstSlot + ties.length - 1;
    const avg = (firstSlot + lastSlot) / 2; // 2.5 in the example
    avgPosByParticipant.set(pos, avg);
  }
  // Use fractional slot as the actual-placement input (slot is 1-indexed, distinct).
  // scoreFor then maps slot → score in [0,1] linearly.

  // Difficulty weights
  const roundsWeight = clamp(
    totalRounds / ELO.REFERENCE_ROUNDS,
    0.5,
    ELO.MAX_ROUNDS_CAP / ELO.REFERENCE_ROUNDS,
  );
  const humansWeight = 1 + (humanCountAuthed - 2) * 0.15; // 2 authed=1.0, 3=1.15, 4=1.3…
  const K = ELO.K_BASE * roundsWeight * humansWeight;

  // Resolve each participant's input rating for the field math.
  // Authed human → persisted rating (default STARTING if missing from map)
  // Guest (playerId null, !isBot) → UNRATED_RATING (never persisted)
  // Bot    (playerId null, isBot)  → BOT_RATING (same value; flat)
  const rated = participants.map((p) => {
    const r =
      p.playerId != null
        ? ratingsByPlayerId.get(p.playerId) ?? ELO.STARTING
        : p.isBot
          ? ELO.BOT_RATING
          : ELO.UNRATED_RATING;
    return { ...p, rating: r };
  });

  // Linear placement-score from fractional slot: slot 1 → 1.0, slot N → 0.0.
  const scoreFor = (slot: number) => 1 - (slot - 1) / (N - 1);

  const updates: EloUpdate[] = [];
  for (const me of rated) {
    // Average opponent rating = mean of all OTHER participants' input ratings.
    let sumOpp = 0;
    for (const other of rated) {
      if (other === me) continue;
      sumOpp += other.rating;
    }
    const oppAvg = sumOpp / (N - 1);

    const expected = 1 / (1 + Math.pow(10, (oppAvg - me.rating) / 400));
    const slot = avgPosByParticipant.get(me.position) ?? me.position;
    const actual = scoreFor(slot);
    const floatDelta = K * (actual - expected);

    if (me.playerId != null) {
      // Integer arithmetic: derive delta FROM the rating change so the two
      // never drift apart. me.rating is an int (DB column or ELO constant).
      const newRating = Math.max(100, Math.round(me.rating + floatDelta));
      const intDelta = newRating - me.rating;
      updates.push({ playerId: me.playerId, delta: intDelta, newRating });
    }
  }
  return updates;
}
