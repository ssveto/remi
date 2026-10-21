// shared/AI/remi.fuzz.test.ts
//
// Randomized end-to-end coverage for the pure engine.
//
// Unit tests check rules one at a time with hand-built hands. This suite plays
// thousands of legal-ish actions from random hands and asserts the invariants
// that unit tests cannot see: every card in the deck is in exactly one zone at
// every step, hand sizes stay legal, melds on the table stay valid, and a turn
// can never leave a player stranded.
//
// Math.random is replaced with a seeded generator so a failure is reproducible:
// the seed is in the test name and every action is kept in a log that is
// attached to the thrown error.
import { Remi } from "./remi";
import { Card } from "./card";
import { cardsToCardData } from "../types/card-data.types";
import { MeldValidator } from "../validation/meld-validator";
import { GamePhase } from "../types/game-state.types";
import { getNumDecks } from "../constants/game-config";

/** Small deterministic PRNG (mulberry32). */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rng: () => number, items: T[]): T {
  return items[Math.floor(rng() * items.length)];
}

function meldScore(meld: Card[]): number {
  return MeldValidator.calculateMeldScore(cardsToCardData(meld));
}

/**
 * Find the highest-scoring set of disjoint melds in a hand.
 *
 * `splitIntoMeldGroups` works on contiguous slices, so it is run twice — once
 * with the hand sorted by value (finds sets) and once by suit (finds runs) —
 * and the better result wins.
 */
function findMeldGroups(hand: Card[]): Card[][] {
  const orderings = [
    [...hand].sort((a, b) => a.value - b.value || a.suit.localeCompare(b.suit)),
    [...hand].sort((a, b) => a.suit.localeCompare(b.suit) || a.value - b.value),
  ];

  let best: Card[][] = [];
  let bestScore = -1;

  for (const ordering of orderings) {
    const groups = MeldValidator.splitIntoMeldGroups(cardsToCardData(ordering));
    const mapped = groups
      .map((group) =>
        group
          .map((cardData) => ordering.find((card) => card.id === cardData.id))
          .filter((card): card is Card => !!card),
      )
      .filter((group) => group.length >= 3);

    const score = mapped.reduce((sum, group) => sum + meldScore(group), 0);
    if (score > bestScore) {
      best = mapped;
      bestScore = score;
    }
  }

  return best;
}

/**
 * Drop the cheapest melds until at least one card is left for the discard.
 * A player may never meld their entire hand away.
 */
function meldsThatKeepOneDiscard(groups: Card[][], handSize: number): Card[][] {
  const remaining = [...groups].sort((a, b) => meldScore(a) - meldScore(b));
  let cardsUsed = remaining.reduce((sum, group) => sum + group.length, 0);

  while (remaining.length > 0 && cardsUsed >= handSize) {
    cardsUsed -= remaining[0].length;
    remaining.shift();
  }

  return remaining;
}

function tryAddToMeld(
  remi: Remi,
  playerIndex: number,
  rng: () => number,
): boolean {
  const state = remi.getState();
  const targets: Array<{ owner: number; index: number }> = [];

  for (let owner = 0; owner < state.numPlayers; owner++) {
    remi.getPlayerMelds(owner).forEach((_meld, index) => {
      targets.push({ owner, index });
    });
  }

  if (targets.length === 0) return false;

  for (let attempt = 0; attempt < 16; attempt++) {
    const hand = remi.getPlayerHand(playerIndex);
    if (hand.length === 0) return false;
    const card = pick(rng, hand);
    const target = pick(rng, targets);
    if (remi.addCardToMeld(playerIndex, card, target.owner, target.index)) {
      return true;
    }
  }

  return false;
}

function tryDiscard(
  remi: Remi,
  playerIndex: number,
  rng: () => number,
): boolean {
  const candidates = [...remi.getPlayerHand(playerIndex)];

  while (candidates.length > 0) {
    const [card] = candidates.splice(Math.floor(rng() * candidates.length), 1);
    if (remi.discardCard(playerIndex, card)) return true;
  }

  return false;
}

/** Apply one random action and describe it for the failure log. */
function playOneAction(remi: Remi, rng: () => number): string {
  const state = remi.getState();
  if (state.phase === GamePhase.GAME_OVER) return "game-over";

  const player = state.currentPlayer;

  if (state.phase === GamePhase.DRAW) {
    const roll = rng();
    if (roll < 0.12 && remi.takeFinishingCard(player)) {
      return `p${player} take-finishing`;
    }
    if (roll < 0.45 && remi.drawFromDiscard(player)) {
      return `p${player} draw-discard`;
    }
    if (remi.drawCard(player)) return `p${player} draw-deck`;
    if (remi.drawFromDiscard(player))
      return `p${player} draw-discard(fallback)`;
    if (remi.takeFinishingCard(player))
      return `p${player} take-finishing(fallback)`;
    return `p${player} draw-blocked`;
  }

  const hand = remi.getPlayerHand(player);
  const groups = meldsThatKeepOneDiscard(findMeldGroups(hand), hand.length);

  if (groups.length > 0 && rng() < 0.75) {
    if (remi.layDownMelds(player, groups)) {
      return `p${player} lay-melds(${groups.length})`;
    }
  }

  if (rng() < 0.45 && tryAddToMeld(remi, player, rng)) {
    return `p${player} add-to-meld`;
  }

  if (tryDiscard(remi, player, rng)) return `p${player} discard`;

  // A card taken from the discard pile must be used before discarding; putting
  // it back mirrors the client's undo action.
  if (remi.undoLastDrawFromDiscard(player)) {
    if (tryDiscard(remi, player, rng)) return `p${player} undo+discard`;
    return `p${player} undo`;
  }

  return `p${player} meld-blocked`;
}

function signature(remi: Remi): string {
  const state = remi.getState();
  const meldCounts = Array.from({ length: state.numPlayers }, (_, player) =>
    remi
      .getPlayerMelds(player)
      .map((meld) => meld.length)
      .join("+"),
  ).join("|");

  return [
    state.currentPlayer,
    state.turnNumber,
    state.phase,
    state.drawPileSize,
    state.discardPileSize,
    state.handSizes.join(","),
    meldCounts,
  ].join(":");
}

/**
 * Assert the engine-wide invariants. Throws with a description that names the
 * zone a card went missing from, so a failure points at the action that broke
 * it rather than at a count mismatch.
 */
function assertInvariants(
  remi: Remi,
  expectedTotal: number,
  context: string,
): void {
  const state = remi.getState();
  const zones: Array<{ name: string; cards: Card[] }> = [
    { name: "draw", cards: remi.getDrawPile() },
    { name: "discard", cards: remi.getDiscardPile() },
  ];

  for (let player = 0; player < state.numPlayers; player++) {
    zones.push({ name: `hand:${player}`, cards: remi.getPlayerHand(player) });
    zones.push({
      name: `melds:${player}`,
      cards: remi.getPlayerMelds(player).flat(),
    });
  }

  const finishing = remi.getFinishingCard();
  if (finishing) zones.push({ name: "finishing", cards: [finishing] });

  const allCards = zones.flatMap((zone) => zone.cards);

  if (allCards.length !== expectedTotal) {
    const counts = zones
      .map((zone) => `${zone.name}=${zone.cards.length}`)
      .join(", ");
    throw new Error(
      `[${context}] card count ${allCards.length} != ${expectedTotal} (${counts})`,
    );
  }

  if (new Set(allCards).size !== allCards.length) {
    const seen = new Set<Card>();
    const duplicates = new Set<Card>();
    for (const card of allCards) {
      if (seen.has(card)) duplicates.add(card);
      seen.add(card);
    }
    throw new Error(
      `[${context}] ${duplicates.size} card(s) exist in more than one zone`,
    );
  }

  for (let player = 0; player < state.numPlayers; player++) {
    const hand = remi.getPlayerHand(player);
    if (hand.length > 15) {
      throw new Error(
        `[${context}] hand:${player} has ${hand.length} cards (max 15)`,
      );
    }
    if (hand.length === 0 && state.phase !== GamePhase.GAME_OVER) {
      throw new Error(
        `[${context}] hand:${player} is empty but the game is not over`,
      );
    }

    const melds = remi.getPlayerMelds(player);
    melds.forEach((meld, index) => {
      if (!MeldValidator.isValidMeld(cardsToCardData(meld))) {
        throw new Error(
          `[${context}] player ${player} meld ${index} is not a valid meld`,
        );
      }
    });
  }

  if (state.drawPileSize < 0 || state.discardPileSize < 0) {
    throw new Error(`[${context}] negative pile size`);
  }

  const validPhases = [
    GamePhase.DRAW,
    GamePhase.MELD,
    GamePhase.DISCARD,
    GamePhase.GAME_OVER,
  ];
  if (!validPhases.includes(state.phase)) {
    throw new Error(`[${context}] invalid phase ${state.phase}`);
  }
}

const SEEDS = [11, 23, 37, 41, 59, 73, 89, 97];
const MAX_STEPS = 400;

describe("Remi engine fuzzing", () => {
  let randomSpy: jest.SpyInstance | undefined;

  afterEach(() => {
    randomSpy?.mockRestore();
    randomSpy = undefined;
  });

  for (const seed of SEEDS) {
    it(`conserves every card and keeps state valid (seed ${seed})`, () => {
      // The deck shuffle uses Math.random; seed it so a failure is repeatable.
      randomSpy = jest
        .spyOn(Math, "random")
        .mockImplementation(mulberry32(seed));
      const rng = mulberry32(seed ^ 0x9e3779b9);

      const numPlayers = seed % 3 === 0 ? 2 : 4;
      const expectedTotal = getNumDecks(numPlayers) * 54;

      const remi = new Remi();
      remi.newGame(numPlayers);

      const log: string[] = [];

      try {
        assertInvariants(remi, expectedTotal, "initial deal");

        let previous = signature(remi);
        let stagnant = 0;

        for (let step = 0; step < MAX_STEPS; step++) {
          if (remi.getState().phase === GamePhase.GAME_OVER) break;

          const action = playOneAction(remi, rng);
          log.push(`${step}: ${action}`);

          assertInvariants(remi, expectedTotal, `${action} (step ${step})`);

          const current = signature(remi);
          if (current === previous) {
            stagnant++;
          } else {
            stagnant = 0;
            previous = current;
          }

          if (stagnant >= 10) {
            throw new Error(
              `no state change after 10 actions, last: ${action}`,
            );
          }
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(
          `${message}\n--- action log (seed ${seed}) ---\n${log.join("\n")}`,
        );
      }

      const final = remi.getState();
      // The run must have played a real game, not spun on failed actions.
      expect(log.length).toBeGreaterThanOrEqual(40);
      expect(final.turnNumber).toBeGreaterThanOrEqual(20);
      // Random play must exercise the opening/meld path, not only draw-discard.
      expect(final.playersHaveOpened.some(Boolean)).toBe(true);
    });
  }
});
