import { Card } from "./card";
import type { IRemiGame } from "./interfaceRemi";
import type { GameStateSnapshot } from "./game-event";
import { MeldValidator } from "../validation/meld-validator";
import { GAME_CONFIG } from "../constants/game-config";
import {
  cardsToCardData,
  pointsForValue,
  type Suit,
} from "../types/card-data.types";

// Structured candidate generation bounds. A meld is 3..6 cards; a set is capped
// at 4 (one per suit) and a run at 6. Runs ascend through the high Ace (14).
const MIN_MELD_SIZE = 3;
const MAX_MELD_SIZE = 6;
// A physical Ace (value 1) may also occupy the high position in a run.
const ACE_HIGH_VALUE = 14;
// Windows may extend a single joker slot beyond each end (positions 0 and 15).
// This is what lets a run whose only valid orientation is descending (for
// example Joker, 2, Ace, Joker) be represented in ascending value space before
// being reversed for validation.
const LOWEST_RUN_POSITION = 0;
const HIGHEST_RUN_POSITION = 15;
// With no two adjacent jokers in <=6 slots the most a run can hold is 3.
const MAX_JOKERS_PER_MELD = 3;
// Cap on how many duplicate-copy combinations one run window may fan out to.
// A multi-deck shoe can hold several copies of the same card; the interesting
// variants are the ones that free a copy for another meld, and they differ in
// only one or two slots, so a small cap captures the gain without blowing up
// candidate generation.
const MAX_COPY_VARIANTS = 6;
// Deterministic suit order so candidates (and therefore self-play) reproduce.
const SUIT_ORDER: Suit[] = ["HEART", "DIAMOND", "CLUB", "SPADE"];

const yieldToEventLoop =
  typeof setImmediate !== "undefined"
    ? () => new Promise<void>((resolve) => setImmediate(resolve))
    : () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export enum AIDifficulty {
  EASY = "EASY",
  MEDIUM = "MEDIUM",
  HARD = "HARD",
  EXPERT = "EXPERT",
}

export interface AIConfig {
  difficulty: AIDifficulty;
  thinkDelay: number;
  randomness: number;
  /**
   * Source of randomness for the two decision paths that jitter. Injected so a
   * game can be replayed: the same seed produces the same bots. Defaults to
   * `Math.random`.
   */
  rng?: () => number;
}

/**
 * Deterministic PRNG (mulberry32).
 *
 * Used to seed a bot from a game/room id so a self-play run is reproducible —
 * `Math.random` made every AI report impossible to replay.
 */
export function seededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * How much a tier second-guesses its own best move.
 *
 * Both the client's AIManager and the server's ServerAIManager use this, so a
 * tier means the same thing online and offline. It lives here rather than in
 * either caller because the two had already drifted: constructing an AI with a
 * difficulty did not derive its randomness, so an EASY bot kept the default
 * "expert" randomness and played a confusing mix of both.
 */
export function randomnessForDifficulty(difficulty: AIDifficulty): number {
  switch (difficulty) {
    case AIDifficulty.EASY:
      return 0.3;
    case AIDifficulty.MEDIUM:
      return 0.15;
    case AIDifficulty.HARD:
      return 0.08;
    case AIDifficulty.EXPERT:
    default:
      return 0.02;
  }
}

interface MeldCandidate {
  cards: Card[];
  score: number;
  type: "RUN" | "SET";
  efficiency: number;
  priority: number;
  flexibility: number;
}

interface HandSolution {
  melds: Card[][];
  remainingCards: Card[];
  totalScore: number;
  deadwoodValue: number;
  canGoOut: boolean;
}

interface OpponentModel {
  playerIndex: number;
  discardedCards: Card[];
  pickedFromDiscard: Card[];
  hasOpened: boolean;
  meldCount: number;
  handSize: number;
  likelyNeeds: Map<string, number>;
  dangerLevel: number;
  playStyle: "aggressive" | "defensive" | "balanced";
}

// =============================================================================
// EXPERT AI PLAYER - FIXED VERSION
// =============================================================================

export class AIPlayer {
  private config: AIConfig;
  private random: () => number;

  // Card tracking
  private seenCards: Map<string, Card> = new Map();

  // Opponent modeling
  private opponentModels: Map<number, OpponentModel> = new Map();

  // Game state
  private turnNumber: number = 0;
  private gamePhase: "early" | "mid" | "late" = "early";

  // Cache for expensive computations
  private solutionCache: Map<string, HandSolution> = new Map();
  private _recursionCounter = 0;
  private MAX_CACHE_SIZE = 500;
  constructor(config: AIConfig) {
    this.config = config;
    this.random = config.rng ?? Math.random;
    this.resetTracking();
  }

  // ===========================================================================
  // PUBLIC API
  // ===========================================================================

  public async shouldDrawFromDiscard(
    logic: IRemiGame,
    playerIndex: number,
  ): Promise<boolean> {
    try {
      const state = logic.getState();
      if (state.turnNumber < state.numPlayers) return false;
      const topDiscard = state.topDiscardCard;

      if (!topDiscard || state.discardPileSize === 0) return false;

      const hand = logic.getPlayerHand(playerIndex);
      const hasOpened = logic.hasPlayerOpened(playerIndex);

      this.trackSeenCard(topDiscard);

      // Build the plan the bot would actually play with the card in hand — the
      // same code path `planMeldAndDiscard` uses, so this cannot disagree with
      // what happens after the draw.
      //
      // The card must be *used* by that plan. Taking a card and then wanting to
      // discard it is an illegal turn (the engine refuses to discard while a
      // discard-pile card is unused), which is what used to strand EASY turns:
      // its plan never laid the card off, so the discard was always rejected.
      const simulatedHand = [...hand, topDiscard];
      const plan = await this.planFor(
        simulatedHand,
        logic,
        playerIndex,
        hasOpened,
      );

      const usesDrawnCard =
        plan.meldsToLay.some((meld) =>
          meld.some((card) => card.id === topDiscard.id),
        ) ||
        plan.cardsToAddToMelds.some(
          (addition) => addition.card.id === topDiscard.id,
        );

      if (!usesDrawnCard) return false;

      // Opening is proven by the plan: `planFor` drops melds until the opening
      // requirement and the keep-one-card rule both hold.
      if (!hasOpened) return true;

      // Strong tiers also take a usable card to keep it away from a player who
      // is close to going out. (It has to be usable regardless — the engine
      // will not let us discard it afterwards.)
      if (
        this.config.difficulty === AIDifficulty.EXPERT ||
        this.config.difficulty === AIDifficulty.HARD
      ) {
        const danger = this.getHighestOpponentDanger();
        if (
          danger.dangerLevel > 70 &&
          this.wouldHelpOpponent(topDiscard, danger.playerIndex)
        ) {
          return true;
        }
      }

      // An already-opened player taking a lay-off is always a gain.
      if (plan.meldsToLay.length === 0) return true;

      // Score improvement check — lower threshold when the draw pile is low.
      const currentSolution = await this.solveHandWithValidation(
        hand,
        logic,
        playerIndex,
      );
      const improvement = plan.solution.totalScore - currentSolution.totalScore;

      const drawPileSize = state.drawPileSize ?? 50;
      let threshold = this.pileDrawMargin();
      if (drawPileSize < 10 && this.config.difficulty !== AIDifficulty.EASY) {
        // Late in the round, any useful card is worth taking.
        threshold = 0;
      }

      return improvement >= threshold;
    } catch (error) {
      console.error("[AI] Error in shouldDrawFromDiscard:", error);
      this.pruneCache();
      return false;
    }
  }

  /**
   * Score improvement a pile card must offer before this tier takes it.
   *
   * Weak tiers insist on a bigger gain, which is what makes them visibly worse
   * at using the discard pile without making them illegal.
   */
  private pileDrawMargin(): number {
    switch (this.config.difficulty) {
      case AIDifficulty.EASY:
        return 8;
      case AIDifficulty.MEDIUM:
        return 4;
      case AIDifficulty.HARD:
        return 2;
      case AIDifficulty.EXPERT:
      default:
        return 2;
    }
  }

  private pruneCache(): void {
    if (this.solutionCache.size > this.MAX_CACHE_SIZE) {
      const entries = [...this.solutionCache.entries()];
      const toDelete = entries.slice(
        0,
        entries.length - Math.floor(this.MAX_CACHE_SIZE / 2),
      );
      for (const [key] of toDelete) this.solutionCache.delete(key);
    }
  }

  public async shouldTakeFinishingCard(
    logic: IRemiGame,
    playerIndex: number,
  ): Promise<boolean> {
    try {
      const finishingCard = logic.getFinishingCard();
      if (!finishingCard) return false;
      if (logic.hasDrawnFinishingCard()) return false;
      if (logic.hasPlayerOpened(playerIndex)) return false;

      const hand = logic.getPlayerHand(playerIndex);
      if (hand.length !== 14) return false;

      const simulatedHand = [...hand, finishingCard];
      const solution = await this.solveHandWithValidation(
        simulatedHand,
        logic,
        playerIndex,
      );

      if (!solution.canGoOut) return false;
      if (solution.totalScore < GAME_CONFIG.OPENING_REQUIREMENT) return false;

      const finishingCardIsInMeld = solution.melds.some((meld) =>
        meld.some((c) => c.id === finishingCard.id),
      );
      const finishingCardIsTheDiscard =
        solution.remainingCards.length === 1 &&
        solution.remainingCards[0].id === finishingCard.id;

      return finishingCardIsInMeld || finishingCardIsTheDiscard;
    } catch (error) {
      console.error("[AI] Error in shouldTakeFinishingCard:", error);
      return false;
    }
  }

  /**
   * Decide whether to bet ("guess the round") that we will win this round.
   *
   * The bet happens on a player's first turn, so the hand is essentially the
   * opening hand. We reuse the meld solver to gauge opening strength: a strong
   * opening (well past the opening threshold) is a real shot at going out
   * first. Difficulty tunes how confident the AI insists on being, and a dash
   * of randomness keeps weaker bots from being perfectly predictable.
   */
  public async shouldPredictWin(
    logic: IRemiGame,
    playerIndex: number,
  ): Promise<boolean> {
    try {
      const hand = logic.getPlayerHand(playerIndex);
      // The window is only open on the first turn; anything much shorter than a
      // full hand means we're past it, so don't bet.
      if (hand.length < 12) return false;

      const solution = await this.solveHandWithValidation(
        hand,
        logic,
        playerIndex,
      );

      const canOpen = solution.totalScore >= GAME_CONFIG.OPENING_REQUIREMENT;
      const closeToGoingOut = solution.remainingCards.length <= 3;
      if (!canOpen && !closeToGoingOut) return false;

      // Minimum opening score the AI wants before betting, per difficulty.
      const thresholdByDifficulty: Record<AIDifficulty, number> = {
        [AIDifficulty.EASY]: 75,
        [AIDifficulty.MEDIUM]: 62,
        [AIDifficulty.HARD]: 55,
        [AIDifficulty.EXPERT]: GAME_CONFIG.OPENING_REQUIREMENT,
      };
      const threshold = thresholdByDifficulty[this.config.difficulty] ?? 55;

      if (solution.totalScore >= threshold || closeToGoingOut) return true;

      // Not confident enough: fall back to a difficulty-scaled coin flip.
      return this.random() < this.config.randomness;
    } catch (error) {
      console.error("[AI] Error in shouldPredictWin:", error);
      return false;
    }
  }

  public async planMeldAndDiscard(
    logic: IRemiGame,
    playerIndex: number,
  ): Promise<{
    meldsToLay: Card[][];
    cardToDiscard: Card;
    cardsToAddToMelds?: Array<{
      card: Card;
      meldOwner: number;
      meldIndex: number;
    }>;
  }> {
    try {
      const hand = logic.getPlayerHand(playerIndex);
      const hasOpened = logic.hasPlayerOpened(playerIndex);
      const state = logic.getState();

      // Ensure we have cards
      if (hand.length === 0) {
        throw new Error("No cards in hand");
      }

      this.beginTurn(state);
      const plan = await this.planFor(hand, logic, playerIndex, hasOpened);
      const cardToDiscard = this.chooseDiscardCard(
        plan,
        hand,
        logic,
        state,
        hasOpened,
      );

      this.trackSeenCard(cardToDiscard);
      this.pruneCache();
      return {
        meldsToLay: plan.meldsToLay,
        cardToDiscard,
        cardsToAddToMelds: plan.cardsToAddToMelds,
      };
    } catch (error) {
      console.error("[AI] Error in planMeldAndDiscard:", error);

      // Emergency fallback - discard first non-joker card
      const hand = logic.getPlayerHand(playerIndex);
      const nonJoker = hand.find((c) => !this.isJoker(c));
      this.pruneCache();
      return {
        meldsToLay: [],
        cardToDiscard: (nonJoker ?? hand[0]) as Card,
        cardsToAddToMelds: [],
      };
    }
  }

  /** Per-turn bookkeeping: phase estimate, turn counter, cache hygiene. */
  private beginTurn(state: GameStateSnapshot): void {
    this.updateGamePhase(state);
    this.turnNumber++;
    if (this.turnNumber % 5 === 0) {
      this.solutionCache.clear();
    }
  }

  /**
   * Everything the bot intends to *do* with a hand, before choosing a discard.
   *
   * This is the single source of truth for the meld side of a turn: both
   * `planMeldAndDiscard` and the discard-pile decision (`shouldDrawFromDiscard`)
   * go through it, so "would this card be used?" is answered by the same code
   * that will actually be played. Two implementations is how the drawn-card
   * rule drifted away from the plan in the first place.
   *
   * Does not touch per-turn counters, so it is safe to call speculatively.
   */
  private async planFor(
    hand: Card[],
    logic: IRemiGame,
    playerIndex: number,
    hasOpened: boolean,
  ): Promise<{
    meldsToLay: Card[][];
    cardsToAddToMelds: Array<{
      card: Card;
      meldOwner: number;
      meldIndex: number;
    }>;
    solution: HandSolution;
  }> {
    const state = logic.getState();

    const solution = await this.solveHandWithValidation(
      hand,
      logic,
      playerIndex,
    );

    let meldsToLay: Card[][] = [];
    const cardsToAddToMelds: Array<{
      card: Card;
      meldOwner: number;
      meldIndex: number;
    }> = [];

    // Determine melds to lay
    if (!hasOpened && state.turnNumber < state.numPlayers) {
      meldsToLay = [];
    } else {
      meldsToLay = this.determineMeldsToLay(solution, hasOpened, hand);
    }

    // The structured generator already emits melds in a canonical valid order
    // (ascending runs with jokers in their gap slots), so leave valid melds
    // untouched. Re-ordering them both risks turning a legal run with more
    // than one joker into an adjacent-joker sequence and can change the
    // meld's score, which would invalidate the opening total.
    meldsToLay = meldsToLay.map((meld) =>
      MeldValidator.isValidSet(meld) || MeldValidator.isValidRun(meld)
        ? meld
        : this.orderCardsInMeldAdvanced(meld),
    );

    // Ensure the plan is actually layable: at least one non-joker must remain
    // for the discard, and an unopened player must still clear the opening
    // requirement after any meld is dropped. Dropping the lowest-scoring meld
    // first is optimal for both constraints (it frees a regular card and
    // leaves the most opening points). Repeatedly drop until legal.
    while (
      meldsToLay.length > 0 &&
      !this.isLayPlanLegal(meldsToLay, hand, hasOpened)
    ) {
      const meldScores = meldsToLay.map((meld, index) => ({
        meld,
        index,
        score: this.calcScore(meld),
      }));
      meldScores.sort((a, b) => a.score - b.score);
      meldsToLay = meldsToLay.filter((_, idx) => idx !== meldScores[0].index);
    }

    // Find meld additions. Every tier lays off: refusing to would make a
    // discard-pile draw unusable, and an unusable draw is an illegal turn
    // rather than a weaker one. Tiers differ in how well they *choose*, not in
    // whether they are allowed.
    if (hasOpened) {
      const additions = this.findOptimalMeldAdditions(
        hand,
        meldsToLay,
        logic,
        state,
        playerIndex,
      );
      cardsToAddToMelds.push(...additions);
    }

    // Laying off must not strip the hand down to jokers. The engine refuses a
    // discard that would leave only jokers, and a bot holding just jokers can
    // only churn the joker-discard bonus. Drop the least valuable lay-off until
    // a regular card survives.
    this.keepARegularCard(cardsToAddToMelds, hand, meldsToLay);

    return { meldsToLay, cardsToAddToMelds, solution };
  }

  /**
   * Drop lay-offs until the post-plan hand keeps a regular card.
   *
   * Nothing to do when the hand has no regular cards to begin with (then jokers
   * are all there is) or when the melds already reserve one.
   */
  private keepARegularCard(
    additions: Array<{ card: Card; meldOwner: number; meldIndex: number }>,
    hand: Card[],
    meldsToLay: Card[][],
  ): void {
    const used = new Set([
      ...meldsToLay.flat().map((c) => c.id),
      ...additions.map((a) => a.card.id),
    ]);
    const remaining = () => hand.filter((c) => !used.has(c.id));

    while (
      additions.length > 0 &&
      remaining().length > 0 &&
      remaining().every((c) => this.isJoker(c))
    ) {
      // Remove the lay-off that buys the least: lowest card value first.
      const weakest = additions.reduce((worst, addition) =>
        this.getCardPoints(addition.card) < this.getCardPoints(worst.card)
          ? addition
          : worst,
      );
      used.delete(weakest.card.id);
      additions.splice(additions.indexOf(weakest), 1);
    }
  }

  /**
   * Pick the card to discard for a plan.
   *
   * Two things make this more than "the worst card in hand":
   *
   *  - a joker replacement *returns* a joker to the hand, so the hand after the
   *    plan is not `hand - used`; a plan that ignores that can end up holding
   *    only jokers, which the engine (correctly) refuses to let you discard
   *    into;
   *  - the card taken from the discard pile must be used, so it can never be
   *    the discard itself.
   *
   * Both are modelled here, and the chosen card is filtered against the rule
   * the engine will actually apply, so a plan is legal before it is submitted
   * rather than recovered from afterwards.
   */
  private chooseDiscardCard(
    plan: {
      meldsToLay: Card[][];
      cardsToAddToMelds: Array<{
        card: Card;
        meldOwner: number;
        meldIndex: number;
      }>;
    },
    hand: Card[],
    logic: IRemiGame,
    state: GameStateSnapshot,
    hasOpened: boolean,
  ): Card {
    const usedCardIds = new Set([
      ...plan.meldsToLay.flat().map((c) => c.id),
      ...plan.cardsToAddToMelds.map((a) => a.card.id),
    ]);

    // Jokers that a lay-off gives back to the hand.
    const returnedJokers: Card[] = [];
    for (const addition of plan.cardsToAddToMelds) {
      const meld = logic.getPlayerMelds(addition.meldOwner)[addition.meldIndex];
      if (!meld) continue;
      for (const card of meld) {
        if (!this.isJoker(card)) continue;
        if (
          MeldValidator.canCardReplaceJoker(
            cardsToCardData([addition.card])[0],
            cardsToCardData([card])[0],
            cardsToCardData(meld),
          )
        ) {
          returnedJokers.push(card);
          break;
        }
      }
    }

    const postPlanHand = [
      ...hand.filter((card) => !usedCardIds.has(card.id)),
      ...returnedJokers,
    ];

    // Cards that could extend any laid meld on the table.
    const dangerousDiscardIds = new Set<string>();
    for (let i = 0; i < state.numPlayers; i++) {
      const melds = logic.getPlayerMelds(i);
      for (const meld of melds) {
        for (const card of postPlanHand) {
          if (this.canAddCardToMeld(card, meld)) {
            dangerousDiscardIds.add(card.id);
          }
        }
      }
    }

    // Opening happens before the discard, so a plan that opens makes an empty
    // hand a win rather than an illegal state.
    const willBeOpened = hasOpened || plan.meldsToLay.length > 0;

    const legal = postPlanHand.filter((card) =>
      this.canDiscardSafely(card, postPlanHand, willBeOpened),
    );

    if (legal.length === 0) {
      // Nothing is legal (a hand of jokers only). Submit the least bad card and
      // let the caller's recovery handle it; never a melded card, which is no
      // longer in hand by the time the discard happens.
      return postPlanHand[0] as Card;
    }

    return this.selectBestDiscardAdvanced(
      legal,
      postPlanHand,
      dangerousDiscardIds,
    );
  }

  /**
   * Would discarding `card` leave a legal hand?
   *
   * Mirrors `MoveValidator.wouldLeaveOnlyJokers`: a player must never end a
   * discard holding only jokers, because the last one could never be shed.
   * Going out (an empty hand) is legal only after opening.
   */
  private canDiscardSafely(
    card: Card,
    hand: Card[],
    willBeOpened: boolean,
  ): boolean {
    // Discarding a joker is exempt from the all-jokers rule, but an opened
    // player may not discard one from a hand that would have none left (the
    // forced bonus discard would have nothing to take).
    if (this.isJoker(card)) return !(willBeOpened && hand.length < 2);

    const remaining = hand.filter((c) => c.id !== card.id);
    if (remaining.length === 0) return willBeOpened;
    return remaining.some((c) => !this.isJoker(c));
  }

  // ===========================================================================
  // OPPONENT MODELING
  // ===========================================================================

  public updateOpponentModel(
    playerIndex: number,
    action: "discard" | "pick_discard" | "draw_deck" | "lay_melds" | "open",
    card?: Card,
    melds?: Card[][],
  ): void {
    try {
      let model = this.opponentModels.get(playerIndex);

      // Auto-create model if needed
      if (!model) {
        model = {
          playerIndex,
          discardedCards: [],
          pickedFromDiscard: [],
          hasOpened: false,
          meldCount: 0,
          handSize: 14,
          likelyNeeds: new Map(),
          dangerLevel: 0,
          playStyle: "balanced",
        };
        this.opponentModels.set(playerIndex, model);
      }

      switch (action) {
        case "discard":
          if (card) {
            model.discardedCards.push(card);
            this.trackSeenCard(card);
            this.reduceNeedProbability(model, card);
            model.handSize = Math.max(0, model.handSize - 1);
            this.updateDangerLevel(model);
          }
          break;

        case "pick_discard":
          if (card) {
            model.pickedFromDiscard.push(card);
            this.inferLikelyNeeds(model, card);
            model.handSize++;
            model.dangerLevel = Math.min(100, model.dangerLevel + 15);
          }
          break;

        case "draw_deck":
          model.handSize++;
          break;

        case "lay_melds":
          if (melds) {
            model.meldCount += melds.length;
            const cardsLaid = melds.flat().length;
            model.handSize = Math.max(0, model.handSize - cardsLaid);
            melds.flat().forEach((c) => this.trackSeenCard(c));
            this.updateDangerLevel(model);
          }
          break;

        case "open":
          model.hasOpened = true;
          model.dangerLevel = Math.min(100, model.dangerLevel + 20);
          break;
      }

      this.detectPlayStyle(model);
    } catch (error) {
      console.error("[AI] Error updating opponent model:", error);
    }
  }

  private inferLikelyNeeds(model: OpponentModel, pickedCard: Card): void {
    if (this.isJoker(pickedCard)) return;

    const suits = ["HEART", "DIAMOND", "CLUB", "SPADE"];
    for (const suit of suits) {
      if (suit !== pickedCard.suit) {
        const key = `${pickedCard.value}-${suit}`;
        const current = model.likelyNeeds.get(key) || 0;
        model.likelyNeeds.set(key, Math.min(100, current + 40));
      }
    }

    for (let delta = -2; delta <= 2; delta++) {
      if (delta === 0) continue;
      const adjValue = pickedCard.value + delta;
      if (adjValue >= 1 && adjValue <= 13) {
        const key = `${adjValue}-${pickedCard.suit}`;
        const current = model.likelyNeeds.get(key) || 0;
        const boost = Math.abs(delta) === 1 ? 50 : 25;
        model.likelyNeeds.set(key, Math.min(100, current + boost));
      }
    }
  }

  private reduceNeedProbability(
    model: OpponentModel,
    discardedCard: Card,
  ): void {
    const suits = ["HEART", "DIAMOND", "CLUB", "SPADE"];
    for (const suit of suits) {
      const key = `${discardedCard.value}-${suit}`;
      const current = model.likelyNeeds.get(key) || 0;
      model.likelyNeeds.set(key, Math.max(0, current - 30));
    }

    for (let delta = -1; delta <= 1; delta++) {
      if (delta === 0) continue;
      const adjValue = discardedCard.value + delta;
      if (adjValue >= 1 && adjValue <= 13) {
        const key = `${adjValue}-${discardedCard.suit}`;
        const current = model.likelyNeeds.get(key) || 0;
        model.likelyNeeds.set(key, Math.max(0, current - 15));
      }
    }
  }

  private updateDangerLevel(model: OpponentModel): void {
    let danger = Math.max(0, 14 - model.handSize) * 6;
    if (model.hasOpened) danger += 20;
    danger += model.meldCount * 10;
    danger += model.pickedFromDiscard.length * 8;
    model.dangerLevel = Math.min(100, danger);
  }

  private detectPlayStyle(model: OpponentModel): void {
    const discardCount = model.discardedCards.length;
    const pickCount = model.pickedFromDiscard.length;

    if (discardCount > 0) {
      const pickRatio = pickCount / discardCount;
      if (pickRatio > 0.5) {
        model.playStyle = "aggressive";
      } else if (
        model.discardedCards.some((c) => this.getCardPoints(c) >= 10)
      ) {
        model.playStyle = "defensive";
      } else {
        model.playStyle = "balanced";
      }
    }
  }

  private wouldHelpOpponent(card: Card, opponentIndex: number): boolean {
    const model = this.opponentModels.get(opponentIndex);
    if (!model) return false;

    const key = this.getCardKey(card);
    const needProbability = model.likelyNeeds.get(key) || 0;
    return needProbability > 50;
  }

  private getHighestOpponentDanger(): {
    playerIndex: number;
    dangerLevel: number;
  } {
    let highest = { playerIndex: -1, dangerLevel: 0 };

    this.opponentModels.forEach((model, index) => {
      if (model.dangerLevel > highest.dangerLevel) {
        highest = { playerIndex: index, dangerLevel: model.dangerLevel };
      }
    });

    return highest;
  }

  // ===========================================================================
  // DISCARD SELECTION
  // ===========================================================================

  public selectBestDiscardAdvanced(
    cards: Card[],
    fullHand: Card[],
    dangerousDiscardIds?: Set<string>,
  ): Card {
    try {
      if (cards.length === 0) {
        throw new Error("No cards available to discard");
      }

      // NEVER discard a joker if there's any alternative
      const nonJokers = cards.filter((c) => !this.isJoker(c));
      if (nonJokers.length > 0) {
        // Use non-jokers only for discard selection
        cards = nonJokers;
      } else {
        // Only jokers left - this is a critical situation, but we have to discard something
        console.warn("[AI] Only jokers available to discard!");
        return cards[0];
      }

      if (cards.length === 1) {
        return cards[0];
      }

      const scores = cards.map((card) => {
        let score = 0;
        const cardValue = this.getCardPoints(card);

        // Penalty for high value (prefer discarding low-value cards)
        // LOWER score = more likely to discard
        score -= cardValue * 2;

        // Synergy bonus (keep useful cards - ADD to score to protect them)
        const synergy = this.evaluateCardSynergyAdvanced(card, cards);
        score += synergy * 2;

        // Future potential (ADD to score to protect cards with potential)
        const potential = this.evaluateFuturePotential(card, fullHand);
        score += potential * 2;
        if (dangerousDiscardIds?.has(card.id)) {
          score += 60; // open opponent could pick and add to meld
        }

        // Expert/Hard: Opponent denial
        if (
          this.config.difficulty === AIDifficulty.EXPERT ||
          this.config.difficulty === AIDifficulty.HARD
        ) {
          // If opponents want this card, we should KEEP it (don't give them what they need)
          // Higher score = less likely to discard
          const opponentDangerScore = this.calculateOpponentDangerScore(card);
          score += opponentDangerScore * 4; // Cards opponents want = KEEP them (higher score)

          // If it's safe to discard (similar cards already seen), lower the score
          const safetyScore = this.calculateDiscardSafety(card);
          score -= safetyScore * 2; // Safe to discard = LOWER score = more likely to discard

          // Dead cards (can't form any meld) should be discarded
          if (this.isDeadCard(card, fullHand)) {
            score -= 80; // Dead cards should be discarded = LOWER score
          }
        }

        // Isolation penalty - isolated cards should be discarded
        const isolation = this.calculateIsolationScore(card, fullHand);
        score -= isolation; // More isolated = lower score = discard

        // Game phase adjustments
        if (this.gamePhase === "late") {
          score -= cardValue * 2; // In late game, discard high value cards
        }

        return { card, score };
      });

      // Sort by score: LOWEST score = best to discard
      scores.sort((a, b) => a.score - b.score);

      // Slight randomization for unpredictability
      if (this.config.randomness > 0 && scores.length > 1) {
        if (this.random() < this.config.randomness) {
          return scores[Math.min(1, scores.length - 1)].card;
        }
      }

      return scores[0].card;
    } catch (error) {
      console.error("[AI] Error in selectBestDiscardAdvanced:", error);
      // Fallback: return first non-joker
      const nonJoker = cards.find((c) => !this.isJoker(c));
      if (nonJoker) return nonJoker;
      // Absolute last resort
      return cards[0];
    }
  }

  private calculateOpponentDangerScore(card: Card): number {
    let totalDanger = 0;

    this.opponentModels.forEach((model) => {
      const key = this.getCardKey(card);
      const needProb = model.likelyNeeds.get(key) || 0;
      const weightedNeed = needProb * (model.dangerLevel / 100);
      totalDanger += weightedNeed;

      for (let delta = -1; delta <= 1; delta++) {
        if (delta === 0) continue;
        const adjValue = card.value + delta;
        if (adjValue >= 1 && adjValue <= 13) {
          const adjKey = `${adjValue}-${card.suit}`;
          const adjNeed = model.likelyNeeds.get(adjKey) || 0;
          totalDanger += adjNeed * 0.3 * (model.dangerLevel / 100);
        }
      }
    });

    return totalDanger;
  }

  private calculateDiscardSafety(card: Card): number {
    const sameValueSeen = Array.from(this.seenCards.values()).filter(
      (c) => c.value === card.value,
    ).length;

    const adjSeen = Array.from(this.seenCards.values()).filter(
      (c) => c.suit === card.suit && Math.abs(c.value - card.value) <= 2,
    ).length;

    return sameValueSeen * 10 + adjSeen * 5;
  }

  private isDeadCard(card: Card, hand: Card[]): boolean {
    const sameValue = hand.filter(
      (c) => c.value === card.value && c.id !== card.id,
    );
    const jokers = hand.filter((c) => this.isJoker(c));
    const setPotential = sameValue.length + jokers.length >= 2;

    const sameSuit = hand.filter(
      (c) => c.suit === card.suit && c.id !== card.id,
    );
    let runPotential = false;
    for (const other of sameSuit) {
      if (Math.abs(other.value - card.value) <= 3) {
        runPotential = true;
        break;
      }
    }

    return !setPotential && !runPotential;
  }

  // ===========================================================================
  // MELD ADDITION
  // ===========================================================================

  private findOptimalMeldAdditions(
    hand: Card[],
    meldsToLay: Card[][],
    logic: IRemiGame,
    state: GameStateSnapshot,
    playerIndex: number,
  ): Array<{ card: Card; meldOwner: number; meldIndex: number }> {
    try {
      const usedInMelds = new Set(meldsToLay.flat().map((c) => c.id));
      const availableForAdding = hand.filter((c) => !usedInMelds.has(c.id));

      const maxCardsToAdd = Math.max(0, availableForAdding.length - 1);
      if (maxCardsToAdd === 0) return [];

      const allTableMelds = this.getAllTableMelds(logic, state);

      const possibleAdditions: Array<{
        card: Card;
        meldOwner: number;
        meldIndex: number;
        value: number;
      }> = [];

      for (const card of availableForAdding) {
        for (const meld of allTableMelds) {
          if (this.canAddCardToMeld(card, meld.cards)) {
            const value = this.evaluateMeldAdditionValue(
              card,
              meld,
              playerIndex,
            );
            if (value > 0) {
              possibleAdditions.push({
                card,
                meldOwner: meld.owner,
                meldIndex: meld.index,
                value,
              });
            }
          }
        }
      }

      possibleAdditions.sort((a, b) => b.value - a.value);

      const result: Array<{
        card: Card;
        meldOwner: number;
        meldIndex: number;
      }> = [];
      const usedCards = new Set<string>();

      for (const addition of possibleAdditions) {
        if (result.length >= maxCardsToAdd) break;
        if (usedCards.has(addition.card.id)) continue;

        result.push({
          card: addition.card,
          meldOwner: addition.meldOwner,
          meldIndex: addition.meldIndex,
        });
        usedCards.add(addition.card.id);
      }

      return result;
    } catch (error) {
      console.error("[AI] Error finding meld additions:", error);
      return [];
    }
  }

  private evaluateMeldAdditionValue(
    card: Card,
    meld: { cards: Card[]; owner: number; index: number },
    playerIndex: number,
  ): number {
    let value = this.getCardPoints(card) * 5;

    const hasJoker = meld.cards.some((c) => this.isJoker(c));
    if (hasJoker && this.wouldReplaceJokerInMeld(card, meld.cards)) {
      value += 200;
    }

    if (meld.owner === playerIndex) {
      value += 20;
    }

    if (this.gamePhase === "late") {
      value += 30;
    }

    return value;
  }

  private wouldReplaceJokerInMeld(card: Card, meld: Card[]): boolean {
    for (const joker of meld.filter((c) => this.isJoker(c))) {
      if (
        MeldValidator.canCardReplaceJoker(
          cardsToCardData([card])[0],
          cardsToCardData([joker])[0],
          cardsToCardData(meld),
        )
      ) {
        return true;
      }
    }
    return false;
  }

  private canAddCardToMeld(card: Card, meld: Card[]): boolean {
    return MeldValidator.canAddToMeld(
      cardsToCardData([card])[0],
      cardsToCardData(meld),
    );
  }

  // ===========================================================================
  // MELD DETERMINATION
  // ===========================================================================

  /**
   * Mirrors the lay-down constraints that MoveValidator.canLayMelds enforces on
   * top of MeldValidator: a card must remain for the mandatory discard, the
   * remaining hand may not be all jokers, and an unopened player must still
   * clear the opening requirement with the melds actually laid.
   */
  private isLayPlanLegal(
    melds: Card[][],
    hand: Card[],
    hasOpened: boolean,
  ): boolean {
    const meldedIds = new Set(melds.flat().map((c) => c.id));
    const remaining = hand.filter((c) => !meldedIds.has(c.id));

    if (remaining.length === 0) return false;
    if (remaining.every((c) => this.isJoker(c))) return false;

    if (!hasOpened) {
      const total = melds.reduce(
        (sum, meld) => sum + MeldValidator.calculateMeldScore(meld),
        0,
      );
      if (total < GAME_CONFIG.OPENING_REQUIREMENT) return false;
    }
    return true;
  }

  /**
   * Which melds to lay this turn.
   *
   * Rummy has no cost to laying: a laid meld cannot be taken away, it shrinks
   * the hand (less deadwood if someone else goes out) and it gives the player a
   * target to lay off onto. So the correct policy at *every* tier is "lay every
   * meld the rules allow", and the tiers differ where the real choices are —
   * discard selection, lay-offs and how readily the discard pile is taken.
   *
   * This used to carry four difficulty branches of which every leaf assigned
   * `solution.melds`, so the tiers cost nothing and differed in nothing.
   */
  private determineMeldsToLay(
    solution: HandSolution,
    hasOpened: boolean,
    _hand: Card[],
  ): Card[][] {
    if (solution.melds.length === 0) return [];

    // An unopened player may only lay a set of melds that meets the opening
    // requirement; `isLayPlanLegal` enforces the same floor, so returning the
    // melds here and letting it trim is not enough — the whole opening would be
    // rejected card-by-card instead.
    if (!hasOpened && solution.totalScore < GAME_CONFIG.OPENING_REQUIREMENT) {
      return [];
    }

    return solution.melds;
  }

  // ===========================================================================
  // CARD TRACKING
  // ===========================================================================

  private resetTracking(): void {
    this.seenCards.clear();
    this.opponentModels.clear();
    this.solutionCache.clear();
    this.turnNumber = 0;
    this.gamePhase = "early";
  }

  private trackSeenCard(card: Card): void {
    this.seenCards.set(this.getCardKey(card), card);
  }

  private getCardKey(card: Card): string {
    if (this.isJoker(card)) return "JOKER";
    return `${card.value}-${card.suit}`;
  }

  private updateGamePhase(state: GameStateSnapshot): void {
    const avgHandSize =
      state.handSizes.reduce((a: number, b: number) => a + b, 0) /
      state.numPlayers;

    if (avgHandSize > 10) {
      this.gamePhase = "early";
    } else if (avgHandSize > 5) {
      this.gamePhase = "mid";
    } else {
      this.gamePhase = "late";
    }
  }

  // ===========================================================================
  // HAND SOLVING (OPTIMIZED)
  // ===========================================================================

  private async solveHandWithValidation(
    hand: Card[],
    _logic: IRemiGame,
    _playerIndex: number,
  ): Promise<HandSolution> {
    // Use cache for repeated calculations
    const cacheKey = hand
      .map((c) => c.id)
      .sort()
      .join(",");
    const cached = this.solutionCache.get(cacheKey);
    if (cached) return cached;

    const candidates = await this.findAllValidCandidates(hand);

    candidates.sort((a, b) => {
      if (Math.abs(b.efficiency - a.efficiency) > 0.5) {
        return b.efficiency - a.efficiency;
      }
      if (b.priority !== a.priority) {
        return b.priority - a.priority;
      }
      return b.score - a.score;
    });

    this._recursionCounter = 0;

    const solution = await this.findBestCombination(candidates, hand, [], 0, 0);
    const deadwoodValue = this.calculateDeadwood(solution.remainingCards);
    const canGoOut = solution.remainingCards.length === 1;

    const result: HandSolution = {
      ...solution,
      deadwoodValue,
      canGoOut,
    };

    // Cache result
    this.solutionCache.set(cacheKey, result);

    return result;
  }

  private async findAllValidCandidates(hand: Card[]): Promise<MeldCandidate[]> {
    // Structured generation: propose meld shapes directly from the hand's
    // value/suit structure instead of enumerating every 3..6 card subset. The
    // generators propose, MeldValidator filters — the rules stay in one place
    // and cannot drift. `Card` is structurally a `CardData` (id/suit/value/
    // isFaceUp) and the validator only reads suit/value, so card arrays are
    // passed directly with no per-candidate conversion.
    const proposals = [
      ...this.generateSetProposals(hand),
      ...this.generateRunProposals(hand),
    ];

    const candidates: MeldCandidate[] = [];

    for (let i = 0; i < proposals.length; i++) {
      const meld = proposals[i];
      const score = MeldValidator.calculateMeldScore(meld);
      const type = this.isValidSet(meld) ? "SET" : "RUN";

      candidates.push({
        cards: meld,
        score,
        type,
        efficiency: score / meld.length,
        priority: this.calculateMeldPriority(meld, type),
        flexibility: this.calculateMeldFlexibility(meld, hand),
      });

      // Keep the event loop responsive even when a joker-heavy hand produces
      // many proposals.
      if (i > 0 && i % 200 === 0) await yieldToEventLoop();
    }

    return this.deduplicateCandidates(candidates);
  }

  /**
   * Structured SET proposals.
   *
   * Group non-joker cards by value, then emit every distinct-suit 3- and 4-card
   * combination plus the one-joker variants (2 regulars + joker, 3 regulars +
   * joker). Each proposal is filtered through MeldValidator.isValidSet, the
   * single source of truth.
   *
   * Duplicate copies of the same suit+value are kept as separate physical cards.
   * A set can only use one of them, but *which* one matters globally: a multi-deck
   * shoe routinely holds two HEART-5s, and the other copy may be needed by a run
   * while this one joins a set. Collapsing them hid that whole combination from
   * the solver.
   */
  private generateSetProposals(hand: Card[]): Card[][] {
    const proposals: Card[][] = [];

    const jokers = hand
      .filter((c) => this.isJoker(c))
      .sort((a, b) => a.id.localeCompare(b.id));

    const byValue = new Map<number, Card[]>();
    for (const card of hand) {
      if (this.isJoker(card)) continue;
      const group = byValue.get(card.value);
      if (group) group.push(card);
      else byValue.set(card.value, [card]);
    }

    const values = [...byValue.keys()].sort((a, b) => a - b);
    for (const value of values) {
      const group = byValue
        .get(value)!
        .slice()
        .sort(
          (a, b) =>
            SUIT_ORDER.indexOf(a.suit) - SUIT_ORDER.indexOf(b.suit) ||
            a.id.localeCompare(b.id),
        );

      // Combinations of every physical copy, filtered to distinct suits below.
      // Two copies of one suit can never share a set, so this is the only
      // restriction the generator needs to impose.
      const combos = (size: number): Card[][] =>
        this.getCombinations(group, size).filter(
          (combo) => new Set(combo.map((c) => c.suit)).size === combo.length,
        );

      const pairs = combos(2);
      const triples = combos(3);
      const quads = combos(4);

      proposals.push(...triples);
      proposals.push(...quads);

      // Sets with a single joker (the maximum a set may contain).
      for (const joker of jokers) {
        for (const combo of pairs) proposals.push([...combo, joker]);
        for (const combo of triples) proposals.push([...combo, joker]);
      }
    }

    return proposals.filter((cards) => MeldValidator.isValidSet(cards));
  }

  /**
   * Structured RUN proposals.
   *
   * Group non-jokers by suit and collapse duplicate values (keep one). For every
   * contiguous value window of length 3..6 over positions 0..15, fill each slot
   * with the present card or a joker (never two adjacent). A joker may also
   * stand in for a value that is present, freeing that card for another meld.
   * Windows are built in ascending order with jokers physically in their gap
   * slots; when only the descending orientation validates (for example
   * Joker,2,Ace,Joker) the reversed order is emitted instead. Each proposal is
   * filtered through MeldValidator.isValidRun, so MoveValidator.canLayMelds
   * accepts every emission positionally.
   */
  private generateRunProposals(hand: Card[]): Card[][] {
    const proposals: Card[][] = [];

    const jokers = hand
      .filter((c) => this.isJoker(c))
      .sort((a, b) => a.id.localeCompare(b.id));

    // Every physical copy per suit+value. As with sets, the *choice* of copy
    // matters globally even though a run can only hold one of them.
    const bySuit = new Map<Suit, Map<number, Card[]>>();
    for (const card of hand) {
      if (this.isJoker(card)) continue;
      let byValue = bySuit.get(card.suit);
      if (!byValue) {
        byValue = new Map();
        bySuit.set(card.suit, byValue);
      }
      const group = byValue.get(card.value);
      if (group) group.push(card);
      else byValue.set(card.value, [card]);
    }

    for (const suit of SUIT_ORDER) {
      const byValue = bySuit.get(suit);
      if (!byValue || byValue.size === 0) continue;

      for (let start = LOWEST_RUN_POSITION; start <= ACE_HIGH_VALUE; start++) {
        for (
          let length = MIN_MELD_SIZE;
          length <= MAX_MELD_SIZE && start + length - 1 <= HIGHEST_RUN_POSITION;
          length++
        ) {
          for (const window of this.buildRunWindowVariants(
            byValue,
            jokers,
            start,
            length,
          )) {
            proposals.push(window);
          }
        }
      }
    }

    // Keep every proposal the validator accepts, and fall back to the reversed
    // order for runs (such as Joker,2,Ace,Joker) that only validate descending.
    const valid: Card[][] = [];
    for (const cards of proposals) {
      if (MeldValidator.isValidRun(cards)) {
        valid.push(cards);
      } else {
        const reversed = [...cards].reverse();
        if (MeldValidator.isValidRun(reversed)) valid.push(reversed);
      }
    }
    return valid;
  }

  /**
   * Fill one contiguous value window [start, start + length - 1] for a single
   * suit. Every position is either the present card for that value or a joker;
   * positions with no matching card must be jokers. Jokers may also stand in
   * for a value that is present in hand (freeing that card for another meld),
   * and a physical Ace (value 1) may also fill the high position (14). All
   * placements keep jokers non-adjacent and within the hand's joker supply.
   */
  private buildRunWindow(
    byValue: Map<number, Card>,
    jokers: Card[],
    start: number,
    length: number,
  ): Card[][] {
    const slots: Array<Card | undefined> = [];
    for (let offset = 0; offset < length; offset++) {
      slots.push(this.cardForRunValue(byValue, start + offset));
    }

    const jokerLimit = Math.min(jokers.length, MAX_JOKERS_PER_MELD);
    const results: Card[][] = [];
    const jokerPositions: number[] = [];

    const emit = (): void => {
      // A run needs at least one regular card.
      if (jokerPositions.length === length) return;

      if (jokerPositions.length === 0) {
        results.push(slots as Card[]);
        return;
      }

      for (const jokerChoice of this.getCombinations(
        jokers,
        jokerPositions.length,
      )) {
        const sequence: Card[] = new Array(length);
        let jokerIdx = 0;
        for (let offset = 0; offset < length; offset++) {
          if (jokerPositions.includes(offset)) {
            sequence[offset] = jokerChoice[jokerIdx++];
          } else {
            sequence[offset] = slots[offset]!;
          }
        }
        results.push(sequence);
      }
    };

    const walk = (
      offset: number,
      jokerCount: number,
      previousWasJoker: boolean,
    ): void => {
      if (offset === length) {
        emit();
        return;
      }

      const present = slots[offset] !== undefined;

      // Option A: use the present card (when there is one).
      if (present) walk(offset + 1, jokerCount, false);

      // Option B: place a joker (never adjacent to another joker, within the
      // per-meld and per-hand ceilings).
      if (!previousWasJoker && jokerCount < jokerLimit) {
        jokerPositions.push(offset);
        walk(offset + 1, jokerCount + 1, true);
        jokerPositions.pop();
      }
    };

    walk(0, 0, false);
    return results;
  }

  /**
   * Build one window for every combination of duplicate copies it can use.
   *
   * A window that touches a duplicated value has more than one physical card to
   * place in that slot. Trying each combination is what lets the solver spend
   * one HEART-5 on a run and the other on a set, which is a real play in a
   * multi-deck shoe and used to be invisible to candidate generation.
   */
  private buildRunWindowVariants(
    byValue: Map<number, Card[]>,
    jokers: Card[],
    start: number,
    length: number,
  ): Card[][] {
    const duplicated: Array<{ slot: number; cards: Card[] }> = [];
    for (let slot = start; slot < start + length; slot++) {
      const cards = this.cardsForRunValue(byValue, slot);
      if (cards && cards.length > 1) duplicated.push({ slot, cards });
    }

    const representative = (): Map<number, Card> => {
      const map = new Map<number, Card>();
      for (const [value, cards] of byValue) {
        if (cards.length > 0) map.set(value, cards[0]);
      }
      return map;
    };

    if (duplicated.length === 0) {
      return this.buildRunWindow(representative(), jokers, start, length);
    }

    const results: Card[][] = [];
    const chosen = new Map<number, Card>();
    let variants = 0;

    const walk = (index: number): void => {
      if (variants >= MAX_COPY_VARIANTS) return;
      if (index === duplicated.length) {
        variants++;
        const map = representative();
        for (const [slot, card] of chosen) map.set(slot, card);
        results.push(...this.buildRunWindow(map, jokers, start, length));
        return;
      }

      const { slot, cards } = duplicated[index];
      for (const card of cards) {
        chosen.set(slot, card);
        walk(index + 1);
        chosen.delete(slot);
      }
    };

    walk(0);
    return results;
  }

  private cardsForRunValue(
    byValue: Map<number, Card[]>,
    value: number,
  ): Card[] | undefined {
    const direct = byValue.get(value);
    if (direct) return direct;
    // A physical Ace (value 1) can also represent the high Ace (value 14).
    if (value === ACE_HIGH_VALUE) return byValue.get(1);
    return undefined;
  }

  private cardForRunValue(
    byValue: Map<number, Card>,
    value: number,
  ): Card | undefined {
    const direct = byValue.get(value);
    if (direct) return direct;
    // A physical Ace (value 1) can also represent the high Ace (value 14).
    if (value === ACE_HIGH_VALUE) return byValue.get(1);
    return undefined;
  }

  private calculateMeldPriority(meld: Card[], type: string): number {
    let priority = meld.length * 2;
    const jokerCount = meld.filter((c) => this.isJoker(c)).length;
    priority += jokerCount * 5;
    if (type === "RUN") priority += 3;
    const highValueCards = meld.filter(
      (c) => !this.isJoker(c) && this.getCardPoints(c) >= 10,
    );
    priority += highValueCards.length * 2;
    return priority;
  }

  private calculateMeldFlexibility(meld: Card[], hand: Card[]): number {
    let flexibility = 0;

    if (this.isValidRun(meld)) {
      const suit = meld.find((c) => !this.isJoker(c))?.suit;
      const values = meld.filter((c) => !this.isJoker(c)).map((c) => c.value);
      if (values.length > 0) {
        const min = Math.min(...values);
        const max = Math.max(...values);
        if (hand.some((c) => c.suit === suit && c.value === min - 1))
          flexibility += 10;
        if (hand.some((c) => c.suit === suit && c.value === max + 1))
          flexibility += 10;
      }
    }

    if (this.isValidSet(meld) && meld.length < 4) {
      const value = meld.find((c) => !this.isJoker(c))?.value;
      const usedSuits = new Set(
        meld.filter((c) => !this.isJoker(c)).map((c) => c.suit),
      );
      if (
        hand.some(
          (c) =>
            c.value === value && !usedSuits.has(c.suit) && !meld.includes(c),
        )
      ) {
        flexibility += 15;
      }
    }

    return flexibility;
  }

  private deduplicateCandidates(candidates: MeldCandidate[]): MeldCandidate[] {
    const seen = new Set<string>();
    const unique: MeldCandidate[] = [];

    for (const candidate of candidates) {
      const key = candidate.cards
        .map((c) => c.id)
        .sort()
        .join(",");
      if (!seen.has(key)) {
        seen.add(key);
        unique.push(candidate);
      }
    }

    return unique;
  }

  private async findBestCombination(
    candidates: MeldCandidate[],
    availableCards: Card[],
    chosenMelds: Card[][],
    currentScore: number,
    depth: number,
  ): Promise<HandSolution> {
    // Limit depth for performance
    if (depth > 15) {
      return {
        melds: chosenMelds,
        remainingCards: availableCards,
        totalScore: currentScore,
        deadwoodValue: this.calculateDeadwood(availableCards),
        canGoOut: availableCards.length === 1,
      };
    }

    let bestSolution: HandSolution = {
      melds: chosenMelds,
      remainingCards: availableCards,
      totalScore: currentScore,
      deadwoodValue: this.calculateDeadwood(availableCards),
      canGoOut: availableCards.length === 1,
    };

    for (let i = 0; i < candidates.length; i++) {
      const candidate = candidates[i];

      if (this.canMakeMeld(candidate.cards, availableCards)) {
        const remainingAfterMeld = this.removeCards(
          availableCards,
          candidate.cards,
        );
        const newMelds = [...chosenMelds, candidate.cards];
        const newScore = currentScore + candidate.score;

        const subResult = await this.findBestCombination(
          candidates.slice(i + 1),
          remainingAfterMeld,
          newMelds,
          newScore,
          depth + 1,
        );

        if (++this._recursionCounter % 100 === 0) await yieldToEventLoop();

        if (this.isBetterSolution(subResult, bestSolution)) {
          bestSolution = subResult;
        }
      }
    }

    return bestSolution;
  }

  private isBetterSolution(
    candidate: HandSolution,
    current: HandSolution,
  ): boolean {
    if (candidate.canGoOut && !current.canGoOut) return true;
    if (!candidate.canGoOut && current.canGoOut) return false;
    if (candidate.totalScore > current.totalScore + 5) return true;
    if (current.totalScore > candidate.totalScore + 5) return false;
    if (Math.abs(candidate.totalScore - current.totalScore) <= 5) {
      // Prioritize fewer remaining cards (closer to winning)
      if (candidate.remainingCards.length !== current.remainingCards.length) {
        return candidate.remainingCards.length < current.remainingCards.length;
      }
      return candidate.deadwoodValue < current.deadwoodValue;
    }
    return candidate.totalScore > current.totalScore;
  }

  // ===========================================================================
  // UTILITY METHODS
  // ===========================================================================

  private getAllTableMelds(
    logic: IRemiGame,
    state: GameStateSnapshot,
  ): Array<{ cards: Card[]; owner: number; index: number }> {
    const allMelds: Array<{ cards: Card[]; owner: number; index: number }> = [];

    for (let owner = 0; owner < state.numPlayers; owner++) {
      const playerMelds = logic.getPlayerMelds(owner);
      playerMelds.forEach((meld, index) => {
        allMelds.push({ cards: meld, owner, index });
      });
    }

    return allMelds;
  }

  private orderCardsInMeldAdvanced(meld: Card[]): Card[] {
    if (!this.isValidRun(meld)) {
      return [...meld].sort((a, b) => {
        if (this.isJoker(a)) return 1;
        if (this.isJoker(b)) return -1;
        return a.suit.localeCompare(b.suit);
      });
    }

    const jokers = meld.filter((c) => this.isJoker(c));
    const regulars = meld.filter((c) => !this.isJoker(c));

    if (regulars.length === 0) return meld;

    const hasHighCards = regulars.some((r) => r.value >= 11);

    regulars.sort((a, b) => {
      const aVal = a.value === 1 && hasHighCards ? 14 : a.value;
      const bVal = b.value === 1 && hasHighCards ? 14 : b.value;
      return aVal - bVal;
    });

    const result: Card[] = [];
    let jokerIdx = 0;

    for (let i = 0; i < regulars.length; i++) {
      const current = regulars[i];
      const next = regulars[i + 1];

      result.push(current);

      if (next) {
        const currentVal =
          current.value === 1 && hasHighCards ? 14 : current.value;
        const nextVal = next.value === 1 && hasHighCards ? 14 : next.value;
        const gap = nextVal - currentVal - 1;

        const jokersToInsert = Math.min(gap, jokers.length - jokerIdx);
        for (let j = 0; j < jokersToInsert; j++) {
          result.push(jokers[jokerIdx++]);
        }
      }
    }

    // Place any surplus jokers. A run ascends to the high Ace (value 14) and
    // nothing may follow it, so when there is no room left above the top card
    // the jokers go in front of the run (e.g. K,A + Joker -> Joker,K,A == Q,K,A)
    // instead of being appended past the Ace.
    const remainingJokers = jokers.length - jokerIdx;
    if (remainingJokers > 0) {
      const lastRegular = regulars[regulars.length - 1];
      const lastValue =
        lastRegular.value === 1 && hasHighCards ? 14 : lastRegular.value;
      if (lastValue + remainingJokers <= 14) {
        while (jokerIdx < jokers.length) {
          result.push(jokers[jokerIdx++]);
        }
      } else {
        const front: Card[] = [];
        while (jokerIdx < jokers.length) {
          front.push(jokers[jokerIdx++]);
        }
        result.unshift(...front);
      }
    }

    return result;
  }

  private evaluateCardSynergyAdvanced(card: Card, hand: Card[]): number {
    if (this.isJoker(card)) return 100;

    let synergy = 0;
    const regulars = hand.filter((c) => !this.isJoker(c) && c.id !== card.id);

    const sameValue = regulars.filter((c) => c.value === card.value);
    synergy += sameValue.length * 12;
    if (sameValue.length >= 2) synergy += 20;

    const sameSuit = regulars.filter((c) => c.suit === card.suit);
    for (const other of sameSuit) {
      const distance = Math.abs(other.value - card.value);
      if (distance === 1) synergy += 15;
      else if (distance === 2) synergy += 8;
      else if (distance === 3) synergy += 3;
    }

    const jokerCount = hand.filter((c) => this.isJoker(c)).length;
    if (jokerCount > 0 && sameValue.length > 0) synergy += jokerCount * 10;

    return synergy;
  }

  private evaluateFuturePotential(card: Card, fullHand: Card[]): number {
    let potential = 0;

    const sameValue = fullHand.filter(
      (c) => c.value === card.value && c.id !== card.id,
    );
    potential += sameValue.length * 5;
    if (sameValue.length === 2) potential += 15;

    const sameSuit = fullHand.filter(
      (c) => c.suit === card.suit && c.id !== card.id,
    );
    for (const other of sameSuit) {
      if (Math.abs(other.value - card.value) <= 2) {
        potential += 5;
      }
    }

    return potential;
  }

  private calculateIsolationScore(card: Card, hand: Card[]): number {
    if (this.isJoker(card)) return 0;

    let connections = 0;
    connections +=
      hand.filter((c) => c.value === card.value && c.id !== card.id).length * 5;

    const sameSuit = hand.filter(
      (c) => c.suit === card.suit && c.id !== card.id,
    );
    for (const other of sameSuit) {
      const distance = Math.abs(other.value - card.value);
      if (distance <= 3) connections += (4 - distance) * 3;
    }

    return Math.max(0, 20 - connections);
  }

  private isJoker(card: Card): boolean {
    return card.suit === "JOKER_RED" || card.suit === "JOKER_BLACK";
  }

  private getCardPoints(card: Card): number {
    if (this.isJoker(card)) return 25;
    return pointsForValue(card.value);
  }

  private calcScore(meld: Card[]): number {
    return MeldValidator.calculateMeldScore(cardsToCardData(meld));
  }

  private calculateDeadwood(cards: Card[]): number {
    return cards.reduce((sum, card) => sum + this.getCardPoints(card), 0);
  }

  private canMakeMeld(meldCards: Card[], availableCards: Card[]): boolean {
    const tempHand = [...availableCards];
    for (const card of meldCards) {
      const index = tempHand.findIndex((c) => c.id === card.id);
      if (index === -1) return false;
      tempHand.splice(index, 1);
    }
    return true;
  }

  private removeCards(source: Card[], toRemove: Card[]): Card[] {
    const res = [...source];
    for (const card of toRemove) {
      const idx = res.findIndex((c) => c.id === card.id);
      if (idx !== -1) res.splice(idx, 1);
    }
    return res;
  }

  private getCombinations<T>(arr: T[], size: number): T[][] {
    const n = arr.length;
    if (size > n) return [];

    const result: T[][] = [];
    if (size <= 0) return result;
    if (size === 1) return arr.map((i) => [i]);

    // Index-based enumeration: same combinations in the same lexicographic
    // order as the previous slice/spread recursion, but without allocating a
    // sliced sub-array at every recursion level (which produced thousands of
    // throwaway arrays per solve).
    const indices: number[] = new Array(size);
    const collect = (start: number, depth: number): void => {
      if (depth === size) {
        const combo = new Array<T>(size);
        for (let k = 0; k < size; k++) combo[k] = arr[indices[k]];
        result.push(combo);
        return;
      }
      for (let i = start; i <= n - (size - depth); i++) {
        indices[depth] = i;
        collect(i + 1, depth + 1);
      }
    };
    collect(0, 0);

    return result;
  }

  // ===========================================================================
  // MELD VALIDATION
  // ===========================================================================

  private isValidSet(cards: Card[]): boolean {
    const jokerCount = cards.filter((c) => this.isJoker(c)).length;
    if (jokerCount > 1) return false;
    if (cards.length < 3) return false;

    const regulars = cards.filter((c) => !this.isJoker(c));
    const jokers = cards.filter((c) => this.isJoker(c));

    if (regulars.length === 0) return false;

    const targetValue = regulars[0].value;
    if (!regulars.every((c) => c.value === targetValue)) return false;

    const suits = new Set(regulars.map((c) => c.suit));
    if (suits.size !== regulars.length) return false;

    if (regulars.length + jokers.length > 4) return false;

    return true;
  }

  private isValidRun(cards: Card[]): boolean {
    if (cards.length < 3) return false;

    const regularCards = cards.filter((c) => !this.isJoker(c));

    if (regularCards.length === 0) return false;

    const targetSuit = regularCards[0].suit;
    if (!regularCards.every((c) => c.suit === targetSuit)) return false;

    // Try ascending sort first
    const ascendingCards = this.sortRunCardsForValidation(cards);
    if (this.validatePositionalRun(ascendingCards)) return true;

    // Try descending sort
    const reversedCards = [...cards].reverse();
    const descendingCards = this.sortRunCardsForValidation(reversedCards);
    return this.validatePositionalRun(descendingCards);
  }

  private sortRunCardsForValidation(cards: Card[]): Card[] {
    const jokers = cards.filter((c) => this.isJoker(c));
    const regulars = cards.filter((c) => !this.isJoker(c));

    const hasHighCards = regulars.some((r) => r.value >= 11);
    regulars.sort((a, b) => {
      const aVal = a.value === 1 && hasHighCards ? 14 : a.value;
      const bVal = b.value === 1 && hasHighCards ? 14 : b.value;
      return aVal - bVal;
    });

    const result: Card[] = [];
    let jokerIdx = 0;

    for (let i = 0; i < regulars.length; i++) {
      const current = regulars[i];
      const next = regulars[i + 1];

      result.push(current);

      if (next) {
        const currentVal =
          current.value === 1 && hasHighCards ? 14 : current.value;
        const nextVal = next.value === 1 && hasHighCards ? 14 : next.value;
        const gap = nextVal - currentVal - 1;

        const jokersToInsert = Math.min(gap, jokers.length - jokerIdx);
        for (let j = 0; j < jokersToInsert; j++) {
          result.push(jokers[jokerIdx++]);
        }
      }
    }

    // Place any surplus jokers. A run ascends to the high Ace (value 14) and
    // nothing may follow it, so when there is no room left above the top card
    // the jokers go in front of the run (e.g. K,A + Joker -> Joker,K,A == Q,K,A)
    // instead of being appended past the Ace.
    const remainingJokers = jokers.length - jokerIdx;
    if (remainingJokers > 0) {
      const lastRegular = regulars[regulars.length - 1];
      const lastValue =
        lastRegular.value === 1 && hasHighCards ? 14 : lastRegular.value;
      if (lastValue + remainingJokers <= 14) {
        while (jokerIdx < jokers.length) {
          result.push(jokers[jokerIdx++]);
        }
      } else {
        const front: Card[] = [];
        while (jokerIdx < jokers.length) {
          front.push(jokers[jokerIdx++]);
        }
        result.unshift(...front);
      }
    }

    return result;
  }

  private validatePositionalRun(cards: Card[]): boolean {
    const indexedRegulars = cards
      .map((card, index) => ({ card, index, isJoker: this.isJoker(card) }))
      .filter((item) => !item.isJoker);

    if (indexedRegulars.length < 2) return true;

    let isAscending: boolean | null = null;
    let useHighAce: boolean | null = null;

    for (let i = 0; i < indexedRegulars.length - 1; i++) {
      const current = indexedRegulars[i];
      const next = indexedRegulars[i + 1];

      const jokersBetween = next.index - current.index - 1;
      const requiredGap = jokersBetween + 1;

      const v1 = current.card.value;
      const v2 = next.card.value;

      const diff = v2 - v1;
      let validStep = false;
      let stepDirectionIsAscending = true;
      let thisStepUsesHighAce: boolean | null = null;

      // --- CHECK 1: Try Standard Low Ace (Ace = 1) ---
      if (Math.abs(diff) === requiredGap) {
        validStep = true;
        stepDirectionIsAscending = diff > 0;
        if (v1 === 1 || v2 === 1) {
          thisStepUsesHighAce = false;
        }
      }

      // --- CHECK 2: Try High Ace (Ace = 14) if standard failed ---
      if (!validStep && (v1 === 1 || v2 === 1)) {
        const v1High = v1 === 1 ? 14 : v1;
        const v2High = v2 === 1 ? 14 : v2;
        const diffHigh = v2High - v1High;

        if (Math.abs(diffHigh) === requiredGap) {
          validStep = true;
          stepDirectionIsAscending = diffHigh > 0;
          thisStepUsesHighAce = true;
        }
      }

      if (!validStep) return false;

      // --- CHECK 3: Enforce Ace Interpretation Consistency ---
      if (thisStepUsesHighAce !== null) {
        if (useHighAce === null) {
          useHighAce = thisStepUsesHighAce;
        } else if (useHighAce !== thisStepUsesHighAce) {
          return false;
        }
      }

      // --- CHECK 4: Enforce Monotonicity (all ascending or all descending) ---
      if (isAscending === null) {
        isAscending = stepDirectionIsAscending;
      } else if (isAscending !== stepDirectionIsAscending) {
        return false;
      }
    }

    // --- CHECK 5: Validate jokers at the ends don't represent invalid values ---
    const firstRegular = indexedRegulars[0];
    const lastRegular = indexedRegulars[indexedRegulars.length - 1];

    const effectiveUseHighAce =
      useHighAce ??
      ((firstRegular.card.value >= 11 || lastRegular.card.value >= 11) &&
        (firstRegular.card.value === 1 || lastRegular.card.value === 1));

    const leadingJokers = firstRegular.index;
    if (leadingJokers > 0) {
      let firstRegularValue = firstRegular.card.value;
      if (effectiveUseHighAce && firstRegularValue === 1) {
        firstRegularValue = 14;
      }
      const firstJokerValue = firstRegularValue - leadingJokers;
      if (firstJokerValue < 1) return false;
    }

    const trailingJokers = cards.length - 1 - lastRegular.index;
    if (trailingJokers > 0) {
      let lastRegularValue = lastRegular.card.value;
      if (effectiveUseHighAce && lastRegularValue === 1) {
        lastRegularValue = 14;
      }
      const lastJokerValue = lastRegularValue + trailingJokers;
      if (lastJokerValue > 14) return false;
    }

    return true;
  }
}
