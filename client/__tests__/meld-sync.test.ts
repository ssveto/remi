import { describe, expect, it } from "@jest/globals";
import { Card } from "../lib/card";
import { planMeldSync } from "../scenes/managers/meld-sync";

const makeCard = (id: string, value = 5) => new Card("HEART", value, true, id);

const snapshot = (cards: Card[]) => ({ cardIds: cards.map((c) => c.id) });

describe("planMeldSync", () => {
  it("produces no work when melds are unchanged", () => {
    const meld = [makeCard("a", 5), makeCard("b", 6), makeCard("c", 7)];
    const plan = planMeldSync([snapshot(meld)], [meld]);

    expect(plan.create).toEqual([]);
    expect(plan.remove).toEqual([]);
    expect(plan.update).toHaveLength(1);
    expect(plan.update[0].addCards).toEqual([]);
    expect(plan.update[0].removeCardIds).toEqual([]);
    expect(plan.update[0].desiredCards).toEqual(meld);
  });

  it("reports only the new card when one is appended", () => {
    const existing = [makeCard("a", 5), makeCard("b", 6)];
    const added = makeCard("c", 7);
    const plan = planMeldSync([snapshot(existing)], [[...existing, added]]);

    expect(plan.update[0].addCards).toEqual([added]);
    expect(plan.update[0].removeCardIds).toEqual([]);
    expect(plan.create).toEqual([]);
    expect(plan.remove).toEqual([]);
  });

  it("reports only the removed card when one disappears", () => {
    const first = makeCard("a", 5);
    const second = makeCard("b", 6);
    const plan = planMeldSync([snapshot([first, second])], [[first]]);

    expect(plan.update[0].addCards).toEqual([]);
    expect(plan.update[0].removeCardIds).toEqual(["b"]);
  });

  it("preserves a reordered meld with no add/remove churn", () => {
    const first = makeCard("a", 5);
    const second = makeCard("b", 6);
    const plan = planMeldSync([snapshot([first, second])], [[second, first]]);

    expect(plan.update[0].addCards).toEqual([]);
    expect(plan.update[0].removeCardIds).toEqual([]);
    expect(plan.update[0].desiredCards).toEqual([second, first]);
  });

  it("creates melds appended at the end", () => {
    const first = makeCard("a", 5);
    const createdCards = [makeCard("b", 6), makeCard("c", 7)];
    const plan = planMeldSync([snapshot([first])], [[first], createdCards]);

    expect(plan.create).toEqual([{ meldIndex: 1, cards: createdCards }]);
    expect(plan.remove).toEqual([]);
    expect(plan.update).toHaveLength(1);
  });

  it("removes melds that no longer exist", () => {
    const first = [makeCard("a", 5)];
    const second = [makeCard("b", 6)];
    const plan = planMeldSync([snapshot(first), snapshot(second)], [first]);

    expect(plan.remove).toEqual([1]);
    expect(plan.create).toEqual([]);
    expect(plan.update).toHaveLength(1);
  });

  it("handles empty -> populated -> empty transitions", () => {
    const cards = [makeCard("a", 5), makeCard("b", 6)];

    const populated = planMeldSync([], [cards]);
    expect(populated.create).toEqual([{ meldIndex: 0, cards }]);
    expect(populated.update).toEqual([]);

    const emptied = planMeldSync([snapshot(cards)], []);
    expect(emptied.remove).toEqual([0]);
    expect(emptied.create).toEqual([]);
    expect(emptied.update).toEqual([]);
  });

  it("does not mutate its inputs", () => {
    const cards = [makeCard("a", 5)];
    const existing = [snapshot(cards)];
    const desired = [cards];

    planMeldSync(existing, desired);

    expect(existing[0].cardIds).toEqual(["a"]);
    expect(desired[0]).toBe(cards);
    expect(cards.map((c) => c.id)).toEqual(["a"]);
  });
});
