// client/__tests__/single-player-undo.test.ts
//
// Snapshot bookkeeping for the single-player undo: save, mutate, read back and
// clear. Uses a hand-rolled Remi stub so no engine modules are pulled in.
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { SinglePlayerUndo } from "../lib/single-player-undo";

function card(id: string) {
  return { id, suit: "HEART", value: 5, isFaceUp: true } as never;
}

function makeRemi() {
  return {
    getPlayerHand: jest.fn(() => [card("h1"), card("h2")]),
    getPlayerMelds: jest.fn(() => [[card("m1"), card("m2"), card("m3")]]),
    getPhase: jest.fn(() => "DRAW"),
    getFinishingCard: jest.fn(() => card("f1")),
    getState: jest.fn(() => ({ playersHaveOpened: [true, false] })),
  };
}

describe("SinglePlayerUndo", () => {
  let undo: SinglePlayerUndo;
  let remi: ReturnType<typeof makeRemi>;

  beforeEach(() => {
    undo = new SinglePlayerUndo();
    remi = makeRemi();
  });

  it("starts with no snapshot", () => {
    expect(undo.hasSnapshot()).toBe(false);
    expect(undo.getSnapshot()).toBeNull();
  });

  it("captures the current hand, melds, phase and finishing card", () => {
    undo.saveSnapshot(remi as never);

    const snapshot = undo.getSnapshot()!;
    expect(undo.hasSnapshot()).toBe(true);
    expect(snapshot.hand.map((c) => c.id)).toEqual(["h1", "h2"]);
    expect(snapshot.melds[0].map((c) => c.id)).toEqual(["m1", "m2", "m3"]);
    expect(snapshot.phase).toBe("DRAW");
    expect(snapshot.finishingCard?.id).toBe("f1");
    expect(snapshot.discardCard).toBeNull();
    expect(snapshot.drewFromDiscard).toBe(false);
    expect(snapshot.playersHaveOpened).toEqual([true, false]);
  });

  it("records the discarded card and draw source after a snapshot", () => {
    undo.saveSnapshot(remi as never);
    undo.setDiscardCard(card("d1"));
    undo.setDrewFromDiscard(true);

    const snapshot = undo.getSnapshot()!;
    expect(snapshot.discardCard?.id).toBe("d1");
    expect(snapshot.drewFromDiscard).toBe(true);
  });

  it("ignores mutations when no snapshot was taken", () => {
    expect(() => undo.setDiscardCard(card("d1"))).not.toThrow();
    expect(() => undo.setDrewFromDiscard(true)).not.toThrow();
    expect(undo.getSnapshot()).toBeNull();
  });

  it("clears the snapshot", () => {
    undo.saveSnapshot(remi as never);
    undo.clear();
    expect(undo.hasSnapshot()).toBe(false);
    expect(undo.getSnapshot()).toBeNull();
  });
});
