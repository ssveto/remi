// shared/scoring/round-scoring.ts
//
// Single source of truth for end-of-round scoring and the "guess the round"
// prediction bonuses. Both the authoritative server (ServerGameState) and the
// single-player engine feed through these helpers so the two modes cannot
// drift apart.

import { type CardData, getCardPoints } from "../types/card-data.types";

/** Flat penalty for a player who never opened (laid melds) this round. */
export const DEADWOOD_NOT_OPENED_PENALTY = 100;

/** Winner's base round score when they take the round normally. */
export const WINNER_ROUND_SCORE = -40;
/** Winner's round score when they go out using the finishing card. */
export const WINNER_FINISHING_CARD_SCORE = -100;
/** Winner's round score when they open and finish in the same turn. */
export const WINNER_OPENED_AND_FINISHED_SCORE = -140;

/**
 * Prediction stakes indexed by the current streak length. A player on a streak
 * of 0 risks 5, then 7, then 9, and 10 once the streak reaches 3+.
 */
export const PREDICTION_POINTS = [5, 7, 9, 10] as const;

export interface RoundEndFlags {
  /** The winner went out using the special finishing card. */
  usedFinishingCard: boolean;
  /** The winner laid their opening melds and finished in the same turn. */
  openedAndFinished: boolean;
}

/**
 * Deadwood penalty for a single player's remaining hand. Unopened players pay a
 * flat penalty regardless of what is left in their hand.
 */
export function calculateHandPenalty(
  hasOpened: boolean,
  hand: readonly CardData[],
): number {
  if (!hasOpened) return DEADWOOD_NOT_OPENED_PENALTY;
  return hand.reduce((sum, card) => sum + getCardPoints(card), 0);
}

/**
 * Score a single round for every player.
 *
 * Pure: the caller supplies the turn order, the winner, each player's remaining
 * hand, a predicate for whether each player has opened, and the round-end
 * flags. Loser penalties are doubled when the round ended "big" (finishing
 * card or open-and-finish); the winner's score is fixed and independent of the
 * losers' hands. Keys are preserved in the returned Map.
 */
export function calculateRoundScores<T>(
  players: readonly T[],
  winner: T,
  hands: ReadonlyMap<T, readonly CardData[]>,
  hasOpened: (player: T) => boolean,
  flags: RoundEndFlags,
): Map<T, number> {
  const scores = new Map<T, number>();
  const { usedFinishingCard, openedAndFinished } = flags;

  const loserPenaltyMultiplier = usedFinishingCard || openedAndFinished ? 2 : 1;

  for (const player of players) {
    if (player === winner) continue;
    const hand = hands.get(player) ?? [];
    const penalty = calculateHandPenalty(hasOpened(player), hand);
    scores.set(player, penalty * loserPenaltyMultiplier);
  }

  let winnerScore = WINNER_ROUND_SCORE;
  if (openedAndFinished) {
    winnerScore = WINNER_OPENED_AND_FINISHED_SCORE;
  } else if (usedFinishingCard) {
    winnerScore = WINNER_FINISHING_CARD_SCORE;
  }
  scores.set(winner, winnerScore);

  return scores;
}

/** Stake a player is betting when they predict they will win, given a streak. */
export function predictionPointsForStreak(streak: number): number {
  const index = Math.min(Math.max(streak, 0), PREDICTION_POINTS.length - 1);
  return PREDICTION_POINTS[index];
}

/** The streak that follows a prediction: +1 (capped) when correct, else reset. */
export function nextPredictionStreak(
  currentStreak: number,
  predictedWin: boolean,
): number {
  if (!predictedWin) return 0;
  return Math.min(currentStreak + 1, PREDICTION_POINTS.length - 1);
}

/**
 * Apply "guess the round" bonuses/penalties to already-computed round scores.
 * A correct prediction subtracts the stake (more negative = better); a wrong
 * one adds it. Mutates and returns `scores`. Callers update their own streak
 * maps using {@link nextPredictionStreak}.
 */
export function applyPredictionScoring<T>(
  players: readonly T[],
  winner: T,
  scores: Map<T, number>,
  predictions: ReadonlyMap<T, boolean>,
  streaks: ReadonlyMap<T, number>,
): Map<T, number> {
  for (const player of players) {
    if (!predictions.get(player)) continue; // didn't predict a win

    const points = predictionPointsForStreak(streaks.get(player) ?? 0);
    const current = scores.get(player) ?? 0;

    if (player === winner) {
      scores.set(player, current - points); // bonus
    } else {
      scores.set(player, current + points); // penalty
    }
  }
  return scores;
}
