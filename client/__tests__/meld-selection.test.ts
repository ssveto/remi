// client/__tests__/meld-selection.test.ts
//
// Covers the pure meld-selection validation used by the multiplayer client
// (extracted from MultiplayerHandler so it runs without Phaser). This replaces
// the stale validateSelection block from the old, never-run multiplayer suite.
import { describe, expect, it } from "@jest/globals";
import { validateMeldSelection } from "../lib/meld-selection";
import type { Card } from "../lib/card";
import type { Suit } from "../../shared/types/card-data.types";

// Client cards carry the server id on `serverId`; mirror that here.
function card(suit: Suit, value: number, id: string): Card {
  return { suit, value, id, serverId: id, isFaceUp: true } as unknown as Card;
}

describe("validateMeldSelection", () => {
  it("rejects selections smaller than a meld", () => {
    const cards = [card("HEART", 3, "h3")];
    const result = validateMeldSelection(cards, false);
    expect(result.isValid).toBe(false);
    expect(result.score).toBe(0);
    expect(result.validMelds).toEqual([]);
    expect(result.invalidCards).toEqual(cards);
  });

  it("accepts a run of three", () => {
    const cards = [
      card("HEART", 4, "h4"),
      card("HEART", 5, "h5"),
      card("HEART", 6, "h6"),
    ];
    const result = validateMeldSelection(cards, false);
    expect(result.isValid).toBe(true);
    expect(result.score).toBe(15);
    expect(result.validMelds).toHaveLength(1);
    expect(result.invalidCards).toHaveLength(0);
    // Original card objects are returned, not copies.
    expect(result.validMelds[0].every((c) => cards.includes(c))).toBe(true);
  });

  it("accepts a set of three", () => {
    const cards = [
      card("HEART", 7, "h7"),
      card("CLUB", 7, "c7"),
      card("SPADE", 7, "s7"),
    ];
    const result = validateMeldSelection(cards, false);
    expect(result.isValid).toBe(true);
    expect(result.score).toBe(21);
    expect(result.validMelds).toHaveLength(1);
  });

  it("splits a selection into two melds", () => {
    const cards = [
      card("HEART", 2, "h2"),
      card("HEART", 3, "h3"),
      card("HEART", 4, "h4"),
      card("CLUB", 10, "c10"),
      card("DIAMOND", 10, "d10"),
      card("SPADE", 10, "s10"),
    ];
    const result = validateMeldSelection(cards, false);
    expect(result.isValid).toBe(true);
    expect(result.validMelds).toHaveLength(2);
    expect(result.score).toBe(39);
  });

  it("reports leftover cards and marks the selection invalid", () => {
    const cards = [
      card("HEART", 2, "h2"),
      card("HEART", 3, "h3"),
      card("HEART", 4, "h4"),
      card("CLUB", 5, "c5"),
    ];
    const result = validateMeldSelection(cards, false);
    expect(result.isValid).toBe(false);
    expect(result.validMelds).toHaveLength(1);
    expect(result.invalidCards).toHaveLength(1);
    expect(result.invalidCards[0].id).toBe("c5");
  });

  it("does not meet the opening requirement below 51 points", () => {
    const cards = [
      card("HEART", 5, "h5"),
      card("HEART", 6, "h6"),
      card("HEART", 7, "h7"),
    ];
    const result = validateMeldSelection(cards, false);
    expect(result.score).toBe(18);
    expect(result.meetsOpenRequirement).toBe(false);
  });

  it("meets the opening requirement at 51+ points", () => {
    const cards = [
      card("HEART", 10, "h10"),
      card("DIAMOND", 10, "d10"),
      card("SPADE", 10, "s10"),
      card("CLUB", 10, "c10"),
      card("HEART", 11, "h11"),
      card("HEART", 12, "h12"),
      card("HEART", 13, "h13"),
    ];
    const result = validateMeldSelection(cards, false);
    expect(result.score).toBeGreaterThanOrEqual(51);
    expect(result.meetsOpenRequirement).toBe(true);
  });

  it("ignores the opening requirement once the player has opened", () => {
    const cards = [
      card("HEART", 5, "h5"),
      card("HEART", 6, "h6"),
      card("HEART", 7, "h7"),
    ];
    const result = validateMeldSelection(cards, true);
    expect(result.isValid).toBe(true);
    expect(result.meetsOpenRequirement).toBe(true);
  });
});
