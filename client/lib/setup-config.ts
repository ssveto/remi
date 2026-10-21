// client/lib/setup-config.ts
//
// The single-player setup screen owns mutable UI state (counters, checkbox,
// difficulty) and turns it into the config handed to the engine. Keeping that
// mapping here makes it testable without a DOM, and pins the one invariant that
// is easy to get wrong: the table is the bots plus the human.

import { GAME_CONFIG, type AIDifficulty } from "@shared/index";
import type { SinglePlayerConfig } from "../single-player-setup";

export interface SetupState {
  /** Number of bots chosen on the screen. */
  bots: number;
  rounds: number;
  difficulty: AIDifficulty;
  predictionEnabled: boolean;
}

export const SETUP_LIMITS = {
  MIN_BOTS: 1,
  MAX_BOTS: 5,
} as const;

/** Clamp a bot count to what the screen allows. */
export function clampBots(value: number): number {
  if (!Number.isFinite(value)) return SETUP_LIMITS.MIN_BOTS;
  return Math.min(
    SETUP_LIMITS.MAX_BOTS,
    Math.max(SETUP_LIMITS.MIN_BOTS, Math.round(value)),
  );
}

/** Clamp a round count to the game's own limits. */
export function clampRounds(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(GAME_CONFIG.MAX_ROUNDS, Math.max(1, Math.round(value)));
}

/**
 * Build the engine config from the screen's state.
 *
 * `maxPlayers` is `bots + 1` — the human always takes one seat, and the engine
 * derives the number of AI players from the remainder.
 */
export function buildSinglePlayerConfig(state: SetupState): SinglePlayerConfig {
  const bots = clampBots(state.bots);
  return {
    maxPlayers: bots + 1,
    rounds: clampRounds(state.rounds),
    aiCount: bots,
    aiDifficulty: state.difficulty,
    predictionEnabled: state.predictionEnabled,
  };
}
