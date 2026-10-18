// client/lib/meld-selection.ts
//
// Pure meld-selection validation extracted from MultiplayerHandler so it can be
// unit tested without importing Phaser. The handler delegates here.
import type { CardData } from "../../shared/types/card-data.types";
import { MeldValidator } from "../../shared/validation/meld-validator";
import type { Card } from "../../shared/AI/card";

export interface MeldSelectionResult {
  score: number;
  isValid: boolean;
  meetsOpenRequirement: boolean;
  validMelds: Card[][];
  invalidCards: Card[];
}

/** The server rejects an opening meld below this many points. */
const OPENING_REQUIREMENT = 51;

/**
 * Validate a group of selected cards, splitting them into every valid meld it
 * can find. Cards that belong to no meld are returned as `invalidCards`, which
 * makes the whole selection invalid.
 */
export function validateMeldSelection(
  selectedCards: Card[],
  hasOpened: boolean,
): MeldSelectionResult {
  if (selectedCards.length < 3) {
    return {
      score: 0,
      isValid: false,
      meetsOpenRequirement: false,
      validMelds: [],
      invalidCards: selectedCards,
    };
  }

  // Convert to CardData for the shared validator. Client cards carry the
  // server-assigned id on `serverId`.
  const cardData: CardData[] = selectedCards.map((card) => ({
    id: card.serverId || card.id,
    suit: card.suit as CardData["suit"],
    value: card.value,
    isFaceUp: card.isFaceUp,
  }));

  const validMeldGroups = MeldValidator.splitIntoMeldGroups(cardData);

  const cardsInMelds = new Set(validMeldGroups.flat().map((c) => c.id));
  const invalidCardData = cardData.filter((c) => !cardsInMelds.has(c.id));

  const idOf = (card: Card) => card.serverId || card.id;
  const findOriginal = (id: string) =>
    selectedCards.find((c) => idOf(c) === id)!;

  const validMelds = validMeldGroups
    .map((meldGroup) => meldGroup.map((cd) => findOriginal(cd.id)))
    .filter((meld) => meld.length >= 3);

  const invalidCards = invalidCardData
    .map((cd) => findOriginal(cd.id))
    .filter(Boolean);

  const score = validMeldGroups.reduce(
    (sum, meld) => sum + MeldValidator.calculateMeldScore(meld),
    0,
  );

  const isValid = validMelds.length > 0 && invalidCards.length === 0;
  const meetsOpenRequirement = hasOpened || score >= OPENING_REQUIREMENT;

  return {
    score,
    isValid,
    meetsOpenRequirement,
    validMelds,
    invalidCards,
  };
}
