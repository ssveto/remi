// shared/AI/ai-player.candidates.equivalence.test.ts
//
// Guards the structured-generation rewrite of findAllValidCandidates. The old
// enumeration walked every 3..6 card subset and gated each on MeldValidator;
// the new generator proposes meld shapes from the hand's value/suit structure
// and still lets MeldValidator filter. This suite proves the new candidate set:
//
//   1. is a superset of the legacy set (by card-id set), and
//   2. never emits anything the validator rejects.
//
// Design note: duplicate value+suit copies are collapsed by the generator
// (structurally equivalent cards cannot co-exist inside one set or run), so the
// random hands below use unique suit+value hands — matching how the algorithm
// reasons about them.

import { AIPlayer, AIDifficulty } from "./ai-player";
import { Card } from "./card";
import { MeldValidator } from "../validation/meld-validator";
import type { Suit } from "../types/card-data.types";

function card(suit: Suit, value: number, id?: string): Card {
  return new Card(suit, value, true, id);
}

function makeAI(): any {
  return new AIPlayer({
    difficulty: AIDifficulty.EXPERT,
    thinkDelay: 0,
    randomness: 0,
  }) as any;
}

/** Exact copy of AIPlayer.getCombinations (order-sensitive, as the engine uses). */
function getCombinations<T>(arr: T[], size: number): T[][] {
  if (size > arr.length) return [];
  if (size === 1) return arr.map((i) => [i]);
  const result: T[][] = [];
  for (let i = 0; i < arr.length - size + 1; i++) {
    const head = arr[i];
    const tail = getCombinations(arr.slice(i + 1), size - 1);
    tail.forEach((t) => result.push([head, ...t]));
  }
  return result;
}

/**
 * LEGACY production enumeration (the version structured generation replaces):
 * every 3..6 card subset gated directly on MeldValidator, then deduplicated by
 * card-id set.
 */
function legacyCandidates(ai: any, hand: Card[]): Card[][] {
  const candidates: any[] = [];
  const maxSize = Math.min(hand.length, 6);
  for (let size = 3; size <= maxSize; size++) {
    for (const combo of getCombinations(hand, size)) {
      if (MeldValidator.isValidSet(combo) || MeldValidator.isValidRun(combo)) {
        const score = MeldValidator.calculateMeldScore(combo);
        const type = ai.isValidSet(combo) ? "SET" : "RUN";
        candidates.push({
          cards: combo,
          score,
          type,
          efficiency: score / combo.length,
          priority: ai.calculateMeldPriority(combo, type),
          flexibility: ai.calculateMeldFlexibility(combo, hand),
        });
      }
    }
  }
  return ai
    .deduplicateCandidates(candidates)
    .map((candidate: any) => candidate.cards as Card[]);
}

function toCardArrays(candidates: any[]): Card[][] {
  return candidates.map((candidate) => candidate.cards as Card[]);
}

function cardKey(cards: Card[]): string {
  return cards
    .map((c) => c.id)
    .sort()
    .join(",");
}

/**
 * Structural key that collapses duplicate value+suit copies (and joker
 * identities), matching the generator's collapse decision. Used for hands that
 * hold several physical copies of the same card, where raw ids are not
 * interchangeable but the melds are.
 */
function normalizedKey(cards: Card[]): string {
  return cards
    .map((c) =>
      c.suit === "JOKER_RED" || c.suit === "JOKER_BLACK"
        ? "JOKER"
        : `${c.value}-${c.suit}`,
    )
    .sort()
    .join(",");
}

function hasDuplicateSuitValue(hand: Card[]): boolean {
  const seen = new Set<string>();
  for (const c of hand) {
    if (c.suit === "JOKER_RED" || c.suit === "JOKER_BLACK") continue;
    const key = `${c.value}-${c.suit}`;
    if (seen.has(key)) return true;
    seen.add(key);
  }
  return false;
}

function keysOf(melds: Card[][], duplicateFree: boolean): Set<string> {
  const key = duplicateFree ? cardKey : normalizedKey;
  return new Set(melds.map((meld) => key(meld)));
}

function isValid(meld: Card[]): boolean {
  return MeldValidator.isValidSet(meld) || MeldValidator.isValidRun(meld);
}

const battery: Array<{ name: string; hand: Card[] }> = [
  {
    name: "opening-heavy (set + run)",
    hand: [
      card("HEART", 10, "h10"),
      card("DIAMOND", 10, "d10"),
      card("SPADE", 10, "s10"),
      card("CLUB", 10, "c10"),
      card("HEART", 11, "h11"),
      card("HEART", 12, "h12"),
      card("HEART", 13, "h13"),
      card("CLUB", 2, "spare1"),
      card("CLUB", 5, "spare5"),
      card("DIAMOND", 7, "spare7"),
      card("SPADE", 9, "spare9"),
      card("CLUB", 3, "spare3"),
      card("DIAMOND", 4, "spare4"),
      card("SPADE", 8, "spare8"),
    ],
  },
  {
    name: "two disjoint sets (exercises a 6-card 3+3 split)",
    hand: [
      card("HEART", 10, "h10"),
      card("DIAMOND", 10, "d10"),
      card("SPADE", 10, "s10"),
      card("HEART", 6, "h6"),
      card("DIAMOND", 6, "d6"),
      card("SPADE", 6, "s6"),
      card("CLUB", 2, "c2"),
      card("CLUB", 3, "c3"),
    ],
  },
  {
    name: "joker-heavy",
    hand: [
      card("HEART", 9, "h9"),
      card("DIAMOND", 9, "d9"),
      card("JOKER_RED", 14, "jr"),
      card("HEART", 5, "h5"),
      card("HEART", 6, "h6"),
      card("HEART", 7, "h7"),
      card("JOKER_BLACK", 14, "jb"),
      card("CLUB", 2, "c2"),
      card("CLUB", 12, "c12"),
      card("DIAMOND", 13, "d13"),
      card("SPADE", 14, "s14"),
      card("CLUB", 8, "c8"),
      card("DIAMOND", 11, "d11"),
      card("SPADE", 3, "s3"),
    ],
  },
  {
    name: "run present but out of order (positional run check)",
    hand: [
      card("HEART", 12, "h12"),
      card("HEART", 10, "h10"),
      card("HEART", 13, "h13"),
      card("HEART", 11, "h11"),
      card("CLUB", 2, "c2"),
      card("CLUB", 7, "c7"),
      card("SPADE", 4, "s4"),
      card("DIAMOND", 9, "d9"),
    ],
  },
  {
    name: "duplicate suit within a value (invalid set)",
    hand: [
      card("HEART", 10, "h10a"),
      card("HEART", 10, "h10b"),
      card("DIAMOND", 10, "d10"),
      card("SPADE", 10, "s10"),
      card("CLUB", 3, "c3"),
      card("CLUB", 4, "c4"),
      card("SPADE", 9, "s9"),
      card("DIAMOND", 6, "d6"),
    ],
  },
  {
    name: "scattered (no melds)",
    hand: [
      card("HEART", 2, "h2"),
      card("DIAMOND", 5, "d5"),
      card("CLUB", 8, "c8"),
      card("SPADE", 11, "s11"),
      card("HEART", 13, "h13"),
      card("CLUB", 3, "c3"),
      card("DIAMOND", 9, "d9"),
      card("SPADE", 4, "s4"),
      card("HEART", 6, "h6"),
      card("CLUB", 12, "c12"),
      card("DIAMOND", 14, "d14"),
      card("SPADE", 7, "s7"),
      card("HEART", 9, "h9"),
      card("CLUB", 5, "c5"),
    ],
  },
  {
    name: "run built from a joker",
    hand: [
      card("SPADE", 4, "s4"),
      card("SPADE", 5, "s5"),
      card("JOKER_RED", 14, "jr"),
      card("SPADE", 7, "s7"),
      card("HEART", 3, "h3"),
      card("CLUB", 3, "c3"),
      card("DIAMOND", 3, "d3"),
      card("HEART", 9, "h9"),
    ],
  },
  {
    name: "hand of 15 (post-draw size)",
    hand: [
      card("HEART", 10, "h10"),
      card("DIAMOND", 10, "d10"),
      card("SPADE", 10, "s10"),
      card("CLUB", 10, "c10"),
      card("HEART", 11, "h11"),
      card("HEART", 12, "h12"),
      card("HEART", 13, "h13"),
      card("CLUB", 2, "c2"),
      card("CLUB", 5, "c5"),
      card("DIAMOND", 7, "d7"),
      card("SPADE", 9, "s9"),
      card("CLUB", 3, "c3"),
      card("DIAMOND", 4, "d4"),
      card("SPADE", 8, "s8"),
      card("HEART", 6, "h6"),
    ],
  },
];

const SUITS: Suit[] = ["HEART", "DIAMOND", "CLUB", "SPADE"];

/** Deterministic duplicate-free random hand (14 or 15 cards). */
function makeRandomHand(rng: () => number, size: number): Card[] {
  const pool: Card[] = [];
  for (const suit of SUITS) {
    for (let value = 1; value <= 13; value++) {
      pool.push(card(suit, value));
    }
  }
  pool.push(card("JOKER_RED", 14, "jr"));
  pool.push(card("JOKER_BLACK", 14, "jb"));

  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, size);
}

function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

describe("duplicate cards from a multi-deck shoe", () => {
  function makeAI(): any {
    return new AIPlayer({
      difficulty: AIDifficulty.EXPERT,
      thinkDelay: 0,
      randomness: 0,
    }) as any;
  }

  it("offers a set using the second copy of a card", async () => {
    // Two physical HEART-5s. A set can only hold one, so the generators used to
    // collapse them to the first copy — and if that copy was needed by a run,
    // the whole set+run combination was invisible.
    const hand = [
      card("HEART", 5, "h5-a"),
      card("HEART", 5, "h5-b"),
      card("HEART", 6, "h6"),
      card("HEART", 7, "h7"),
      card("DIAMOND", 5, "d5"),
      card("CLUB", 5, "c5"),
    ];

    const candidates = await makeAI().findAllValidCandidates(hand);
    const setWithSecondCopy = candidates.some((candidate: any) =>
      candidate.cards.some((c: any) => c.id === "h5-b"),
    );

    expect(setWithSecondCopy).toBe(true);
  });

  it("melds both copies of a duplicated card in one plan", async () => {
    const hand = [
      card("HEART", 5, "h5-a"),
      card("HEART", 5, "h5-b"),
      card("HEART", 6, "h6"),
      card("HEART", 7, "h7"),
      card("DIAMOND", 5, "d5"),
      card("CLUB", 5, "c5"),
      card("SPADE", 9, "s9"),
      card("SPADE", 10, "s10"),
      card("SPADE", 11, "s11"),
    ];

    const solution = await makeAI().solveHandWithValidation(hand, {}, 0);
    const melded = new Set(solution.melds.flat().map((c: any) => c.id));

    // One HEART-5 in the run, the other in the set: 9 of 9 cards melded.
    expect(melded.has("h5-a")).toBe(true);
    expect(melded.has("h5-b")).toBe(true);
    expect(solution.remainingCards).toHaveLength(0);
  });
});

describe("findAllValidCandidates structured generation", () => {
  for (const { name, hand } of battery) {
    it(`is a strict candidate superset on the battery: ${name}`, async () => {
      const ai = makeAI();
      const newMelds = toCardArrays(await ai.findAllValidCandidates(hand));
      const oldMelds = legacyCandidates(ai, hand);

      const duplicateFree = !hasDuplicateSuitValue(hand);
      const key = duplicateFree ? cardKey : normalizedKey;
      const newKeys = keysOf(newMelds, duplicateFree);
      for (const meld of oldMelds) {
        expect(newKeys.has(key(meld))).toBe(true);
      }

      for (const meld of newMelds) {
        expect(isValid(meld)).toBe(true);
      }
    });
  }

  it("produces melds for a hand that clearly holds some", async () => {
    const ai = makeAI();
    const candidates = await ai.findAllValidCandidates(battery[0].hand);
    expect(candidates.length).toBeGreaterThan(0);
  });

  it("finds a shuffled run the legacy order-sensitive scan misses", async () => {
    // Heart 5,6,7 are in the hand out of order; the subset scan only sees the
    // run when the cards happen to be physically consecutive.
    const hand = [
      card("HEART", 7, "h7"),
      card("HEART", 5, "h5"),
      card("HEART", 6, "h6"),
      card("CLUB", 2, "c2"),
      card("DIAMOND", 9, "d9"),
      card("SPADE", 3, "s3"),
      card("CLUB", 8, "c8"),
      card("DIAMOND", 12, "d12"),
    ];

    const ai = makeAI();
    const newKeys = keysOf(
      toCardArrays(await ai.findAllValidCandidates(hand)),
      true,
    );
    const oldKeys = keysOf(legacyCandidates(ai, hand), true);

    const shuffledRun = cardKey([
      card("HEART", 5, "h5"),
      card("HEART", 6, "h6"),
      card("HEART", 7, "h7"),
    ]);
    expect(newKeys.has(shuffledRun)).toBe(true);
    expect(oldKeys.has(shuffledRun)).toBe(false);
  });

  it("dominates the legacy set over thousands of random hands", async () => {
    const rng = makeRng(0xc0ffee);
    const iterations = 1500;

    for (let i = 0; i < iterations; i++) {
      const ai = makeAI();
      const hand = makeRandomHand(rng, i % 2 === 0 ? 14 : 15);

      const newMelds = toCardArrays(await ai.findAllValidCandidates(hand));
      const newKeys = keysOf(newMelds, true);

      for (const meld of newMelds) {
        if (!isValid(meld)) {
          throw new Error(
            `Invalid new candidate: ${meld.map((c) => c.id).join(",")}`,
          );
        }
      }

      for (const meld of legacyCandidates(ai, hand)) {
        if (!newKeys.has(cardKey(meld))) {
          throw new Error(
            `Legacy candidate missing from new set: ${meld
              .map((c) => c.id)
              .join(",")}`,
          );
        }
      }
    }
  });
});
