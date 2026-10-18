// shared/AI/deck.test.ts
//
// Deck builds the shoe and manages the draw/discard piles. The single-player
// Remi engine relies on recycling the discard pile when the draw pile empties.
import { Deck } from "./deck";
import { Card } from "./card";

describe("Deck construction", () => {
  it("builds 54 cards per deck (52 + 2 jokers)", () => {
    const deck = new Deck(1);
    expect(deck.cards).toHaveLength(54);
    const jokers = deck.cards.filter(
      (c) => c.suit === "JOKER_RED" || c.suit === "JOKER_BLACK",
    );
    expect(jokers).toHaveLength(2);
  });

  it("supports multiple decks", () => {
    expect(new Deck(2).cards).toHaveLength(108);
    expect(new Deck(4).cards).toHaveLength(216);
  });

  it("starts with a full draw pile and an empty discard pile", () => {
    const deck = new Deck(1);
    expect(deck.drawPile).toHaveLength(54);
    expect(deck.discardPile).toHaveLength(0);
  });
});

describe("Deck draw & reset", () => {
  it("draw removes from the top of the draw pile", () => {
    const deck = new Deck(1);
    const top = deck.drawPile[0];
    const drawn = deck.draw();
    expect(drawn).toBe(top);
    expect(deck.drawPile).toHaveLength(53);
  });

  it("returns undefined when exhausted", () => {
    const deck = new Deck(1);
    for (let i = 0; i < 54; i++) deck.draw();
    expect(deck.draw()).toBeUndefined();
  });

  it("reset restores the whole shoe and clears the discard pile", () => {
    const deck = new Deck(1);
    deck.draw();
    deck.draw();
    deck.discardPile.push(new Card("HEART", 2));
    deck.reset();
    expect(deck.drawPile).toHaveLength(54);
    expect(deck.discardPile).toHaveLength(0);
  });
});

describe("Deck.shuffleInDiscardPile", () => {
  it("moves the discard pile into the draw pile, face-up", () => {
    const deck = new Deck(1);
    const a = deck.draw()!;
    const b = deck.draw()!;
    deck.discardPile.push(a, b);
    const drawBefore = deck.drawPile.length;
    expect(a.isFaceUp).toBe(false);

    deck.shuffleInDiscardPile();

    expect(deck.discardPile).toHaveLength(0);
    expect(deck.drawPile).toHaveLength(drawBefore + 2);
    expect(a.isFaceUp).toBe(true);
    expect(b.isFaceUp).toBe(true);
  });
});
