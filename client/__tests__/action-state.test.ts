// client/__tests__/action-state.test.ts
//
// The action lock is the thing that used to stick and make every card
// unclickable. These tests pin the full transition table, including the fact
// that only the outstanding request id may release the lock.
import { describe, expect, it } from "@jest/globals";
import { ActionStateMachine } from "../lib/action-state";

describe("ActionStateMachine", () => {
  it("starts idle and able to act", () => {
    const machine = new ActionStateMachine();
    expect(machine.phase).toBe("idle");
    expect(machine.canAct).toBe(true);
    expect(machine.pendingRequestId).toBeNull();
  });

  it("locks while an action is pending", () => {
    const machine = new ActionStateMachine();
    machine.begin("req-1");
    expect(machine.phase).toBe("pending");
    expect(machine.isPending).toBe(true);
    expect(machine.canAct).toBe(false);
    expect(machine.pendingRequestId).toBe("req-1");
  });

  it("releases on the ack for the outstanding request", () => {
    const machine = new ActionStateMachine();
    machine.begin("req-1");
    expect(machine.settle("req-1")).toBe("released");
    expect(machine.isIdle).toBe(true);
    expect(machine.pendingRequestId).toBeNull();
  });

  it("ignores an ack for a different request", () => {
    const machine = new ActionStateMachine();
    machine.begin("req-2");
    // A late ack for an older action must not unlock a newer one.
    expect(machine.settle("req-1")).toBe("ignored");
    expect(machine.isPending).toBe(true);
  });

  it("ignores acks when nothing is pending", () => {
    const machine = new ActionStateMachine();
    expect(machine.settle("req-1")).toBe("ignored");
    expect(machine.canAct).toBe(true);
  });

  it("releases immediately on rejection", () => {
    const machine = new ActionStateMachine();
    machine.begin("req-4");
    machine.reject();
    expect(machine.isIdle).toBe(true);
    expect(machine.pendingRequestId).toBeNull();
  });

  it("locks input while resyncing, and only a snapshot releases it", () => {
    const machine = new ActionStateMachine();
    machine.begin("req-4");
    machine.timeout();

    expect(machine.isResyncing).toBe(true);
    expect(machine.canAct).toBe(false);
    // An ack must not release a resync.
    expect(machine.settle("req-4")).toBe("ignored");

    expect(machine.endResync()).toBe(true);
    expect(machine.canAct).toBe(true);
    expect(machine.endResync()).toBe(false);
  });

  it("reset clears any phase", () => {
    const machine = new ActionStateMachine();
    machine.begin("req-1");
    machine.reset();
    expect(machine.phase).toBe("idle");

    machine.beginResync();
    machine.reset();
    expect(machine.phase).toBe("idle");
  });

  it("a rejected action cannot be resurrected by a late ack", () => {
    const machine = new ActionStateMachine();
    machine.begin("req-1");
    machine.reject();
    expect(machine.settle("req-1")).toBe("ignored");
  });
});
