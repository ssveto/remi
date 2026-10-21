// client/lib/action-state.ts
//
// The multiplayer client used to gate input behind a patched-together set of
// booleans (`isActionPending`, `pendingActionVersion`, `resyncPending`) and then
// guess whether an action succeeded by comparing state versions. Every guess was
// a place an optimistic UI change could survive a rejection, and a missed clear
// left every later click silently rejected.
//
// Now every action carries a request id and the server acknowledges it, so the
// machine tracks *which request* is outstanding instead of inferring success.
// The watchdog remains, but only for transport failures: a lost socket, not a
// rejected move.

export type ActionPhase = "idle" | "pending" | "resyncing";

export type ActionSettleResult = "released" | "ignored";

/**
 * Correlation id for one gameplay action.
 *
 * Small and collision-resistant enough for a single client session; the server
 * echoes it verbatim in the ack so a late ack can be matched (or ignored).
 */
export function createRequestId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * `idle`      — no action in flight; the player may act.
 * `pending`   — one action was sent and we are waiting for its ack.
 * `resyncing` — the client may be out of step; input stays locked until a
 *               snapshot arrives (or the safety timer fires).
 */
export class ActionStateMachine {
  #phase: ActionPhase = "idle";
  #pendingRequestId: string | null = null;

  get phase(): ActionPhase {
    return this.#phase;
  }

  get pendingRequestId(): string | null {
    return this.#pendingRequestId;
  }

  get isIdle(): boolean {
    return this.#phase === "idle";
  }

  get isPending(): boolean {
    return this.#phase === "pending";
  }

  get isResyncing(): boolean {
    return this.#phase === "resyncing";
  }

  /** True only when a local action may be started. */
  get canAct(): boolean {
    return this.#phase === "idle";
  }

  /** Mark an action as sent. */
  begin(requestId: string): void {
    this.#phase = "pending";
    this.#pendingRequestId = requestId;
  }

  /**
   * Apply an acknowledgement.
   *
   * Only the request that is actually outstanding can release the lock, so a
   * late ack for an older action cannot unlock a newer one.
   */
  settle(requestId: string): ActionSettleResult {
    if (this.#phase !== "pending") return "ignored";
    if (this.#pendingRequestId !== requestId) return "ignored";
    this.#phase = "idle";
    this.#pendingRequestId = null;
    return "released";
  }

  /** Release the lock after a local abort (e.g. the action never left). */
  reject(): void {
    this.#phase = "idle";
    this.#pendingRequestId = null;
  }

  beginResync(): void {
    this.#phase = "resyncing";
    this.#pendingRequestId = null;
  }

  /** @returns true when this actually ended a resync. */
  endResync(): boolean {
    if (this.#phase !== "resyncing") return false;
    this.#phase = "idle";
    return true;
  }

  /** The watchdog elapsed: drop the pending ack and wait for a snapshot. */
  timeout(): void {
    this.beginResync();
  }

  reset(): void {
    this.#phase = "idle";
    this.#pendingRequestId = null;
  }
}
