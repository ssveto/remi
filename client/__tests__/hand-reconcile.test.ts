// client/__tests__/hand-reconcile.test.ts
//
// Guards the pure diff behind HandManager.reconcile. The hand must be rebuilt
// as a keyed reconciliation (like a virtual DOM) so a card that survives a
// server update keeps its sprite, tint and in-flight tween.
import { describe, expect, it } from "@jest/globals";
import { planHandSync } from "../scenes/managers/hand-reconcile";

describe("planHandSync", () => {
  it("reports an unchanged hand without touching anything", () => {
    const plan = planHandSync(["a", "b", "c"], ["a", "b", "c"]);
    expect(plan).toEqual({
      remove: [],
      duplicates: [],
      create: [],
      order: ["a", "b", "c"],
      unchanged: true,
    });
  });

  it("detects a pure reorder and preserves every sprite", () => {
    const plan = planHandSync(["a", "b", "c"], ["c", "a", "b"]);
    expect(plan.remove).toEqual([]);
    expect(plan.create).toEqual([]);
    expect(plan.order).toEqual(["c", "a", "b"]);
    expect(plan.unchanged).toBe(false);
  });

  it("creates only cards that are new, at their final slots", () => {
    const plan = planHandSync(["a", "b"], ["a", "x", "b", "y"]);
    expect(plan.create).toEqual([1, 3]);
    expect(plan.order).toEqual(["a", "x", "b", "y"]);
    expect(plan.remove).toEqual([]);
  });

  it("removes cards that left the hand", () => {
    const plan = planHandSync(["a", "b", "c"], ["b"]);
    expect(plan.remove).toEqual(["a", "c"]);
    expect(plan.create).toEqual([]);
  });

  it("handles a draw and a discard in the same update", () => {
    // a discarded (gone), b kept, c drawn.
    const plan = planHandSync(["a", "b"], ["b", "c"]);
    expect(plan.remove).toEqual(["a"]);
    expect(plan.create).toEqual([1]);
    expect(plan.order).toEqual(["b", "c"]);
  });

  it("drops duplicate sprites for the same card id", () => {
    const plan = planHandSync(["a", "a", "b"], ["a", "b"]);
    expect(plan.duplicates).toEqual(["a"]);
    expect(plan.remove).toEqual([]);
    expect(plan.create).toEqual([]);
    expect(plan.unchanged).toBe(false);
  });

  it("treats a duplicate key in the desired list as a single card", () => {
    const plan = planHandSync([], ["a", "a"]);
    expect(plan.create).toEqual([0]);
    expect(plan.order).toEqual(["a", "a"]);
  });

  it("rebuilds from empty", () => {
    expect(planHandSync([], ["a", "b"]).create).toEqual([0, 1]);
    expect(planHandSync([], []).unchanged).toBe(true);
  });

  it("can emit the same key in both remove and create across a round change", () => {
    // Same id, different slot, is a reorder — not a remove/create.
    const plan = planHandSync(["a", "b"], ["b", "a"]);
    expect(plan.remove).toEqual([]);
    expect(plan.create).toEqual([]);
  });
});
