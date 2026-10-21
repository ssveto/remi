// move-validator.test.ts
import { MoveValidator } from "./move-validator";
import type { ValidatableGameState } from "./move-validator";
import { GamePhase } from "../types/game-state.types";
import type { CardData, Suit } from "../types/card-data.types";

// Helper to create a minimal game state for testing
function createTestState(
  overrides: Partial<ValidatableGameState> = {},
): ValidatableGameState {
  return {
    currentPlayerId: "p1",
    phase: GamePhase.DRAW,
    players: [
      { id: "p1", name: "Alice", handSize: 14, hasOpened: false, melds: [] },
      { id: "p2", name: "Bob", handSize: 14, hasOpened: false, melds: [] },
    ],
    drawPileSize: 30,
    discardPileTop: null,
    finishingCard: null,
    finishingCardDrawn: false,
    turnNumber: 5,
    ...overrides,
  };
}

// Helper to create card objects
function card(suit: Suit, value: number, id = `${suit}-${value}`): CardData {
  return { id, suit, value, isFaceUp: false };
}

describe("MoveValidator.canDrawFromDiscard – first cycle", () => {
  test("rejected during first cycle", () => {
    const state = createTestState({
      phase: "DRAW",
      discardPileTop: card("HEART", 5),
      turnNumber: 0,
      players: [
        { id: "p1", name: "Alice", handSize: 14, hasOpened: false, melds: [] },
        { id: "p2", name: "Bob", handSize: 14, hasOpened: false, melds: [] },
      ],
    });
    const result = MoveValidator.canDrawFromDiscard("p1", state);
    expect(result.valid).toBe(false);
    expect(result.errorCode).toBe("FIRST_CYCLE");
  });

  test("allowed after first cycle", () => {
    const state = createTestState({
      phase: "DRAW",
      discardPileTop: card("HEART", 5),
      turnNumber: 2,
      players: [
        { id: "p1", name: "Alice", handSize: 14, hasOpened: false, melds: [] },
        { id: "p2", name: "Bob", handSize: 14, hasOpened: false, melds: [] },
      ],
    });
    const result = MoveValidator.canDrawFromDiscard("p1", state);
    expect(result.valid).toBe(true);
  });
});

describe("MoveValidator.canLayMelds – opening requirement", () => {
  // canLayMelds requires hand data (else MISSING_HAND_DATA) and forbids laying
  // every card in hand, so each hand carries a spare card.
  const spare = card("CLUB", 2);

  test("player not opened – melds totalling at least 51 → allowed", () => {
    const tenSet = [card("SPADE", 10), card("HEART", 10), card("CLUB", 10)]; // 30
    const nineRun = [
      card("DIAMOND", 7),
      card("DIAMOND", 8),
      card("DIAMOND", 9),
    ]; // 24
    const hand = [...tenSet, ...nineRun, spare];
    const state = createTestState({
      phase: "MELD",
      players: [
        {
          id: "p1",
          name: "Alice",
          handSize: hand.length,
          hasOpened: false,
          melds: [],
          hand,
        },
      ],
    });

    expect(
      MoveValidator.canLayMelds("p1", [tenSet, nineRun], state, 51).valid,
    ).toBe(true);
  });

  test("player not opened – melds below 51 → rejected", () => {
    const tenSet = [card("SPADE", 10), card("HEART", 10), card("CLUB", 10)]; // 30
    const sixRun = [card("DIAMOND", 4), card("DIAMOND", 5), card("DIAMOND", 6)]; // 15
    const hand = [...tenSet, ...sixRun, spare];
    const state = createTestState({
      phase: "MELD",
      players: [
        {
          id: "p1",
          name: "Alice",
          handSize: hand.length,
          hasOpened: false,
          melds: [],
          hand,
        },
      ],
    });

    const result = MoveValidator.canLayMelds("p1", [tenSet, sixRun], state, 51);
    expect(result.valid).toBe(false);
    expect(result.errorCode).toBe("INSUFFICIENT_POINTS");
  });

  test("player already opened – no point requirement", () => {
    const run = [card("HEART", 2), card("HEART", 3), card("HEART", 4)]; // 9 points
    const hand = [...run, spare];
    const state = createTestState({
      phase: "MELD",
      players: [
        {
          id: "p1",
          name: "Alice",
          handSize: hand.length,
          hasOpened: true,
          melds: [],
          hand,
        },
      ],
    });

    expect(MoveValidator.canLayMelds("p1", [run], state, 51).valid).toBe(true);
  });

  test("missing hand data is rejected rather than assumed valid", () => {
    const state = createTestState({
      phase: "MELD",
      players: [
        { id: "p1", name: "Alice", handSize: 3, hasOpened: true, melds: [] },
      ],
    });
    const result = MoveValidator.canLayMelds(
      "p1",
      [[card("HEART", 2), card("HEART", 3), card("HEART", 4)]],
      state,
      51,
    );
    expect(result.valid).toBe(false);
    expect(result.errorCode).toBe("MISSING_HAND_DATA");
  });
});

describe("MoveValidator.canTakeFinishingCard", () => {
  test("valid: hand size 14, not opened, finishing card available", () => {
    const state = createTestState({
      currentPlayerId: "p1",
      phase: GamePhase.DRAW,
      players: [
        { id: "p1", name: "Alice", handSize: 14, hasOpened: false, melds: [] },
      ],
      finishingCard: card("HEART", 5),
      finishingCardDrawn: false,
    });
    const result = MoveValidator.canTakeFinishingCard("p1", state);
    expect(result.valid).toBe(true);
  });

  test("invalid: already opened", () => {
    const state = createTestState({
      players: [
        { id: "p1", name: "Alice", handSize: 14, hasOpened: true, melds: [] },
      ],
      finishingCard: card("HEART", 5),
    });
    const result = MoveValidator.canTakeFinishingCard("p1", state);
    expect(result.valid).toBe(false);
    expect(result.errorCode).toBe("ALREADY_OPENED");
  });

  test("invalid: hand size not 14", () => {
    const state = createTestState({
      players: [
        { id: "p1", name: "Alice", handSize: 13, hasOpened: false, melds: [] },
      ],
      finishingCard: card("HEART", 5),
    });
    const result = MoveValidator.canTakeFinishingCard("p1", state);
    expect(result.valid).toBe(false);
    expect(result.errorCode).toBe("WRONG_HAND_SIZE");
  });
});

describe("MoveValidator.canAddToMeld – multiplayer rules", () => {
  test("cannot add to opponent meld if not opened yet", () => {
    const state: ValidatableGameState = {
      currentPlayerId: "p1",
      phase: "MELD",
      players: [
        {
          id: "p1",
          name: "Alice",
          handSize: 5,
          hasOpened: false,
          melds: [],
          hand: [card("HEART", 4)],
        },
        {
          id: "p2",
          name: "Bob",
          handSize: 10,
          hasOpened: true,
          melds: [[card("HEART", 5), card("HEART", 6), card("HEART", 7)]],
        },
      ],
      drawPileSize: 20,
      discardPileTop: null,
      finishingCard: null,
      finishingCardDrawn: false,
      turnNumber: 5,
    };
    const result = MoveValidator.canAddToMeld("p1", "HEART-4", "p2", 0, state);
    expect(result.valid).toBe(false);
    expect(result.errorCode).toBe("NOT_OPENED");
  });

  test("can add to opponent meld after opening", () => {
    const state: ValidatableGameState = {
      ...createTestState(),
      phase: "MELD",
      players: [
        {
          id: "p1",
          name: "Alice",
          handSize: 5,
          hasOpened: true,
          melds: [],
          // A spare card keeps the "must keep one to discard" rule satisfied.
          hand: [card("HEART", 8), card("CLUB", 2)],
        },
        {
          id: "p2",
          name: "Bob",
          hasOpened: true,
          melds: [[card("HEART", 5), card("HEART", 6), card("HEART", 7)]],
          handSize: 3,
        },
      ],
    };
    // Need to mock hand so card ownership passes
    const result = MoveValidator.canAddToMeld("p1", "HEART-8", "p2", 0, state, [
      card("HEART", 8),
    ]);
    expect(result.valid).toBe(true);
  });

  test("cannot add the last card in hand to a meld", () => {
    // Going out is always via a discard; attaching the final card would leave
    // an empty hand in MELD phase, where no discard (and no turn end) exists.
    const state: ValidatableGameState = {
      currentPlayerId: "p1",
      phase: "MELD",
      players: [
        {
          id: "p1",
          name: "Alice",
          handSize: 1,
          hasOpened: true,
          melds: [],
          hand: [card("SPADE", 10)],
        },
        {
          id: "p2",
          name: "Bob",
          handSize: 3,
          hasOpened: true,
          melds: [[card("HEART", 10), card("DIAMOND", 10), card("CLUB", 10)]],
        },
      ],
      drawPileSize: 20,
      discardPileTop: null,
      finishingCard: null,
      finishingCardDrawn: false,
      turnNumber: 5,
    };

    const result = MoveValidator.canAddToMeld("p1", "SPADE-10", "p2", 0, state);

    expect(result.valid).toBe(false);
    expect(result.errorCode).toBe("CARDS_REMAINING");
  });

  test("can add a card while another remains for the discard", () => {
    const state: ValidatableGameState = {
      currentPlayerId: "p1",
      phase: "MELD",
      players: [
        {
          id: "p1",
          name: "Alice",
          handSize: 2,
          hasOpened: true,
          melds: [],
          hand: [card("SPADE", 10), card("HEART", 3)],
        },
        {
          id: "p2",
          name: "Bob",
          handSize: 3,
          hasOpened: true,
          melds: [[card("HEART", 10), card("DIAMOND", 10), card("CLUB", 10)]],
        },
      ],
      drawPileSize: 20,
      discardPileTop: null,
      finishingCard: null,
      finishingCardDrawn: false,
      turnNumber: 5,
    };

    const result = MoveValidator.canAddToMeld("p1", "SPADE-10", "p2", 0, state);

    expect(result.valid).toBe(true);
  });
});

describe("MoveValidator.canGoOut", () => {
  test("valid: opened and hand has exactly 1 card", () => {
    const state = createTestState({
      phase: GamePhase.MELD,
      players: [
        {
          id: "p1",
          name: "Alice",
          handSize: 1,
          hasOpened: true,
          melds: [[card("CLUB", 2), card("CLUB", 3), card("CLUB", 4)]],
        },
      ],
    });
    const result = MoveValidator.canGoOut("p1", state);
    expect(result.valid).toBe(true);
  });

  test("invalid: not opened", () => {
    const state = createTestState({
      phase: GamePhase.MELD,
      players: [
        { id: "p1", name: "Alice", handSize: 1, hasOpened: false, melds: [] },
      ],
    });
    const result = MoveValidator.canGoOut("p1", state);
    expect(result.valid).toBe(false);
    expect(result.errorCode).toBe("NOT_OPENED");
  });

  test("invalid: hand size > 1", () => {
    const state = createTestState({
      phase: GamePhase.MELD,
      players: [
        { id: "p1", name: "Alice", handSize: 2, hasOpened: true, melds: [] },
      ],
    });
    const result = MoveValidator.canGoOut("p1", state);
    expect(result.valid).toBe(false);
    expect(result.errorCode).toBe("CARDS_REMAINING");
  });
});
