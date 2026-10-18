// client/__tests__/ai-timing.test.ts
//
// Locks in the single-player bot pacing contract: the pre-move pause plus the
// bot's move sequence must add up to exactly one second, and the move sequence
// is composed entirely of the documented steps. If someone retunes a delay
// without keeping the total at 1s, this fails.
import { describe, expect, it } from "@jest/globals";
import { AI_TIMING, AI_TURN_TOTAL_MS } from "../lib/ai-timing";

describe("AI_TIMING", () => {
  it("keeps a single bot turn (pause + move) at exactly 1 second", () => {
    expect(AI_TIMING.TURN_PAUSE + AI_TIMING.TURN_DURATION).toBe(
      AI_TURN_TOTAL_MS,
    );
    expect(AI_TURN_TOTAL_MS).toBe(1000);
  });

  it("composes the move sequence from its documented steps", () => {
    const sequence =
      AI_TIMING.INITIAL_DELAY +
      AI_TIMING.THINK_DELAY +
      AI_TIMING.MELD_ADDITION_BUDGET +
      AI_TIMING.DISCARD_DELAY;

    expect(sequence).toBe(AI_TIMING.TURN_DURATION);
  });
});
