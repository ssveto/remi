import type { CardData, Suit } from "../types/card-data.types";
// import { GamePhase } from "../types/game-state.types";
import { MeldValidator } from "./meld-validator";
// import { ValidatableGameState } from "./move-validator";

// // Helper to create a minimal game state for testing
// function createTestState(
//   overrides: Partial<ValidatableGameState> = {},
// ): ValidatableGameState {
//   return {
//     currentPlayerId: "p1",
//     phase: GamePhase.DRAW,
//     players: [
//       { id: "p1", name: "Alice", handSize: 14, hasOpened: false, melds: [] },
//       { id: "p2", name: "Bob", handSize: 14, hasOpened: false, melds: [] },
//     ],
//     drawPileSize: 30,
//     discardPileTop: null,
//     finishingCard: null,
//     finishingCardDrawn: false,
//     ...overrides,
//   };
// }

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
    const run: CardData[] = [
      card("HEART", 12), // Queen
      card("HEART", 13), // King
      card("HEART", 1), // Ace (high)
    ];
    expect(MeldValidator.isValidRun(run)).toBe(true);
  });

  test("valid run: Ace, 2, 3 (low) of same suit", () => {
    const run: CardData[] = [
      card("HEART", 1),
      card("HEART", 2),
      card("HEART", 3),
    ];
    expect(MeldValidator.isValidRun(run)).toBe(true);
  });

  test("invalid: wrap-around run King-Ace-2 (mixed high/low)", () => {
    const run: CardData[] = [
      card("HEART", 13), // King (high)
      card("HEART", 1), // Ace
      card("HEART", 2), // 2
    ];
    expect(MeldValidator.isValidRun(run)).toBe(false);
  });

  test("run with joker replacing high Ace", () => {
    const run: CardData[] = [
      card("SPADE", 12), // Queen
      card("SPADE", 13), // King
      jokerBlack,
    ];
    // Joker must become Ace high (14) – valid
    expect(MeldValidator.isValidRun(run)).toBe(true);
    // Score of joker in this run should be Ace points (11)
    const score = MeldValidator.getJokerValueInMeld(jokerBlack, run);
    expect(score).toBe(10);
  });

  test("invalid: joker forced to value <1 or >14", () => {
    // Leading joker before 2 would need to be 1 – that's valid
    const run1: CardData[] = [jokerRed, card("DIAMOND", 2), card("DIAMOND", 3)];
    expect(MeldValidator.isValidRun(run1)).toBe(true);

    // Leading joker before 3 would need to be 2, but two leading jokers? -> 3-2=1? No, first regular is 3, two jokers before -> would be 1 and 2 -> valid
    const run2: CardData[] = [jokerRed, card("CLUB", 3), jokerBlack];
    expect(MeldValidator.isValidRun(run2)).toBe(true);

    // Trailing joker after King: King (13) +1 = 14 (Ace high) – valid
    const run3: CardData[] = [
      card("HEART", 11),
      card("HEART", 12),
      card("HEART", 13),
      jokerRed,
    ];
    expect(MeldValidator.isValidRun(run3)).toBe(true);

    // Trailing joker after Ace-high? Ace-high is already 14, no +1
    const run4: CardData[] = [
      card("HEART", 12),
      card("HEART", 13),
      card("HEART", 1),
      jokerRed,
    ]; // Q,K,A,joker → joker would be 15 → invalid
    expect(MeldValidator.isValidRun(run4)).toBe(false);
  });
});

describe("MeldValidator - Sets with Jokers", () => {
  test("valid set: three 7s and one joker", () => {
    const set: CardData[] = [
      card("HEART", 7),
      card("CLUB", 7),
      card("DIAMOND", 7),
      jokerBlack,
    ];
    expect(MeldValidator.isValidSet(set)).toBe(true);
  });

  test("invalid set: two jokers", () => {
    const set: CardData[] = [
      card("HEART", 5),
      card("CLUB", 5),
      jokerRed,
      jokerBlack,
    ];
    expect(MeldValidator.isValidSet(set)).toBe(false);
  });

  test("invalid: set with duplicate suit (regular cards only)", () => {
    const set: CardData[] = [
      card("HEART", 8),
      card("HEART", 8), // duplicate suit
      card("CLUB", 8),
    ];
    expect(MeldValidator.isValidSet(set)).toBe(false);
  });
});

describe("MeldValidator.canAddToMeld — comprehensive joker & ace cases", () => {
  // ─── Joker replacement cases ───
  test("replace joker representing Ace in high run", () => {
    const run = [card("HEART", 12), card("HEART", 13), jokerRed];
    const newCard = card("HEART", 1); // Ace replaces joker(=14)
    expect(MeldValidator.canAddToMeld(newCard, run)).toBe(true);
  });

  test("replace joker at beginning of run", () => {
    const run = [
      jokerRed,
      card("HEART", 6),
      card("HEART", 7),
      card("HEART", 8),
    ];
    const newCard = card("HEART", 5); // joker represents 5
    expect(MeldValidator.canAddToMeld(newCard, run)).toBe(true);
  });

  test("replace joker at end of run", () => {
    const run = [
      card("HEART", 6),
      card("HEART", 7),
      card("HEART", 8),
      jokerRed,
    ];
    const newCard = card("HEART", 9); // joker represents 9
    expect(MeldValidator.canAddToMeld(newCard, run)).toBe(true);
  });

  test("replace middle joker in run", () => {
    const run = [card("HEART", 6), jokerRed, card("HEART", 8)];
    const newCard = card("HEART", 7); // joker represents 7
    expect(MeldValidator.canAddToMeld(newCard, run)).toBe(true);
  });

  test("replace joker in descending high-ace run with correct card", () => {
    const run = [
      card("SPADE", 1),
      card("SPADE", 13),
      { ...jokerRed, id: "jr-desc" },
    ];
    const queen = card("SPADE", 12);
    expect(MeldValidator.canAddToMeld(queen, run)).toBe(true);
  });

  test("reject wrong card for joker in descending high-ace run", () => {
    const run = [
      card("SPADE", 1),
      card("SPADE", 13),
      { ...jokerRed, id: "jr-desc2" },
    ];
    const ace = card("SPADE", 1);
    expect(MeldValidator.canAddToMeld(ace, run)).toBe(false);
  });

  test("replace internal joker in ascending run with correct card", () => {
    const run = [
      card("HEART", 3),
      card("HEART", 4),
      card("HEART", 5),
      card("HEART", 6),
      { ...jokerRed, id: "jr-int" },
      card("HEART", 8),
      card("HEART", 9),
    ];
    const seven = card("HEART", 7);
    expect(MeldValidator.canAddToMeld(seven, run)).toBe(true);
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
    const newCard = card("HEART", 4); // makes [4, Joker(=5), 6, 7, 8]
    expect(MeldValidator.canAddToMeld(newCard, run)).toBe(true);
  });

  test("extend after trailing joker", () => {
    const run = [
      card("HEART", 6),
      card("HEART", 7),
      card("HEART", 8),
      jokerRed,
    ];
    const newCard = card("HEART", 10); // makes [6, 7, 8, Joker(=9), 10]
    expect(MeldValidator.canAddToMeld(newCard, run)).toBe(true);
  });

  test("fill gap in run with joker (new card lands between)", () => {
    const run = [card("HEART", 6), jokerRed, card("HEART", 8)];
    const newCard = card("HEART", 9); // makes [6, Joker(=7), 8, 9]
    expect(MeldValidator.canAddToMeld(newCard, run)).toBe(true);
  });

  test("checking should place joker at start for run function", () => {
    const run = [card("HEART", 6), jokerRed, card("HEART", 8)];
    const card1 = card("HEART", 9); // makes [6, Joker(=7), 8, 9]
    expect(MeldValidator.canAddToMeld(card1, run)).toBe(true);
    const card2 = card("HEART", 9); // makes [6, Joker(=7), 8, 9]
    expect(MeldValidator.canAddToMeld(card2, run)).toBe(true);
  });

  // ─── Set cases ───
  test("complete set of 4 by replacing joker", () => {
    const set = [
      card("HEART", 10),
      card("DIAMOND", 10),
      card("SPADE", 10),
      jokerRed,
    ];
    const newCard = card("CLUB", 10);
    expect(MeldValidator.canAddToMeld(newCard, set)).toBe(true);
  });

  test("add 4th card to 3-card set", () => {
    const set = [card("HEART", 10), card("DIAMOND", 10), card("SPADE", 10)];
    const newCard = card("CLUB", 10);
    expect(MeldValidator.canAddToMeld(newCard, set)).toBe(true);
  });

  // ─── Rejection cases ───
  test("reject wrong suit for run", () => {
    const run = [card("HEART", 6), card("HEART", 7), card("HEART", 8)];
    const newCard = card("CLUB", 9);
    expect(MeldValidator.canAddToMeld(newCard, run)).toBe(false);
  });

  test("reject duplicate in set", () => {
    const set = [card("HEART", 10), card("DIAMOND", 10), card("SPADE", 10)];
    const newCard = card("HEART", 10);
    expect(MeldValidator.canAddToMeld(newCard, set)).toBe(false);
  });

  test("reject card that does not match joker value", () => {
    const run = [
      jokerRed,
      card("HEART", 6),
      card("HEART", 7),
      card("HEART", 8),
    ];
    const newCard = card("HEART", 10); // joker is 5, cannot replace with 10
    expect(MeldValidator.canAddToMeld(newCard, run)).toBe(false);
  });

  test("reject adding to full 4-card set", () => {
    const set = [
      card("HEART", 10),
      card("DIAMOND", 10),
      card("SPADE", 10),
      card("CLUB", 10),
    ];
    const newCard = card("JOKER_RED", 0);
    expect(MeldValidator.canAddToMeld(newCard, set)).toBe(false);
  });

  test("reject wrap-around after Ace-high run", () => {
    const run = [card("HEART", 12), card("HEART", 13), card("HEART", 1)]; // Q-K-A
    const newCard = card("HEART", 2);
    expect(MeldValidator.canAddToMeld(newCard, run)).toBe(false);
  });

  test("reject adding to run with adjacent jokers", () => {
    // This is an invalid meld anyway, but ensures we don't crash
    const run = [jokerRed, jokerBlack, card("HEART", 6)];
    const newCard = card("HEART", 7);
    expect(MeldValidator.canAddToMeld(newCard, run)).toBe(false);
  });

  // ─── Gap filling without jokers ───
  test("fill internal gap in run (no jokers)", () => {
    const run = [
      card("HEART", 5),
      card("HEART", 6),
      jokerRed,
      card("HEART", 8),
      card("HEART", 9),
    ];
    const newCard = card("HEART", 7);
    expect(MeldValidator.canAddToMeld(newCard, run)).toBe(true);
  });
});

describe("MeldValidator - getAddPosition joker placement", () => {
  test("ascending run: place joker at start when hand has low extension", () => {
    const meld = [card("HEART", 6), card("HEART", 7), card("HEART", 8)];
    const joker = { ...jokerRed, id: "jr-asc-low" };
    const hand = [card("HEART", 4)]; // two below minVal 6
    expect(MeldValidator.getAddPosition(joker, meld, hand)).toBe("start");
  });

  test("ascending run: place joker at end when hand has high extension", () => {
    const meld = [card("HEART", 6), card("HEART", 7), card("HEART", 8)];
    const joker = { ...jokerRed, id: "jr-asc-high" };
    const hand = [card("HEART", 10)]; // two above maxVal 8
    expect(MeldValidator.getAddPosition(joker, meld, hand)).toBe("end");
  });

  test("descending run: place joker at end when hand has low extension", () => {
    // Meld is stored high-to-low: start = high side, end = low side
    const meld = [card("HEART", 8), card("HEART", 7), card("HEART", 6)];
    const joker = { ...jokerRed, id: "jr-desc-low" };
    const hand = [card("HEART", 4)]; // two below minVal 6 → extend low end
    expect(MeldValidator.getAddPosition(joker, meld, hand)).toBe("end");
  });

  test("descending run: place joker at start when hand has high extension", () => {
    const meld = [card("HEART", 8), card("HEART", 7), card("HEART", 6)];
    const joker = { ...jokerRed, id: "jr-desc-high" };
    const hand = [card("HEART", 10)]; // two above maxVal 8 → extend high end
    expect(MeldValidator.getAddPosition(joker, meld, hand)).toBe("start");
  });

  test("descending high-ace run: joker placement respects direction", () => {
    const meld = [card("SPADE", 1), card("SPADE", 13), card("SPADE", 12)]; // A-K-Q
    const joker = { ...jokerRed, id: "jr-desc-ace" };
    const hand = [card("SPADE", 10)]; // two below Q → extend low end
    expect(MeldValidator.getAddPosition(joker, meld, hand)).toBe("end");
  });
});
