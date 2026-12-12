import type { CardData, Suit } from "../types/card-data.types";
import { MeldValidator } from "./meld-validator";

// Helper to create card objects
function card(suit: Suit, value: number, id = `${suit}-${value}`): CardData {
  return { id, suit, value, isFaceUp: false };
}

const jokerRed: CardData = {
  id: "jr1",
  suit: "JOKER_RED",
  value: 0,
  isFaceUp: false,
};
const jokerBlack: CardData = {
  id: "jb1",
  suit: "JOKER_BLACK",
  value: 0,
  isFaceUp: false,
};

describe("MeldValidator - Runs with Aces", () => {
  test("valid run: Queen, King, Ace (high) of same suit", () => {
    expect(
      MeldValidator.isValidRun([
        card("HEART", 12),
        card("HEART", 13),
        card("HEART", 1),
      ]),
    ).toBe(true);
  });

  test("valid run: Ace, 2, 3 (low) of same suit", () => {
    expect(
      MeldValidator.isValidRun([
        card("HEART", 1),
        card("HEART", 2),
        card("HEART", 3),
      ]),
    ).toBe(true);
  });

  test("invalid: wrap-around run King-Ace-2 (mixed high/low)", () => {
    expect(
      MeldValidator.isValidRun([
        card("HEART", 13),
        card("HEART", 1),
        card("HEART", 2),
      ]),
    ).toBe(false);
  });

  test("run with joker replacing high Ace scores the Ace's 10 points", () => {
    const run = [card("SPADE", 12), card("SPADE", 13), jokerBlack];
    expect(MeldValidator.isValidRun(run)).toBe(true);
    expect(MeldValidator.getJokerValueInMeld(jokerBlack, run)).toBe(10);
  });

  test("joker value boundaries: rejects only when forced past 1..14", () => {
    // Leading joker before 2 -> represents 1 (valid)
    expect(
      MeldValidator.isValidRun([
        jokerRed,
        card("DIAMOND", 2),
        card("DIAMOND", 3),
      ]),
    ).toBe(true);
    // Jokers on both ends of a single 3 -> 2,3,4 (valid)
    expect(
      MeldValidator.isValidRun([jokerRed, card("CLUB", 3), jokerBlack]),
    ).toBe(true);
    // Trailing joker after King -> high Ace 14 (valid)
    expect(
      MeldValidator.isValidRun([
        card("HEART", 11),
        card("HEART", 12),
        card("HEART", 13),
        jokerRed,
      ]),
    ).toBe(true);
    // Trailing joker after an already-high Ace -> 15 (invalid)
    expect(
      MeldValidator.isValidRun([
        card("HEART", 12),
        card("HEART", 13),
        card("HEART", 1),
        jokerRed,
      ]),
    ).toBe(false);
  });

  test("the bounds apply to descending runs too", () => {
    // A descending run walks down towards the low Ace, so a joker AFTER the
    // Ace would represent 0: 2,A,Joker is 2,1,0 and is not a run. The same
    // cards are a valid run with the joker in front, representing 3.
    expect(
      MeldValidator.isValidRun([card("HEART", 2), card("HEART", 1), jokerRed]),
    ).toBe(false);
    expect(
      MeldValidator.isValidRun([jokerRed, card("HEART", 2), card("HEART", 1)]),
    ).toBe(true);
    // The tail of a longer descending run must be bounded the same way.
    expect(
      MeldValidator.isValidRun([
        card("HEART", 4),
        card("HEART", 3),
        card("HEART", 2),
        card("HEART", 1),
        jokerRed,
      ]),
    ).toBe(false);
    // A descending high-ace run cannot start above 14: Joker,A,K would be
    // 15,14,13. Joker,Q,A is fine when the top card is a plain Queen.
    expect(
      MeldValidator.isValidRun([jokerRed, card("SPADE", 1), card("SPADE", 13)]),
    ).toBe(false);
    expect(
      MeldValidator.isValidRun([
        jokerRed,
        card("SPADE", 13),
        card("SPADE", 12),
      ]),
    ).toBe(true);
  });

  test("a run with a single regular card still has to fit the deck", () => {
    // Joker,5,Joker is 4,5,6 — both ends stay on the deck.
    expect(
      MeldValidator.isValidRun([jokerRed, card("CLUB", 5), jokerBlack]),
    ).toBe(true);
    // Joker,A,Joker cannot be a run in either direction (0,A,2 or 15,A,14).
    expect(
      MeldValidator.isValidRun([jokerRed, card("CLUB", 1), jokerBlack]),
    ).toBe(false);
  });
});

describe("MeldValidator - Sets with Jokers", () => {
  test("valid set: three 7s and one joker", () => {
    expect(
      MeldValidator.isValidSet([
        card("HEART", 7),
        card("CLUB", 7),
        card("DIAMOND", 7),
        jokerBlack,
      ]),
    ).toBe(true);
  });

  test("invalid set: two jokers", () => {
    expect(
      MeldValidator.isValidSet([
        card("HEART", 5),
        card("CLUB", 5),
        jokerRed,
        jokerBlack,
      ]),
    ).toBe(false);
  });

  test("invalid: set with duplicate suit (regular cards only)", () => {
    expect(
      MeldValidator.isValidSet([
        card("HEART", 8),
        card("HEART", 8), // duplicate suit
        card("CLUB", 8),
      ]),
    ).toBe(false);
  });
});

describe("MeldValidator.canAddToMeld — jokers & aces", () => {
  // ─── Joker replacement cases ───
  test("replace joker representing Ace in high run", () => {
    const run = [card("HEART", 12), card("HEART", 13), jokerRed];
    expect(MeldValidator.canAddToMeld(card("HEART", 1), run)).toBe(true);
  });

  test("replace joker at beginning of run", () => {
    const run = [
      jokerRed,
      card("HEART", 6),
      card("HEART", 7),
      card("HEART", 8),
    ];
    expect(MeldValidator.canAddToMeld(card("HEART", 5), run)).toBe(true);
  });

  test("replace joker at end of run", () => {
    const run = [
      card("HEART", 6),
      card("HEART", 7),
      card("HEART", 8),
      jokerRed,
    ];
    expect(MeldValidator.canAddToMeld(card("HEART", 9), run)).toBe(true);
  });

  test("replace middle joker in run", () => {
    const run = [card("HEART", 6), jokerRed, card("HEART", 8)];
    expect(MeldValidator.canAddToMeld(card("HEART", 7), run)).toBe(true);
  });

  test("replace joker in descending high-ace run with correct card", () => {
    const run = [
      card("SPADE", 1),
      card("SPADE", 13),
      { ...jokerRed, id: "jr-desc" },
    ];
    expect(MeldValidator.canAddToMeld(card("SPADE", 12), run)).toBe(true);
  });

  test("reject wrong card for joker in descending high-ace run", () => {
    const run = [
      card("SPADE", 1),
      card("SPADE", 13),
      { ...jokerRed, id: "jr-desc2" },
    ];
    expect(MeldValidator.canAddToMeld(card("SPADE", 1), run)).toBe(false);
  });

  test("getJokerRepresentedValueInRun for descending high-ace run", () => {
    const jkr = { ...jokerRed, id: "jr-val1" };
    const run = [card("SPADE", 1), card("SPADE", 13), jkr];
    expect(MeldValidator.getJokerRepresentedValueInRun(jkr, run)).toBe(12);
  });

  test("getJokerRepresentedValueInRun for internal joker in ascending run", () => {
    const jkr = { ...jokerRed, id: "jr-val2" };
    const run = [
      card("HEART", 3),
      card("HEART", 4),
      card("HEART", 5),
      card("HEART", 6),
      jkr,
      card("HEART", 8),
      card("HEART", 9),
    ];
    expect(MeldValidator.getJokerRepresentedValueInRun(jkr, run)).toBe(7);
  });

  // ─── Extending runs with jokers ───
  test("extend before leading joker", () => {
    const run = [
      jokerRed,
      card("HEART", 6),
      card("HEART", 7),
      card("HEART", 8),
    ];
    expect(MeldValidator.canAddToMeld(card("HEART", 4), run)).toBe(true);
  });

  test("extend after trailing joker", () => {
    const run = [
      card("HEART", 6),
      card("HEART", 7),
      card("HEART", 8),
      jokerRed,
    ];
    expect(MeldValidator.canAddToMeld(card("HEART", 10), run)).toBe(true);
  });

  // ─── Set cases ───
  test("complete set of 4 by replacing joker", () => {
    const set = [
      card("HEART", 10),
      card("DIAMOND", 10),
      card("SPADE", 10),
      jokerRed,
    ];
    expect(MeldValidator.canAddToMeld(card("CLUB", 10), set)).toBe(true);
  });

  test("add 4th card to 3-card set", () => {
    const set = [card("HEART", 10), card("DIAMOND", 10), card("SPADE", 10)];
    expect(MeldValidator.canAddToMeld(card("CLUB", 10), set)).toBe(true);
  });

  // ─── Rejection cases ───
  test("reject wrong suit for run", () => {
    const run = [card("HEART", 6), card("HEART", 7), card("HEART", 8)];
    expect(MeldValidator.canAddToMeld(card("CLUB", 9), run)).toBe(false);
  });

  test("reject duplicate in set", () => {
    const set = [card("HEART", 10), card("DIAMOND", 10), card("SPADE", 10)];
    expect(MeldValidator.canAddToMeld(card("HEART", 10), set)).toBe(false);
  });

  test("reject card that does not match joker value", () => {
    const run = [
      jokerRed,
      card("HEART", 6),
      card("HEART", 7),
      card("HEART", 8),
    ];
    expect(MeldValidator.canAddToMeld(card("HEART", 10), run)).toBe(false);
  });

  test("reject adding to full 4-card set", () => {
    const set = [
      card("HEART", 10),
      card("DIAMOND", 10),
      card("SPADE", 10),
      card("CLUB", 10),
    ];
    expect(
      MeldValidator.canAddToMeld({ ...jokerRed, id: "jr-full" }, set),
    ).toBe(false);
  });

  test("reject wrap-around after Ace-high run", () => {
    const run = [card("HEART", 12), card("HEART", 13), card("HEART", 1)]; // Q-K-A
    expect(MeldValidator.canAddToMeld(card("HEART", 2), run)).toBe(false);
  });

  test("reject adding to run with adjacent jokers", () => {
    // Invalid meld anyway, but must not crash
    const run = [jokerRed, jokerBlack, card("HEART", 6)];
    expect(MeldValidator.canAddToMeld(card("HEART", 7), run)).toBe(false);
  });
});

describe("MeldValidator.canCardsBeAdjacent", () => {
  test("rejects adjacent jokers, allows compatible neighbours", () => {
    expect(MeldValidator.canCardsBeAdjacent(jokerRed, jokerBlack)).toBe(false);
    expect(MeldValidator.canCardsBeAdjacent(jokerRed, card("HEART", 6))).toBe(
      true,
    ); // joker is flexible
    expect(
      MeldValidator.canCardsBeAdjacent(card("HEART", 6), card("HEART", 7)),
    ).toBe(true); // same suit
    expect(
      MeldValidator.canCardsBeAdjacent(card("HEART", 6), card("CLUB", 6)),
    ).toBe(true); // same value
    expect(
      MeldValidator.canCardsBeAdjacent(card("HEART", 6), card("CLUB", 7)),
    ).toBe(false); // unrelated
  });
});

describe("MeldValidator - getAddPosition joker placement", () => {
  test("descending run ending on the low Ace: joker goes in front", () => {
    // A-Ace is the bottom of the run, so appending a joker would mean a rank
    // below 1. It belongs in front, where it represents the next rank up.
    const meld = [card("HEART", 2), card("HEART", 1)];
    const joker = { ...jokerRed, id: "jr-desc-ace" };
    expect(MeldValidator.getAddPosition(joker, meld, [])).toBe("start");
  });

  test("ascending run ending on the high Ace: joker goes in front", () => {
    // Nothing may follow the high Ace, so the joker extends the low end.
    const meld = [card("SPADE", 13), card("SPADE", 1)];
    const joker = { ...jokerRed, id: "jr-asc-high-ace" };
    expect(MeldValidator.getAddPosition(joker, meld, [])).toBe("start");
  });

  test("ascending run: place joker at start when hand has low extension", () => {
    const meld = [card("HEART", 6), card("HEART", 7), card("HEART", 8)];
    const joker = { ...jokerRed, id: "jr-asc-low" };
    expect(MeldValidator.getAddPosition(joker, meld, [card("HEART", 4)])).toBe(
      "start",
    );
  });

  test("ascending run: place joker at end when hand has high extension", () => {
    const meld = [card("HEART", 6), card("HEART", 7), card("HEART", 8)];
    const joker = { ...jokerRed, id: "jr-asc-high" };
    expect(MeldValidator.getAddPosition(joker, meld, [card("HEART", 10)])).toBe(
      "end",
    );
  });

  test("descending run: place joker at end when hand has low extension", () => {
    // Stored high-to-low: start = high side, end = low side
    const meld = [card("HEART", 8), card("HEART", 7), card("HEART", 6)];
    const joker = { ...jokerRed, id: "jr-desc-low" };
    expect(MeldValidator.getAddPosition(joker, meld, [card("HEART", 4)])).toBe(
      "end",
    );
  });

  test("descending run: place joker at start when hand has high extension", () => {
    const meld = [card("HEART", 8), card("HEART", 7), card("HEART", 6)];
    const joker = { ...jokerRed, id: "jr-desc-high" };
    expect(MeldValidator.getAddPosition(joker, meld, [card("HEART", 10)])).toBe(
      "start",
    );
  });

  test("descending high-ace run: joker placement respects direction", () => {
    const meld = [card("SPADE", 1), card("SPADE", 13), card("SPADE", 12)]; // A-K-Q
    const joker = { ...jokerRed, id: "jr-desc-ace" };
    expect(MeldValidator.getAddPosition(joker, meld, [card("SPADE", 10)])).toBe(
      "end",
    );
  });

  test("ascending run: an Ace in hand extends past the joker as the high Ace", () => {
    // 10-J-Q + Joker; the Joker represents K and the Ace follows it.
    const meld = [card("SPADE", 10), card("SPADE", 11), card("SPADE", 12)];
    const joker = { ...jokerRed, id: "jr-asc-hand-ace" };
    expect(MeldValidator.getAddPosition(joker, meld, [card("SPADE", 1)])).toBe(
      "end",
    );
  });

  test("descending run: an Ace in hand extends past the joker as the high Ace", () => {
    // Q-J-10 + Joker; the Joker represents K, and the Ace goes before it.
    const meld = [card("SPADE", 12), card("SPADE", 11), card("SPADE", 10)];
    const joker = { ...jokerRed, id: "jr-desc-hand-ace" };
    expect(MeldValidator.getAddPosition(joker, meld, [card("SPADE", 1)])).toBe(
      "start",
    );
  });

  test("when both ends have a hand extension, the low end wins", () => {
    const meld = [card("HEART", 6), card("HEART", 7), card("HEART", 8)];
    const joker = { ...jokerRed, id: "jr-both" };
    expect(
      MeldValidator.getAddPosition(joker, meld, [
        card("HEART", 4),
        card("HEART", 10),
      ]),
    ).toBe("start");
  });

  test("cards of another suit do not influence the chosen side", () => {
    const meld = [card("HEART", 6), card("HEART", 7), card("HEART", 8)];
    const joker = { ...jokerRed, id: "jr-other-suit" };
    expect(MeldValidator.getAddPosition(joker, meld, [card("SPADE", 10)])).toBe(
      "end",
    );
  });
});

describe("MeldValidator.sortRunCards — surplus joker placement", () => {
  // A run ascends to the high Ace (14); nothing may follow it. A surplus joker
  // that cannot fit a gap must go in front of the run, not after the Ace.
  test("places a surplus joker in front of a high-Ace run (Q-K-A)", () => {
    const run = [card("HEART", 13), card("HEART", 1), jokerRed]; // K,A,Joker
    const sorted = MeldValidator.sortRunCards(run);
    expect(sorted.map((c) => c.id)).toEqual([
      jokerRed.id,
      "HEART-13",
      "HEART-1",
    ]);
    expect(MeldValidator.isValidRun(sorted)).toBe(true);
  });

  test("still appends a surplus joker when there is room above", () => {
    const run = [
      card("HEART", 5),
      card("HEART", 6),
      card("HEART", 7),
      jokerRed,
    ];
    const sorted = MeldValidator.sortRunCards(run);
    expect(sorted.map((c) => c.id)).toEqual([
      "HEART-5",
      "HEART-6",
      "HEART-7",
      jokerRed.id,
    ]);
  });
});

describe("MeldValidator.splitIntoMeldGroups", () => {
  test("returns nothing for fewer than 3 cards", () => {
    expect(MeldValidator.splitIntoMeldGroups([])).toEqual([]);
    expect(MeldValidator.splitIntoMeldGroups([card("HEART", 5)])).toEqual([]);
    expect(
      MeldValidator.splitIntoMeldGroups([card("HEART", 5), card("HEART", 6)]),
    ).toEqual([]);
  });

  test("splits a hand into the maximum of a set and a run", () => {
    const groups = MeldValidator.splitIntoMeldGroups([
      card("HEART", 10),
      card("DIAMOND", 10),
      card("SPADE", 10),
      card("HEART", 5),
      card("HEART", 6),
      card("HEART", 7),
    ]);
    expect(groups).toHaveLength(2);
    expect(groups[0].map((c) => c.value)).toEqual([10, 10, 10]);
    expect(groups[1].map((c) => c.value)).toEqual([5, 6, 7]);
  });
});

describe("MeldValidator.validateMelds", () => {
  test("empty selection is invalid with the full opening requirement outstanding", () => {
    const result = MeldValidator.validateMelds([], false);
    expect(result.isValid).toBe(false);
    expect(result.error).toBe("Nijedna karta nije odabrana");
    expect(result.totalScore).toBe(0);
    expect(result.minimumNeeded).toBe(51);
    expect(result.meetsOpenRequirement).toBe(false);
  });

  test("reports cards that cannot be grouped as invalid", () => {
    const result = MeldValidator.validateMelds(
      [card("HEART", 3), card("HEART", 4), card("DIAMOND", 5)],
      false,
    );
    expect(result.isValid).toBe(false);
    expect(result.error).toBe("Neke karte ne čine ispravne meldove");
    expect(result.invalidCards).toHaveLength(3);
  });

  test("valid meld below the opening requirement reports what is still needed", () => {
    const result = MeldValidator.validateMelds(
      [card("HEART", 3), card("HEART", 4), card("HEART", 5)],
      false,
    );
    expect(result.isValid).toBe(true);
    expect(result.meldScores).toEqual([12]); // 3 + 4 + 5
    expect(result.totalScore).toBe(12);
    expect(result.meetsOpenRequirement).toBe(false);
    expect(result.minimumNeeded).toBe(39);
  });

  test("multiple melds can satisfy the opening requirement", () => {
    const result = MeldValidator.validateMelds(
      [
        card("HEART", 10),
        card("DIAMOND", 10),
        card("SPADE", 10),
        card("HEART", 13),
        card("DIAMOND", 13),
        card("SPADE", 13),
      ],
      false,
    );
    expect(result.validMelds).toHaveLength(2);
    expect(result.totalScore).toBe(60); // 30 + 30
    expect(result.meetsOpenRequirement).toBe(true);
    expect(result.minimumNeeded).toBe(0);
  });

  test("a player who has already opened ignores the requirement", () => {
    const result = MeldValidator.validateMelds(
      [card("HEART", 3), card("HEART", 4), card("HEART", 5)],
      true,
    );
    expect(result.isValid).toBe(true);
    expect(result.meetsOpenRequirement).toBe(true);
    expect(result.minimumNeeded).toBe(0);
  });
});
