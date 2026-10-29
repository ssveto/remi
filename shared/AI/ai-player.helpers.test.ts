// shared/AI/ai-player.helpers.test.ts
//
// Focused unit coverage for AIPlayer's pure decision helpers. These are the
// building blocks of the AI (meld detection, scoring, discard selection,
// opponent modelling) and were previously almost entirely untested. Private
// methods are reached through the instance, matching the existing test style.
import { AIPlayer, AIDifficulty } from "./ai-player";
import { Card } from "./card";
import type { Suit } from "../types/card-data.types";

function c(suit: Suit, value: number, id?: string): Card {
  return new Card(suit, value, true, id);
}

function makeAI(
  overrides: Partial<{ difficulty: AIDifficulty; randomness: number }> = {},
): any {
  return new AIPlayer({
    difficulty: overrides.difficulty ?? AIDifficulty.EXPERT,
    thinkDelay: 0,
    randomness: overrides.randomness ?? 0,
  }) as any;
}

describe("AIPlayer.getCardPoints / getCardKey / isJoker", () => {
  const ai = makeAI();

  test("scores aces, faces, numbers, and jokers consistently", () => {
    expect(ai.getCardPoints(c("HEART", 1, "a"))).toBe(10); // Ace
    expect(ai.getCardPoints(c("HEART", 5, "n5"))).toBe(5);
    expect(ai.getCardPoints(c("HEART", 10, "n10"))).toBe(10);
    expect(ai.getCardPoints(c("HEART", 11, "j"))).toBe(10);
    expect(ai.getCardPoints(c("HEART", 13, "k"))).toBe(10);
    expect(ai.getCardPoints(c("HEART", 14, "hi"))).toBe(10);
    expect(ai.getCardPoints(c("JOKER_RED", 14, "jok"))).toBe(25);
  });

  test("card keys collapse all jokers and key regular cards by value-suit", () => {
    expect(ai.getCardKey(c("JOKER_RED", 14, "r"))).toBe("JOKER");
    expect(ai.getCardKey(c("JOKER_BLACK", 14, "b"))).toBe("JOKER");
    expect(ai.getCardKey(c("SPADE", 9, "s9"))).toBe("9-SPADE");
  });

  test("isJoker only matches the two joker suits", () => {
    expect(ai.isJoker(c("JOKER_RED", 14))).toBe(true);
    expect(ai.isJoker(c("JOKER_BLACK", 14))).toBe(true);
    expect(ai.isJoker(c("HEART", 14))).toBe(false);
  });
});

describe("AIPlayer.getCombinations", () => {
  const ai = makeAI();

  test("enumerates combinations of the requested size without repetition", () => {
    expect(ai.getCombinations([1, 2, 3], 2)).toEqual([
      [1, 2],
      [1, 3],
      [2, 3],
    ]);
    expect(ai.getCombinations([1, 2, 3], 3)).toEqual([[1, 2, 3]]);
    expect(ai.getCombinations([1, 2, 3], 4)).toEqual([]);
  });

  test("size 1 returns singletons; empty input returns empty", () => {
    expect(ai.getCombinations(["x", "y"], 1)).toEqual([["x"], ["y"]]);
    expect(ai.getCombinations([], 2)).toEqual([]);
  });
});

describe("AIPlayer.isValidSet", () => {
  const ai = makeAI();

  test("accepts three/four same-value cards of distinct suits", () => {
    expect(
      ai.isValidSet([
        c("HEART", 10, "h"),
        c("CLUB", 10, "c"),
        c("SPADE", 10, "s"),
      ]),
    ).toBe(true);
    expect(
      ai.isValidSet([
        c("HEART", 10, "h"),
        c("CLUB", 10, "c"),
        c("SPADE", 10, "s"),
        c("DIAMOND", 10, "d"),
      ]),
    ).toBe(true);
  });

  test("accepts a single joker substitute", () => {
    expect(
      ai.isValidSet([
        c("HEART", 7, "h"),
        c("CLUB", 7, "c"),
        c("DIAMOND", 7, "d"),
        c("JOKER_RED", 14, "j"),
      ]),
    ).toBe(true);
  });

  test("rejects two jokers, too few cards, duplicate suits, and mixed values", () => {
    expect(
      ai.isValidSet([
        c("HEART", 5, "h"),
        c("CLUB", 5, "c"),
        c("JOKER_RED", 14, "j1"),
        c("JOKER_BLACK", 14, "j2"),
      ]),
    ).toBe(false);
    expect(ai.isValidSet([c("HEART", 5, "h"), c("CLUB", 5, "c")])).toBe(false);
    expect(
      ai.isValidSet([
        c("HEART", 8, "h1"),
        c("HEART", 8, "h2"),
        c("CLUB", 8, "c"),
      ]),
    ).toBe(false);
    expect(
      ai.isValidSet([
        c("HEART", 8, "h"),
        c("CLUB", 9, "c"),
        c("SPADE", 10, "s"),
      ]),
    ).toBe(false);
  });

  test("rejects an all-joker selection", () => {
    expect(
      ai.isValidSet([
        c("JOKER_RED", 14, "j1"),
        c("JOKER_BLACK", 14, "j2"),
        c("JOKER_RED", 14, "j3"),
      ]),
    ).toBe(false);
  });
});

describe("AIPlayer.isValidRun / validatePositionalRun", () => {
  const ai = makeAI();

  test("accepts ascending and descending same-suit runs", () => {
    expect(
      ai.isValidRun([
        c("HEART", 5, "h5"),
        c("HEART", 6, "h6"),
        c("HEART", 7, "h7"),
      ]),
    ).toBe(true);
    expect(
      ai.isValidRun([
        c("HEART", 7, "h7"),
        c("HEART", 6, "h6"),
        c("HEART", 5, "h5"),
      ]),
    ).toBe(true);
  });

  test("accepts Ace-low and Ace-high runs and rejects wrap-around", () => {
    expect(
      ai.isValidRun([
        c("HEART", 1, "a"),
        c("HEART", 2, "h2"),
        c("HEART", 3, "h3"),
      ]),
    ).toBe(true);
    expect(
      ai.isValidRun([
        c("HEART", 11, "j"),
        c("HEART", 12, "q"),
        c("HEART", 13, "k"),
        c("HEART", 1, "a"),
      ]),
    ).toBe(true);
    // K, A, 2 cannot be a run (no wrap-around).
    expect(
      ai.isValidRun([
        c("HEART", 13, "k"),
        c("HEART", 1, "a"),
        c("HEART", 2, "h2"),
      ]),
    ).toBe(false);
  });

  test("rejects mixed suits", () => {
    expect(
      ai.isValidRun([
        c("HEART", 5, "h5"),
        c("CLUB", 6, "c6"),
        c("HEART", 7, "h7"),
      ]),
    ).toBe(false);
  });

  test("fills an internal gap with a joker", () => {
    expect(
      ai.isValidRun([
        c("HEART", 5, "h5"),
        c("JOKER_RED", 14, "j"),
        c("HEART", 7, "h7"),
      ]),
    ).toBe(true);
  });

  test("run proposals never put a joker past either end of the deck", () => {
    // This is what actually reached the table: the planner emits the reversed
    // order for windows that only validate descending, and the old end-joker
    // bounds were ascending-only, so 2,A,Joker (2,1,0) was laid as a run.
    const ai = makeAI();
    const hand = [
      c("HEART", 1, "a"),
      c("HEART", 2, "h2"),
      c("JOKER_RED", 14, "j"),
    ];

    const proposals: Card[][] = ai.generateRunProposals(hand);
    const valueOrders = proposals.map((meld) =>
      meld.map((card: Card) => card.value),
    );

    // The window with a joker below the Ace (0,A,2) is invalid ascending; the
    // reversed order it fell back to, [2,A,joker], must not be proposed either.
    expect(valueOrders).not.toContainEqual([2, 1, 14]);
    // The ascending order A,2,Joker (A,2,3) is the legitimate play.
    expect(valueOrders).toContainEqual([1, 2, 14]);
  });

  test("validatePositionalRun rejects a direction flip", () => {
    // 5, 6, then back down to 5 is not a monotonic run.
    expect(
      ai.validatePositionalRun([
        c("HEART", 5, "h5"),
        c("HEART", 6, "h6"),
        c("HEART", 5, "h5b"),
      ]),
    ).toBe(false);
  });
});

describe("AIPlayer.score helpers", () => {
  const ai = makeAI();

  test("calculateDeadwood sums card points", () => {
    expect(
      ai.calculateDeadwood([
        c("HEART", 5, "5"),
        c("SPADE", 13, "k"),
        c("JOKER_RED", 14, "j"),
      ]),
    ).toBe(5 + 10 + 25);
    expect(ai.calculateDeadwood([])).toBe(0);
  });

  test("evaluateCardSynergyAdvanced rewards same-value and adjacent same-suit cards", () => {
    expect(ai.evaluateCardSynergyAdvanced(c("JOKER_RED", 14, "j"), [])).toBe(
      100,
    );
    // H5 next to H6 and H7: +15 (dist 1) + 8 (dist 2).
    expect(
      ai.evaluateCardSynergyAdvanced(c("HEART", 5, "h5"), [
        c("HEART", 5, "h5"),
        c("HEART", 6, "h6"),
        c("HEART", 7, "h7"),
      ]),
    ).toBe(23);
    // H5 with two other 5s: 2*12 + 20 bonus.
    expect(
      ai.evaluateCardSynergyAdvanced(c("HEART", 5, "h5"), [
        c("HEART", 5, "h5"),
        c("CLUB", 5, "c5"),
        c("DIAMOND", 5, "d5"),
      ]),
    ).toBe(44);
  });

  test("evaluateFuturePotential rewards pairs and near cards", () => {
    expect(
      ai.evaluateFuturePotential(c("HEART", 5, "h5"), [
        c("HEART", 5, "h5"),
        c("CLUB", 5, "c5"),
        c("DIAMOND", 5, "d5"),
      ]),
    ).toBe(25); // 2*5 + 15
    expect(
      ai.evaluateFuturePotential(c("HEART", 5, "h5"), [
        c("HEART", 5, "h5"),
        c("HEART", 6, "h6"),
      ]),
    ).toBe(5);
  });

  test("calculateIsolationScore is higher for an unconnected card", () => {
    expect(ai.calculateIsolationScore(c("JOKER_RED", 14, "j"), [])).toBe(0);
    const connected = ai.calculateIsolationScore(c("HEART", 5, "h5"), [
      c("HEART", 5, "h5"),
      c("HEART", 6, "h6"),
      c("HEART", 7, "h7"),
    ]);
    const isolated = ai.calculateIsolationScore(c("HEART", 5, "h5"), [
      c("HEART", 5, "h5"),
      c("CLUB", 9, "c9"),
      c("SPADE", 2, "s2"),
    ]);
    expect(connected).toBeLessThan(isolated);
  });

  test("isDeadCard distinguishes hopeless cards from connected ones", () => {
    const dead = c("HEART", 5, "h5");
    expect(ai.isDeadCard(dead, [dead, c("CLUB", 9, "c9")])).toBe(true);
    // Same-suit neighbour keeps it alive.
    expect(ai.isDeadCard(dead, [dead, c("HEART", 6, "h6")])).toBe(false);
    // Two same-value cards give set potential.
    expect(
      ai.isDeadCard(dead, [dead, c("CLUB", 5, "c5"), c("SPADE", 5, "s5")]),
    ).toBe(false);
  });

  test("calculateDiscardSafety rises once similar cards have been seen", () => {
    const ai2 = makeAI();
    const card = c("HEART", 5, "h5");
    expect(ai2.calculateDiscardSafety(card)).toBe(0);
    ai2.trackSeenCard(c("HEART", 5, "seen-h5"));
    expect(ai2.calculateDiscardSafety(card)).toBeGreaterThan(0);
  });
});

describe("AIPlayer.trackSeenCard tracking", () => {
  test("records seen cards by suit and value", () => {
    const ai = makeAI();
    ai.trackSeenCard(c("HEART", 8, "h8"));
    expect(ai.seenCards.get("8-HEART")).toBeDefined();
  });

  test("jokers share one bucket", () => {
    const ai = makeAI();
    ai.trackSeenCard(c("JOKER_RED", 14, "j1"));
    ai.trackSeenCard(c("JOKER_BLACK", 14, "j2"));
    expect(ai.seenCards.size).toBe(1);
  });

  test("resetTracking forgets everything", () => {
    const ai = makeAI();
    ai.trackSeenCard(c("HEART", 1, "a1"));
    ai.resetTracking();
    expect(ai.seenCards.size).toBe(0);
  });
});

describe("AIPlayer.updateGamePhase", () => {
  test("classifies early / mid / late from the average hand size", () => {
    const ai = makeAI();
    ai.updateGamePhase({ handSizes: [15, 15], numPlayers: 2 });
    expect(ai.gamePhase).toBe("early");
    ai.updateGamePhase({ handSizes: [8, 8], numPlayers: 2 });
    expect(ai.gamePhase).toBe("mid");
    ai.updateGamePhase({ handSizes: [3, 4], numPlayers: 2 });
    expect(ai.gamePhase).toBe("late");
  });
});

describe("AIPlayer discard selection", () => {
  const ai = makeAI();

  test("never discards a joker while a regular card is available", () => {
    const joker = c("JOKER_RED", 14, "j");
    const five = c("HEART", 5, "h5");
    expect(ai.selectBestDiscardAdvanced([joker, five], [joker, five]).id).toBe(
      "h5",
    );
  });

  test("returns the only card when a single candidate remains", () => {
    const only = c("SPADE", 9, "s9");
    expect(ai.selectBestDiscardAdvanced([only], [only]).id).toBe("s9");
  });

  test("falls back to a joker when nothing else can be discarded", () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const joker = c("JOKER_BLACK", 14, "j");
      expect(ai.selectBestDiscardAdvanced([joker], [joker]).id).toBe("j");
    } finally {
      warn.mockRestore();
    }
  });

  test("avoids discarding a card an opened opponent could use", () => {
    const h5 = c("HEART", 5, "h5");
    const h6 = c("HEART", 6, "h6");
    const dangerous = new Set(["h6"]);
    expect(ai.selectBestDiscardAdvanced([h5, h6], [h5, h6], dangerous).id).toBe(
      "h5",
    );
  });
});

describe("AIPlayer meld candidate scoring", () => {
  const ai = makeAI();

  test("calculateMeldPriority favours runs, jokers, and high cards", () => {
    expect(
      ai.calculateMeldPriority(
        [c("HEART", 11, "j"), c("HEART", 12, "q"), c("HEART", 13, "k")],
        "RUN",
      ),
    ).toBe(15);
    expect(
      ai.calculateMeldPriority(
        [c("HEART", 10, "h"), c("CLUB", 10, "c"), c("SPADE", 10, "s")],
        "SET",
      ),
    ).toBe(12);
  });

  test("calculateMeldFlexibility rewards run/set extensions held in hand", () => {
    const run = [c("HEART", 5, "h5"), c("HEART", 6, "h6"), c("HEART", 7, "h7")];
    expect(
      ai.calculateMeldFlexibility(run, [...run, c("HEART", 4, "h4")]),
    ).toBe(10);
    const set = [
      c("HEART", 10, "h"),
      c("DIAMOND", 10, "d"),
      c("SPADE", 10, "s"),
    ];
    expect(ai.calculateMeldFlexibility(set, [...set, c("CLUB", 10, "c")])).toBe(
      15,
    );
  });

  test("deduplicateCandidates collapses melds with the same card ids", () => {
    const mk = (order: string) => ({
      cards: [
        c("HEART", 5, "a"),
        c("HEART", 6, "b"),
        c("HEART", 7, "c"),
      ].filter((x) => order.includes(x.id)),
      score: 18,
      type: "RUN" as const,
      efficiency: 6,
      priority: 6,
      flexibility: 0,
    });
    const unique = ai.deduplicateCandidates([mk("abc"), mk("cba")]);
    expect(unique).toHaveLength(1);
  });
});

describe("AIPlayer.canAddCardToMeld / joker replacement", () => {
  const ai = makeAI();

  test("accepts extendable cards and rejects incompatible ones", () => {
    const run = [c("HEART", 5, "h5"), c("HEART", 6, "h6"), c("HEART", 7, "h7")];
    expect(ai.canAddCardToMeld(c("HEART", 8, "h8"), run)).toBe(true);
    expect(ai.canAddCardToMeld(c("CLUB", 8, "c8"), run)).toBe(false);
  });

  test("detects when a card would replace a joker in a meld", () => {
    const meld = [
      c("HEART", 6, "h6"),
      c("HEART", 7, "h7"),
      c("JOKER_RED", 14, "j"),
    ];
    expect(ai.wouldReplaceJokerInMeld(c("HEART", 8, "h8"), meld)).toBe(true);
    expect(ai.wouldReplaceJokerInMeld(c("HEART", 9, "h9"), meld)).toBe(false);
  });
});

describe("AIPlayer.determineMeldsToLay", () => {
  const solution = (over: Record<string, unknown>) => ({
    melds: [[c("HEART", 5, "a"), c("HEART", 6, "b"), c("HEART", 7, "c")]],
    remainingCards: [c("SPADE", 2, "x")],
    totalScore: 18,
    deadwoodValue: 2,
    canGoOut: false,
    ...over,
  });

  test("returns nothing when the solution found no melds", () => {
    const ai = makeAI();
    expect(
      ai.determineMeldsToLay(
        solution({ melds: [], remainingCards: [] }),
        false,
        [],
      ),
    ).toEqual([]);
  });

  test("unopened player needs 51+ points to open (expert)", () => {
    const ai = makeAI();
    const below = solution({
      totalScore: 40,
      remainingCards: [c("SPADE", 2, "x"), c("SPADE", 3, "y")],
    });
    expect(
      ai.determineMeldsToLay(below, false, [
        ...below.melds.flat(),
        ...below.remainingCards,
      ]),
    ).toEqual([]);

    const above = solution({
      totalScore: 60,
      remainingCards: [
        c("SPADE", 2, "x"),
        c("SPADE", 3, "y"),
        c("SPADE", 4, "z"),
      ],
    });
    expect(
      ai.determineMeldsToLay(above, false, [
        ...above.melds.flat(),
        ...above.remainingCards,
      ]),
    ).toEqual(above.melds);
  });

  test("an opened expert still lays decent melds", () => {
    const ai = makeAI();
    const s = solution({ totalScore: 25 });
    expect(
      ai.determineMeldsToLay(s, true, s.melds.flat().concat(s.remainingCards)),
    ).toEqual(s.melds);
  });

  test("medium difficulty opens simply once it has 51+", () => {
    const ai = makeAI({ difficulty: AIDifficulty.MEDIUM });
    const low = solution({
      totalScore: 40,
      remainingCards: [c("SPADE", 2, "x"), c("SPADE", 3, "y")],
    });
    expect(
      ai.determineMeldsToLay(low, false, [
        ...low.melds.flat(),
        ...low.remainingCards,
      ]),
    ).toEqual([]);
    const high = solution({
      totalScore: 60,
      remainingCards: [c("SPADE", 2, "x"), c("SPADE", 3, "y")],
    });
    expect(
      ai.determineMeldsToLay(high, false, [
        ...high.melds.flat(),
        ...high.remainingCards,
      ]),
    ).toEqual(high.melds);
  });
});

describe("AIPlayer.isBetterSolution", () => {
  const ai = makeAI();
  const sol = (over: Record<string, unknown>) => ({
    melds: [],
    remainingCards: [c("HEART", 5, "a"), c("HEART", 6, "b")],
    totalScore: 0,
    deadwoodValue: 15,
    canGoOut: false,
    ...over,
  });

  test("going out beats not going out", () => {
    expect(
      ai.isBetterSolution(sol({ canGoOut: true }), sol({ canGoOut: false })),
    ).toBe(true);
    expect(
      ai.isBetterSolution(sol({ canGoOut: false }), sol({ canGoOut: true })),
    ).toBe(false);
  });

  test("a clearly higher score wins", () => {
    expect(
      ai.isBetterSolution(sol({ totalScore: 60 }), sol({ totalScore: 50 })),
    ).toBe(true);
  });

  test("when scores are close, fewer remaining cards wins", () => {
    expect(
      ai.isBetterSolution(
        sol({ totalScore: 52, remainingCards: [c("HEART", 5, "a")] }),
        sol({
          totalScore: 50,
          remainingCards: [
            c("HEART", 5, "a"),
            c("HEART", 6, "b"),
            c("HEART", 7, "c"),
          ],
        }),
      ),
    ).toBe(true);
  });
});

describe("AIPlayer.updateOpponentModel", () => {
  test("tracks discards, opens, and raises danger", () => {
    const ai = makeAI();
    ai.updateOpponentModel(1, "discard", c("HEART", 7, "h7"));
    ai.updateOpponentModel(1, "lay_melds", undefined, [
      [c("HEART", 5, "a"), c("HEART", 6, "b"), c("HEART", 7, "c")],
    ]);
    ai.updateOpponentModel(1, "open");

    const model = ai.opponentModels.get(1);
    expect(model).toBeDefined();
    expect(model!.discardedCards).toHaveLength(1);
    expect(model!.meldCount).toBe(1);
    expect(model!.hasOpened).toBe(true);
    expect(model!.dangerLevel).toBeGreaterThan(0);
  });

  test("a pick from discard creates a likely-need for the neighbours", () => {
    const ai = makeAI();
    ai.updateOpponentModel(2, "pick_discard", c("HEART", 8, "h8"));
    const model = ai.opponentModels.get(2)!;
    expect(model.pickedFromDiscard).toHaveLength(1);
    expect(model.likelyNeeds.get("7-HEART")).toBeGreaterThan(0);
  });

  test("getHighestOpponentDanger reports the most dangerous opponent", () => {
    const ai = makeAI();
    ai.updateOpponentModel(1, "open"); // danger +20
    ai.updateOpponentModel(3, "open");
    ai.updateOpponentModel(3, "open");
    const highest = ai.getHighestOpponentDanger();
    expect([1, 3]).toContain(highest.playerIndex);
    expect(highest.dangerLevel).toBeGreaterThan(0);
  });
});
