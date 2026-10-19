// server/src/models/game-state/deck.ts
//
// Deck construction, shuffling and the hand-quality check used when dealing.
// Extracted from ServerGameState so the card mechanics are testable without a
// live game instance.
import type { CardData } from "../../../../shared";

/**
 * Build a standard shoe: `numDecks` copies of 52 cards plus one red and one
 * black joker each, all face down. Card order matches the original
 * initializeDecks() implementation exactly (suits, then values, then jokers).
 */
export function createStandardDeck(
  numDecks: number,
  generateCardId: () => string,
): CardData[] {
  const suits: Array<"HEART" | "DIAMOND" | "SPADE" | "CLUB"> = [
    "HEART",
    "DIAMOND",
    "SPADE",
    "CLUB",
  ];
  const deck: CardData[] = [];

  for (let d = 0; d < numDecks; d++) {
    // Add regular cards (1-13)
    for (const suit of suits) {
      for (let value = 1; value <= 13; value++) {
        deck.push({
          id: generateCardId(),
          suit,
          value,
          isFaceUp: false,
        });
      }
    }

    // Add jokers
    deck.push({
      id: generateCardId(),
      suit: "JOKER_RED",
      value: 14,
      isFaceUp: false,
    });
    deck.push({
      id: generateCardId(),
      suit: "JOKER_BLACK",
      value: 14,
      isFaceUp: false,
    });
  }

  return deck;
}

/** Fisher-Yates shuffle, in place. */
export function shuffleInPlace<T>(items: T[]): void {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
}

/**
 * Re-deal when a hand is too degenerate to play: any single card appears three
 * or more times, or the hand holds three or more distinct pairs.
 */
export function handNeedsReshuffle(hand: readonly CardData[]): boolean {
  const counts = new Map<string, number>();
  let distinctPairsCount = 0;

  for (const card of hand) {
    if (card.suit === "JOKER_RED" || card.suit === "JOKER_BLACK") continue;

    const key = `${card.suit}|${card.value}`;
    const newCount = (counts.get(key) ?? 0) + 1;
    counts.set(key, newCount);

    // CONDITION 1: A single card type appears 3 or more times
    if (newCount >= 3) {
      return true;
    }

    // CONDITION 2: Keep track of distinct pairs
    // The moment a card hits exactly 2, we found another unique pair
    if (newCount === 2) {
      distinctPairsCount++;
      if (distinctPairsCount >= 3) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Select the finishing card (upcard): a random non-joker from the shoe.
 * Returns the card together with its index in the pile so the caller can
 * splice it out. Returns null when the shoe holds only jokers.
 */
export function pickFinishingCard(
  drawPile: readonly CardData[],
): { card: CardData; index: number } | null {
  const nonJokerIndices: number[] = [];
  drawPile.forEach((card, index) => {
    if (card.suit !== "JOKER_RED" && card.suit !== "JOKER_BLACK") {
      nonJokerIndices.push(index);
    }
  });

  if (nonJokerIndices.length === 0) return null;

  const randomIndex = Math.floor(Math.random() * nonJokerIndices.length);
  const index = nonJokerIndices[randomIndex];
  return { card: drawPile[index], index };
}
