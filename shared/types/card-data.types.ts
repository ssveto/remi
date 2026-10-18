// shared/types/card-data.types.ts
export type Suit =
  "HEART" | "DIAMOND" | "SPADE" | "CLUB" | "JOKER_RED" | "JOKER_BLACK";

/**
 * Serializable card data - used for validation and network transmission
 */
export interface CardData {
  id: string;
  suit: Suit;
  value: number; // 1-13 for regular cards, 14 for jokers (or Ace high in runs)
  isFaceUp: boolean;
}

/**
 * Helper to check if a card is a joker
 */
export function isJoker(card: CardData): boolean {
  return card.suit === "JOKER_RED" || card.suit === "JOKER_BLACK";
}

/**
 * Point value for a card face value (1-14). Jokers are handled by
 * getCardPoints, which checks the suit first.
 */
export function pointsForValue(value: number): number {
  if (value === 1) return 10; // Ace = 10 points
  if (value >= 2 && value <= 10) return value;
  if (value >= 11 && value <= 14) return 10; // J, Q, K, high ace = 10
  return 0;
}

/**
 * Get point value of a card. Single source of truth for scoring — the AI and
 * the worker fallback delegate here so they cannot drift apart.
 */
export function getCardPoints(card: CardData): number {
  if (isJoker(card)) {
    return 25;
  }

  return pointsForValue(card.value);
}

/**
 * Convert Card class instance to CardData
 */
export function cardToCardData(card: {
  id: string;
  suit: Suit;
  value: number;
  isFaceUp: boolean;
}): CardData {
  return {
    id: card.id,
    suit: card.suit,
    value: card.value,
    isFaceUp: card.isFaceUp,
  };
}

/**
 * Convert array of Card class instances to CardData array
 */
export function cardsToCardData(
  cards: Array<{ id: string; suit: Suit; value: number; isFaceUp: boolean }>,
): CardData[] {
  return cards.map(cardToCardData);
}
