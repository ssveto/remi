// client/lib/draw-from-discard.ts
//
// Pure decision logic for the "drew from discard / took finishing card but did
// not use it" guards inside MultiplayerHandler.handleDiscard. Extracted so the
// prompt/continue/reverse decision can be unit tested without importing Phaser
// (same pattern as lib/meld-selection.ts).

/**
 * What the discard handler should do before accepting a discard:
 * - `none`                     → proceed with the discard.
 * - `use-drawn-from-discard`   → the card drawn from the discard pile is still
 *                                in hand; the player must either use it in a
 *                                meld (continue) or reverse the draw.
 * - `finish-with-drawn-card`   → the finishing card was taken but the hand is
 *                                too large; the player must go out (continue)
 *                                or reverse the draw.
 */
export type SpecialDrawPrompt =
  "none" | "use-drawn-from-discard" | "finish-with-drawn-card";

export interface SpecialDrawState {
  /** Server id of the card drawn from discard this turn, if any. */
  drewFromDiscardId: string | null;
  /** Whether the finishing card was taken this turn. */
  tookFinishingCard: boolean;
}

export interface SpecialDrawHand {
  /** Number of cards currently in hand. */
  count: number;
  /** Server ids of the cards currently in hand. */
  serverIds: string[];
}

export function classifySpecialDraw(
  state: SpecialDrawState,
  hand: SpecialDrawHand,
): SpecialDrawPrompt {
  if (
    state.drewFromDiscardId &&
    hand.serverIds.includes(state.drewFromDiscardId)
  ) {
    return "use-drawn-from-discard";
  }

  if (state.tookFinishingCard && hand.count > 1) {
    return "finish-with-drawn-card";
  }

  return "none";
}
