import type { Card } from "../../lib/card";

export interface ExistingMeldSnapshot {
  cardIds: string[];
}

export interface MeldUpdate {
  meldIndex: number;
  desiredCards: Card[];
  addCards: Card[];
  removeCardIds: string[];
}

export interface MeldSyncPlan {
  update: MeldUpdate[];
  create: Array<{ meldIndex: number; cards: Card[] }>;
  remove: number[];
}

/**
 * Build a structural diff between the meld visuals currently on the table and
 * the melds a server snapshot describes.
 *
 * Melds are append-only per player, so entries align by array index. A meld
 * that changed cards in place is an `update`; appended melds are `create`s and
 * trailing melds are `remove`s. Pure: neither input is mutated.
 */
export function planMeldSync(
  existing: ExistingMeldSnapshot[],
  desiredMelds: Card[][],
): MeldSyncPlan {
  const plan: MeldSyncPlan = { update: [], create: [], remove: [] };
  const shared = Math.min(existing.length, desiredMelds.length);

  for (let meldIndex = 0; meldIndex < shared; meldIndex++) {
    const currentIds = existing[meldIndex].cardIds;
    const desiredCards = desiredMelds[meldIndex];
    const currentIdSet = new Set(currentIds);
    const desiredIdSet = new Set(desiredCards.map((card) => card.id));

    plan.update.push({
      meldIndex,
      desiredCards: [...desiredCards],
      addCards: desiredCards.filter((card) => !currentIdSet.has(card.id)),
      removeCardIds: currentIds.filter((id) => !desiredIdSet.has(id)),
    });
  }

  for (let meldIndex = shared; meldIndex < desiredMelds.length; meldIndex++) {
    plan.create.push({
      meldIndex,
      cards: [...desiredMelds[meldIndex]],
    });
  }

  for (let meldIndex = shared; meldIndex < existing.length; meldIndex++) {
    plan.remove.push(meldIndex);
  }

  return plan;
}
