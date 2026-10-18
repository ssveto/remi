// client/lib/ai-timing.ts
//
// Single source of truth for single-player bot pacing.
//
// A bot's turn is intentionally fixed: the pause before the bot acts plus the
// time it spends drawing, laying melds and discarding must total exactly
// AI_TURN_TOTAL_MS (1 second), no matter how many melds it plays. Keeping the
// numbers here (instead of scattered through the scene) makes that guarantee
// easy to verify.

/** Total time a single bot turn is allowed to take, including the pre-move pause. */
export const AI_TURN_TOTAL_MS = 1000;

export const AI_TIMING = {
  /** Pause before the bot's move sequence begins. */
  TURN_PAUSE: 500,
  /** Total duration of the bot's move sequence (draw -> meld -> discard). */
  TURN_DURATION: 500,
  /** Delay before the move sequence kicks off. */
  INITIAL_DELAY: 100,
  /** Time the bot "thinks" after drawing, before laying melds. */
  THINK_DELAY: 100,
  /** Time budget shared by all cards the bot adds to existing melds. */
  MELD_ADDITION_BUDGET: 200,
  /** Pause after melding, before the bot discards. */
  DISCARD_DELAY: 100,
} as const;
