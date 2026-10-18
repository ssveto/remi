// client/__tests__/draw-from-discard.test.ts
//
// Phaser-free coverage of the "drew from discard / took finishing card" guard
// decision used by MultiplayerHandler.handleDiscard.
import { describe, expect, it } from "@jest/globals";
import { classifySpecialDraw } from "../lib/draw-from-discard";

const hand = (serverIds: string[]) => ({
  count: serverIds.length,
  serverIds,
});

describe("classifySpecialDraw", () => {
  it("returns none when no special draw is active", () => {
    expect(
      classifySpecialDraw(
        { drewFromDiscardId: null, tookFinishingCard: false },
        hand(["a", "b"]),
      ),
    ).toBe("none");
  });

  it("prompts to use/reverse while the drawn discard card is still in hand", () => {
    expect(
      classifySpecialDraw(
        { drewFromDiscardId: "drawn", tookFinishingCard: false },
        hand(["a", "drawn", "b"]),
      ),
    ).toBe("use-drawn-from-discard");
  });

  it("stops prompting once the drawn discard card was used in a meld", () => {
    expect(
      classifySpecialDraw(
        { drewFromDiscardId: "drawn", tookFinishingCard: false },
        hand(["a", "b"]),
      ),
    ).toBe("none");
  });

  it("prompts to finish/reverse when the finishing card hand is too large", () => {
    expect(
      classifySpecialDraw(
        { drewFromDiscardId: null, tookFinishingCard: true },
        hand(["a", "b", "c"]),
      ),
    ).toBe("finish-with-drawn-card");
  });

  it("lets the player finish when only one card remains", () => {
    expect(
      classifySpecialDraw(
        { drewFromDiscardId: null, tookFinishingCard: true },
        hand(["a"]),
      ),
    ).toBe("none");
  });

  it("treats an unused discard draw as the higher-priority prompt", () => {
    expect(
      classifySpecialDraw(
        { drewFromDiscardId: "drawn", tookFinishingCard: true },
        hand(["drawn", "a", "b"]),
      ),
    ).toBe("use-drawn-from-discard");
  });
});
