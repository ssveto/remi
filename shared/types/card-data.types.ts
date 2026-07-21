// shared/types/card-data.types.ts
export type Suit =
  | "HEART"
  | "DIAMOND"
  | "SPADE"
  | "CLUB"
  | "JOKER_RED"
  | "JOKER_BLACK";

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
 * Get point value of a card
 */
export function getCardPoints(card: CardData): number {
  if (isJoker(card)) {
    return 25; // Jokers have no inherent point value
  }

  if (card.value === 1) return 10; // Ace = 10 points
  if (card.value >= 2 && card.value <= 10) return card.value;
  if (card.value >= 11 && card.value <= 13) return 10; // J, Q, K = 10
  if (card.value === 14) return 10; // High ace

  return 0;
}

/**
 * Convert Card class instance to CardData
 */
export function cardToCardData(card: { id: string; suit: Suit; value: number; isFaceUp: boolean }): CardData {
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
export function cardsToCardData(cards: Array<{ id: string; suit: Suit; value: number; isFaceUp: boolean }>): CardData[] {
  return cards.map(cardToCardData);
}
