import type { Suit } from "../types/card-data.types";

export const CARD_SUIT = {
  HEART: "HEART",
  DIAMOND: "DIAMOND",
  SPADE: "SPADE",
  CLUB: "CLUB",
  JOKER_RED: "JOKER_RED",
  JOKER_BLACK: "JOKER_BLACK",
} as const;

export type CardSuit = Suit;

export type CardValue =
  | 1
  | 2
  | 3
  | 4
  | 5
  | 6
  | 7
  | 8
  | 9
  | 10
  | 11
  | 12
  | 13
  | 14;
