// server/src/models/game-state/scoring.ts
//
// Round scoring and prediction bonuses. Extracted from ServerGameState so the
// arithmetic can be exercised against explicit inputs.
import {
  type CardData,
  applyPredictionScoring,
  calculateHandPenalty,
  calculateRoundScores,
  nextPredictionStreak,
} from "../../../../shared";

export interface RoundScoreInput {
  playerOrder: readonly string[];
  winnerId: string;
  hands: ReadonlyMap<string, readonly CardData[]>;
  hasOpened: (playerId: string) => boolean;
  usedFinishingCard: boolean;
  openedAndFinished: boolean;
}

/** Score every player's hand for a finished round. */
export function scoreRoundEnd(input: RoundScoreInput): Map<string, number> {
  return calculateRoundScores(
    input.playerOrder,
    input.winnerId,
    input.hands,
    input.hasOpened,
    {
      usedFinishingCard: input.usedFinishingCard,
      openedAndFinished: input.openedAndFinished,
    },
  );
}

/** Penalty for the cards left in a player's hand. */
export function calculateDeadwood(
  hasOpened: boolean,
  hand: readonly CardData[],
): number {
  return calculateHandPenalty(hasOpened, hand);
}

export interface PredictionScoringInput {
  playerOrder: readonly string[];
  winnerId: string;
  roundScores: Map<string, number>;
  roundPredictions: ReadonlyMap<string, boolean>;
  predictionStreaks: Map<string, number>;
}

/**
 * Apply prediction bonuses and advance each predictor's streak.
 *
 * Stake is based on the streak *before* this round's result, so bonuses are
 * applied first and the streak map is updated afterwards.
 */
export function applyPredictionScoringForRound(
  input: PredictionScoringInput,
): void {
  applyPredictionScoring(
    input.playerOrder,
    input.winnerId,
    input.roundScores,
    input.roundPredictions,
    input.predictionStreaks,
  );

  for (const playerId of input.playerOrder) {
    if (!input.roundPredictions.get(playerId)) continue;
    input.predictionStreaks.set(
      playerId,
      nextPredictionStreak(
        input.predictionStreaks.get(playerId) || 0,
        playerId === input.winnerId,
      ),
    );
  }
}
