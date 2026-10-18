// shared/AI/card.test.ts
//
// The Card value object underpins the whole engine (ids are used for all
// membership/dedup logic). Cover construction, identity, joker detection,
// serialization, and the legacy score helper.
import { Card } from "./card";

describe("Card construction & identity", () => {
  it("uses the provided serverId as the card id", () => {
    const card = new Card("HEART", 7, true, "srv-1");
    expect(card.id).toBe("srv-1");
    expect(card.serverId).toBe("srv-1");
    expect(card.suit).toBe("HEART");
    expect(card.value).toBe(7);
    expect(card.isFaceUp).toBe(true);
  });

  it("generates an id when none is supplied", () => {
    const card = new Card("SPADE", 3);
    expect(card.id).toContain("SPADE_3");
    // Two generated cards are distinct.
    expect(new Card("SPADE", 3).id).not.toBe(card.id);
  });

  it("equals compares by id, not by value", () => {
    const a = new Card("HEART", 5, true, "same");
    const b = new Card("CLUB", 9, true, "same");
    const c = new Card("HEART", 5, true, "different");
    expect(a.equals(b)).toBe(true);
    expect(a.equals(c)).toBe(false);
  });

  it("flip toggles face-up state", () => {
    const card = new Card("HEART", 5);
    expect(card.isFaceUp).toBe(false);
    card.flip();
    expect(card.isFaceUp).toBe(true);
    expect(card.faceUp).toBe(true);
  });

  it("toString includes the value and a short id suffix", () => {
    const card = new Card("HEART", 10, true, "abcdefgh1234");
    expect(card.toString()).toContain("10");
    expect(card.toString()).toContain("efgh1234"); // last 8 chars of the id
  });
});

describe("Card.isJoker / toCardData", () => {
  it("detects jokers by suit", () => {
    expect(new Card("JOKER_RED", 14).isJoker).toBe(true);
    expect(new Card("JOKER_BLACK", 14).isJoker).toBe(true);
    expect(new Card("HEART", 14).isJoker).toBe(false);
  });

  it("serializes to plain CardData", () => {
    const card = new Card("DIAMOND", 12, true, "id-1");
    expect(card.toCardData()).toEqual({
      id: "id-1",
      suit: "DIAMOND",
      value: 12,
      isFaceUp: true,
    });
  });
});

describe("Card.getScoreValueFromData", () => {
  it("scores jokers 25 regardless of value", () => {
    expect(Card.getScoreValueFromData({ suit: "JOKER_RED", value: 14 })).toBe(
      25,
    );
    expect(Card.getScoreValueFromData({ suit: "JOKER_BLACK", value: 0 })).toBe(
      25,
    );
  });

  it("scores string face/number values", () => {
    expect(Card.getScoreValueFromData({ suit: "HEART", value: "Ace" })).toBe(
      10,
    );
    expect(Card.getScoreValueFromData({ suit: "HEART", value: "King" })).toBe(
      10,
    );
    expect(Card.getScoreValueFromData({ suit: "HEART", value: "Queen" })).toBe(
      10,
    );
    expect(Card.getScoreValueFromData({ suit: "HEART", value: "Jack" })).toBe(
      10,
    );
    expect(Card.getScoreValueFromData({ suit: "HEART", value: "7" })).toBe(7);
    expect(
      Card.getScoreValueFromData({ suit: "HEART", value: "not-a-number" }),
    ).toBe(5);
  });

  it("scores numeric values", () => {
    expect(Card.getScoreValueFromData({ suit: "HEART", value: 5 })).toBe(5);
    expect(Card.getScoreValueFromData({ suit: "HEART", value: 11 })).toBe(10);
    expect(Card.getScoreValueFromData({ suit: "HEART", value: 14 })).toBe(10);
  });
});
