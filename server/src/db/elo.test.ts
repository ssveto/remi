// server/src/db/elo.test.ts
import { computeEloUpdates, ParticipantForElo } from "./elo";
import { ELO } from "../../../shared/constants/game-config";

describe("computeEloUpdates", () => {
  const mk = (
    playerId: string | null,
    position: number,
    isBot = false,
  ): ParticipantForElo => ({ playerId, position, isBot });

  // ---------------------------------------------------------------- helpers
  const evenRating = (ids: string[]) =>
    new Map(ids.map((id) => [id, ELO.STARTING]));

  // ------------------------------------------------------------------ 2P --
  it("2P even rating — winner gains what loser loses (zero-sum within field)", () => {
    const r = evenRating(["a", "b"]);
    const out = computeEloUpdates(
      [mk("a", 1), mk("b", 2)],
      r,
      ELO.REFERENCE_ROUNDS, // weight = 1.0
    );
    expect(out).toHaveLength(2);
    const w = out.find((u) => u.playerId === "a")!;
    const l = out.find((u) => u.playerId === "b")!;
    expect(w.delta).toBeCloseTo(-l.delta, 6);
    // For even rating, expected = 0.5 each, K=32, so d />
    expect(w.delta).toBeCloseTo(16, 0);
  });

  it("2P winner has higher rating → smaller gain (and bigger loss for upset)", () => {
    const r = new Map([
      ["a", 1400],
      ["b", 1000],
    ]);
    // a (fav) beats b
    const outFav = computeEloUpdates([mk("a", 1), mk("b", 2)], r, 8);
    const fav = outFav.find((u) => u.playerId === "a")!;
    expect(fav.delta).toBeLessThan(16); // less than even-rating case
    expect(fav.delta).toBeGreaterThan(0);

    // upset: b (low) beats a (high)
    const outUp = computeEloUpdates([mk("b", 1), mk("a", 2)], r, 8);
    const up = outUp.find((u) => u.playerId === "b")!;
    expect(up.delta).toBeGreaterThan(16); // bigger reward for upset
  });

  // ------------------------------------------------------------------ 4P --
  it("4P positions scale linearly — 1st > 2nd > 3rd > 4th delta", () => {
    const r = evenRating(["a", "b", "c", "d"]);
    const out = computeEloUpdates(
      [mk("a", 1), mk("b", 2), mk("c", 3), mk("d", 4)],
      r,
      8,
    );
    const byPos = [1, 2, 3, 4].map((pos) =>
      out.find((u) => u.playerId === ["a", "b", "c", "d"][pos - 1])!.delta,
    );
    expect(byPos[0]).toBeGreaterThan(byPos[1]);
    expect(byPos[1]).toBeGreaterThan(byPos[2]);
    expect(byPos[2]).toBeGreaterThan(byPos[3]);
    // 1st and 2nd positive, 3rd/4th negative (with even ratings)
    expect(byPos[0]).toBeGreaterThan(0);
    expect(byPos[3]).toBeLessThan(0);
  });

  // ------------------------------------------------------ weight scaling --
  it("roundsWeight: doubling rounds approximately doubles the delta", () => {
    const r = evenRating(["a", "b"]);
    const out8 = computeEloUpdates([mk("a", 1), mk("b", 2)], r, 8);
    const out16 = computeEloUpdates([mk("a", 1), mk("b", 2)], r, 16);
    // 16 rounds capped at MAX_ROUNDS_CAP (15) → weight 1.875, vs 1.0 at 8
    expect(out16[0].delta).toBeGreaterThan(out8[0].delta * 1.5);
    expect(out16[0].delta).toBeLessThan(out8[0].delta * 2.2);
  });

  it("humansWeight: 4 humans → bigger swing than 2 humans", () => {
    const r4 = evenRating(["a", "b", "c", "d"]);
    const out4 = computeEloUpdates(
      [mk("a", 1), mk("b", 2), mk("c", 3), mk("d", 4)],
      r4,
      8,
    );
    const r2 = evenRating(["a", "b"]);
    const out2 = computeEloUpdates([mk("a", 1), mk("b", 2)], r2, 8);
    // Compare the 1st-place delta. 4P weight = 1.3, 2P = 1.0, but 4P also
    // has positional scoring, so compare the *absolute magnitude* of 1st.
    expect(Math.abs(out4[0].delta)).toBeGreaterThan(Math.abs(out2[0].delta));
  });
  it("guests don't raise humansWeight — 4-auth swing > 2-auth+2-guest swing", () => {
      // Same 4-player positions [1,2,3,4], same ratings (all = STARTING for field math),
      // but one has 4 authed playerIds, the other has 2 authed + 2 guests.
      const r4auth = evenRating(["a", "b", "c", "d"]);
      const out4auth = computeEloUpdates(
        [mk("a", 1), mk("b", 2), mk("c", 3), mk("d", 4)],
        r4auth,
        8,
      );
      const r2auth = evenRating(["a", "b"]);
      const outMixed = computeEloUpdates(
        [mk("a", 1), mk("b", 2), mk(null, 3, false), mk(null, 4, false)],
        r2auth,
        8,
      );
      // 4-auth humansWeight=1.3 vs 2-auth+guests humansWeight=1.0 → bigger K
      // → bigger swing for the same positional outcome. Compare 1st-place |delta|.
      expect(Math.abs(out4auth[0].delta)).toBeGreaterThan(Math.abs(outMixed[0].delta));
    });
  it("self-farm block — 1 authed + 1 guest is NOT qualified (no updates)", () => {
      const r = new Map([["a", 1000]]);
      const out = computeEloUpdates(
        [mk("a", 1), mk(null, 2, false)], // one authed, one guest
        r,
        8,
      );
      expect(out).toEqual([]);
    });

    it("self-farm block — 1 authed + 3 bots is NOT qualified (no updates)", () => {
      const r = new Map([["a", 1000]]);
      const out = computeEloUpdates(
        [mk("a", 1), mk(null, 2, true), mk(null, 3, true), mk(null, 4, true)],
        r,
        8,
      );
      expect(out).toEqual([]);
    });

    it("2 authed + 1 guest IS qualified — real game with a guest counts", () => {
      const r = evenRating(["a", "b"]);
      const out = computeEloUpdates(
        [mk("a", 1), mk("b", 2), mk(null, 3, false)],
        r,
        8,
      );
      expect(out).toHaveLength(2);
      expect(out.every((u) => ["a", "b"].includes(u.playerId))).toBe(true);
    });

  // ---------------------------------------------------------- bot rules --
  it("solo-vs-bots — no Elo updates (qualified-match guard)", () => {
    const out = computeEloUpdates(
      [mk("a", 1), mk(null, 2, true), mk(null, 3, true)],
      evenRating(["a"]),
      8,
    );
    expect(out).toEqual([]);
  });

  it("mixed 2 humans + 2 bots — bots excluded from updates; humans rated", () => {
    const r = new Map([
      ["a", 1000],
      ["b", 1000],
    ]);
    const out = computeEloUpdates(
      [mk("a", 1), mk("b", 2), mk(null, 3, true), mk(null, 4, true)],
      r,
      8,
    );
    expect(out).toHaveLength(2);
    expect(out.every((u) => ["a", "b"].includes(u.playerId))).toBe(true);
  });

  it("bot-only match — empty result", () => {
    const out = computeEloUpdates(
      [mk(null, 1, true), mk(null, 2, true)],
      new Map(),
      8,
    );
    expect(out).toEqual([]);
  });

  it("guest-only match — no updates persisted (guests have null playerId)", () => {
    const out = computeEloUpdates(
      [mk(null, 1, false), mk(null, 2, false)],
      new Map(),
      8,
    );
    // humansCount = 2 (guests are humans, count toward qualified-match),
    // but both have null playerId → no updates returned.
    expect(out).toEqual([]);
  });

  it("delta is integer and delta + oldRating === newRating (no float drift)", () => {
     const r = new Map([["a", 1000], ["b", 1400]]); // uneven → non-integer floatDelta
     const out = computeEloUpdates([mk("b", 1), mk("a", 2)], r, 13); // odd rounds
     for (const u of out) {
       expect(Number.isInteger(u.delta)).toBe(true);
       expect(Number.isInteger(u.newRating)).toBe(true);
       const oldRating = u.playerId === "a" ? 1000 : 1400;
       expect(oldRating + u.delta).toBe(u.newRating);
     }
   });

  it("shared positions are fractional-ranked — no zero-sum inflation", () => {
      // Simulate a 3-player field with positions [1, 2, 2] (synthetic tie for 2nd/3rd).
      const r = evenRating(["a", "b", "c"]);
      const out = computeEloUpdates(
        [mk("a", 1), mk("b", 2), mk("c", 2)],
        r,
        8,
      );
      // Even ratings → each expected = 0.5, sum expected = 1.5.
      // With fractional ranking: a slot=1 → S=1.0; b,c slots=2.5 → S=0.25 each.
      // Sum actual = 1.0 + 0.25 + 0.25 = 1.5 → matches expected → zero net inflation.
      const sumDeltas = out.reduce((s, u) => s + u.delta, 0);
      expect(Math.abs(sumDeltas)).toBeLessThan(1); // ~zero-sum across authed field
    });
  // ----------------------------------------------------------- clamp ----
  it("newRating never drops below 100", () => {
    const r = new Map([["a", 105], ["b", 2000]]);
    const out = computeEloUpdates([mk("b", 1), mk("a", 2)], r, 15);
    const a = out.find((u) => u.playerId === "a")!;
    expect(a.newRating).toBeGreaterThanOrEqual(100);
  });

  it("totalRounds below 4 clamps to roundsWeight 0.5", () => {
    const r = evenRating(["a", "b"]);
    const out2 = computeEloUpdates([mk("a", 1), mk("b", 2)], r, 2);
    const out4 = computeEloUpdates([mk("a", 1), mk("b", 2)], r, 4);
    expect(out2[0].delta).toBeCloseTo(out4[0].delta, 6);
  });
});
