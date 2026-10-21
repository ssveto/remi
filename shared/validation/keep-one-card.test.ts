// shared/validation/keep-one-card.test.ts
//
// An unopened player may not shed their last card.
//
// Without the rule they were left with an empty hand they could never go out
// with: every later turn drew one card and had to discard it again, so the
// table spun until the turn timer force-discarded forever. The rule is shared,
// so the client, the server and the single-player engine all apply it.
import { describe, expect, it } from "@jest/globals";
import { MoveValidator } from "./move-validator";
import type { ValidatableGameState } from "./move-validator";
import { ErrorCode } from "../constants/error-codes";
import type { CardData, Suit } from "../types/card-data.types";

function card(suit: Suit, value: number, id = `${suit}-${value}`): CardData {
  return { id, suit, value, isFaceUp: true };
}

function state(hand: CardData[], hasOpened: boolean): ValidatableGameState {
  return {
    currentPlayerId: "p1",
    phase: "MELD",
    players: [
      {
        id: "p1",
        name: "Alice",
        handSize: hand.length,
        hasOpened,
        melds: [],
        hand,
      },
      { id: "p2", name: "Bob", handSize: 14, hasOpened: false, melds: [] },
    ],
    drawPileSize: 20,
    discardPileTop: null,
    finishingCard: null,
    finishingCardDrawn: false,
    turnNumber: 5,
  };
}

describe("an unopened player must keep a card", () => {
  it("rejects discarding the only card in hand", () => {
    const hand = [card("HEART", 5)];
    const result = MoveValidator.canDiscard(
      "p1",
      "HEART-5",
      state(hand, false),
      hand,
    );

    expect(result.valid).toBe(false);
    expect(result.errorCode).toBe(ErrorCode.MUST_KEEP_CARD);
  });

  it("allows discarding down to one card", () => {
    const hand = [card("HEART", 5), card("CLUB", 9)];
    const result = MoveValidator.canDiscard(
      "p1",
      "HEART-5",
      state(hand, false),
      hand,
    );

    expect(result.valid).toBe(true);
  });

  it("allows an opened player to discard their last card (that is the win)", () => {
    const hand = [card("HEART", 5)];
    const result = MoveValidator.canDiscard(
      "p1",
      "HEART-5",
      state(hand, true),
      hand,
    );

    expect(result.valid).toBe(true);
  });
});
