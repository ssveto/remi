// client/scenes/managers/hand-reflow.ts
//
// The decision behind `HandManager.updateHandDisplay`, split out so it can be
// tested without Phaser.
//
// Why this matters: a hand reflow runs several times for one user action — the
// optimistic drop, the drag end, and then the server acknowledgement. Restarting
// a card's tween for the acknowledgement resets `Sine.easeOut` to its fast start
// mid-flight, so the card decelerates and then lurches again. That reads as a
// slight stutter, which is exactly what this module exists to prevent.
import type { Pt } from "../../lib/pen";

/** Distance under which a card counts as already being in its slot. */
export const REFLOW_TOLERANCE = 0.5;

export type ReflowAction = "skip" | "keep" | "retarget";

/**
 * What to do with one card during a reflow.
 *
 *  - `skip`: it is already in place; leave it completely alone.
 *  - `keep`: it is mid-flight but already heading for this exact spot, so let
 *    the running tween finish instead of restarting its easing curve.
 *  - `retarget`: the destination actually changed; kill the old tween and start
 *    a new one.
 */
export function decideHandReflow(
  current: Pt,
  target: Pt,
  headingToTarget: boolean,
  tolerance: number = REFLOW_TOLERANCE,
): ReflowAction {
  if (
    Math.abs(current.x - target.x) < tolerance &&
    Math.abs(current.y - target.y) < tolerance
  ) {
    return "skip";
  }
  return headingToTarget ? "keep" : "retarget";
}

/** A tween's per-property end values, as Phaser exposes them on `tween.data`. */
export interface TweenDataLike {
  key?: string;
  end?: number;
}

/**
 * Does this tween already end exactly at `target` on both axes?
 *
 * The end values are read straight off the tween, so there is no cached "last
 * target" that could go stale if some other tween (a snap-back, a drag) killed
 * it in the meantime.
 */
export function tweenEndsAt(
  data: ReadonlyArray<TweenDataLike> | undefined,
  target: Pt,
  tolerance: number = REFLOW_TOLERANCE,
): boolean {
  if (!data) return false;
  const x = data.find((d) => d.key === "x");
  const y = data.find((d) => d.key === "y");
  if (!x || !y) return false;
  if (typeof x.end !== "number" || typeof y.end !== "number") return false;
  return (
    Math.abs(x.end - target.x) < tolerance &&
    Math.abs(y.end - target.y) < tolerance
  );
}
