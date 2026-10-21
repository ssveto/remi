// client/scenes/managers/hand-reconcile.ts
//
// The hand used to render through two diverging paths: a full rebuild
// (`createHandVisuals`) and an incremental add/remove path driven by a
// `previousHandIds` set. The incremental path is where cards ended up
// interactive but unselectable, because it animated a freshly created sprite
// and relied on a tween callback that a same-tick reflow could kill.
//
// This module is the pure half of the replacement: given the sprite keys
// currently on screen and the keys the hand should show, it describes the
// minimal set of destructions and creations plus the desired order. The
// manager applies that plan to Phaser objects, so sprite identity is preserved
// for cards that survive a update and animations are never restarted.

export interface HandSyncPlan {
  /** Keys that currently have a sprite but are no longer in the hand. */
  remove: string[];
  /** Keys that appear more than once among existing sprites; extras are dropped. */
  duplicates: string[];
  /** Indexes into the desired key list that need a brand new sprite. */
  create: number[];
  /** The desired order, as sprite keys. */
  order: string[];
  /** True when the hand already matches the desired state exactly. */
  unchanged: boolean;
}

/**
 * Diff the sprite keys currently in the hand against the desired ones.
 *
 * Keys are card ids, which are stable across snapshots, so a surviving card
 * keeps its sprite (and any selection tint or in-flight tween) instead of being
 * destroyed and recreated. Pure: neither input is mutated.
 */
export function planHandSync(
  existingKeys: readonly string[],
  desiredKeys: readonly string[],
): HandSyncPlan {
  const desiredSet = new Set(desiredKeys);
  const seen = new Set<string>();
  const remove: string[] = [];
  const duplicates: string[] = [];

  for (const key of existingKeys) {
    if (!desiredSet.has(key)) {
      if (!remove.includes(key)) remove.push(key);
      continue;
    }
    if (seen.has(key)) {
      duplicates.push(key);
      continue;
    }
    seen.add(key);
  }

  const assigned = new Set(seen);
  const create: number[] = [];
  desiredKeys.forEach((key, index) => {
    if (assigned.has(key)) return;
    assigned.add(key);
    create.push(index);
  });

  const order = [...desiredKeys];
  const unchanged =
    remove.length === 0 &&
    duplicates.length === 0 &&
    create.length === 0 &&
    existingKeys.length === order.length &&
    existingKeys.every((key, index) => key === order[index]);

  return { remove, duplicates, create, order, unchanged };
}
