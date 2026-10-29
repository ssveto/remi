// server/src/game/ServerAIManager.ts
import { IRemiGame } from "../../../shared/AI/interfaceRemi";
import {
  AIPlayer,
  AIDifficulty,
  randomnessForDifficulty,
} from "../../../shared/AI/ai-player";
import { Card } from "../../../shared/AI/card";
import {
  cardsToCardData,
  type CardData,
} from "../../../shared/types/card-data.types";
import logger from "../utils/logger";
import { MeldValidator, MoveValidator } from "../../../shared/index";
import { AIWorkerPool } from "./ai-worker-pool";
import {
  type FullTurnResult,
  type OpponentActionEntry,
  extractFullTurnTaskData,
  OPPONENT_ACTION_HISTORY_LIMIT,
} from "./ai-task-data";

// Extend the interface locally or globally to support emergency recovery methods cleanly
export interface IRecoverableRemiGame extends IRemiGame {
  forceDiscardPhase?(playerIndex: number): void;
  forceNextTurn?(reason?: string): void;
}

export interface ServerAIConfig {
  difficulty: AIDifficulty;
  thinkDelay: number;
  randomness: number;
}

/**
 * Pacing for a bot's visible moves.
 *
 * Named rather than scattered magic numbers: the client paces a bot turn with
 * its own constants (`client/lib/ai-timing.ts`), and these are the server-side
 * equivalent meant to feel deliberate without slowing a table down.
 */
export const AI_PACING = {
  /** Pause after laying melds, before laying off onto the table. */
  AFTER_MELDS_MS: 300,
  /** Pause between individual lay-off moves. */
  BETWEEN_ADDITIONS_MS: 200,
  /** Pause after skipping a meld, before the discard. */
  BEFORE_DISCARD_MS: 100,
} as const;

/**
 * Stable 32-bit seed from a room id.
 *
 * Bots keep their randomness injected (`seededRng`) so the same game replays
 * identically; `Math.random` made an AI report impossible to reproduce.
 */
function hashSeed(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export class ServerAIManager {
  private aiPlayers = new Map<number, AIPlayer>();
  private config: ServerAIConfig;
  private actionHistory: Map<number, OpponentActionEntry[]> = new Map();
  /** Monotonic sequence for opponent actions, so a worker can skip replays. */
  private actionSeq = 0;
  /** Room this manager belongs to; used to key per-seat worker state. */
  readonly roomId?: string;
  /** Seed for the seat RNGs, so a room's bots replay identically. */
  private readonly randomSeed: number;
  /**
   * Per-seat difficulty. A room's bots can have different tiers chosen in the
   * lobby, so difficulty is resolved per player index with `config.difficulty`
   * as the fallback.
   */
  private difficulties = new Map<number, AIDifficulty>();

  constructor(
    config?: Partial<ServerAIConfig>,
    private pool?: AIWorkerPool,
    roomId?: string,
  ) {
    this.roomId = roomId;
    this.randomSeed = hashSeed(roomId ?? "no-room");
    const difficulty = config?.difficulty ?? AIDifficulty.EXPERT;
    this.config = {
      difficulty,
      thinkDelay: config?.thinkDelay ?? 0,
      // Derived from the tier unless the caller overrides it, so a per-seat
      // tier means the same thing here as it does offline.
      randomness: config?.randomness ?? randomnessForDifficulty(difficulty),
    };
  }

  /**
   * Call when starting a game – creates AIs for all bot players.
   *
   * `difficulties` is optional so existing callers keep working; a seat without
   * an entry uses `config.difficulty`.
   */
  initialize(
    botIndices: number[],
    difficulties: ReadonlyMap<number, AIDifficulty> = new Map(),
  ): void {
    this.aiPlayers.clear();
    this.actionHistory.clear();
    this.difficulties = new Map(difficulties);
    for (const idx of botIndices) {
      this.aiPlayers.set(idx, new AIPlayer(this.aiConfigFor(idx)));
      this.actionHistory.set(idx, []);
    }
  }

  /** Difficulty for a seat: its own tier if one was chosen, else the default. */
  difficultyFor(playerIndex: number): AIDifficulty {
    return this.difficulties.get(playerIndex) ?? this.config.difficulty;
  }

  /** Jitter for a seat, derived from its own tier. */
  private randomnessFor(playerIndex: number): number {
    return randomnessForDifficulty(this.difficultyFor(playerIndex));
  }

  private aiConfigFor(playerIndex: number): ServerAIConfig {
    const difficulty = this.difficultyFor(playerIndex);
    return {
      ...this.config,
      difficulty,
      // A per-seat tier must also bring its own randomness; otherwise an EASY
      // bot would decide with EXPERT-level confidence.
      randomness: randomnessForDifficulty(difficulty),
    };
  }

  /** Number of AI players currently registered (observability/diagnostics). */
  get aiPlayerCount(): number {
    return this.aiPlayers.size;
  }
  // Lazy getter: creates AI on demand for any player index (bot or human)
  private getOrCreateAI(playerIndex: number): AIPlayer {
    if (!this.aiPlayers.has(playerIndex)) {
      this.aiPlayers.set(
        playerIndex,
        new AIPlayer(this.aiConfigFor(playerIndex)),
      );
      this.actionHistory.set(playerIndex, []);
    }
    return this.aiPlayers.get(playerIndex)!;
  }

  /** Notify all AI players about an opponent's action for opponent modeling */
  notifyOpponentAction(
    actorIndex: number,
    action: "discard" | "pick_discard" | "draw_deck" | "lay_melds" | "open",
    cardData?: CardData,
    meldsData?: CardData[][],
  ): void {
    // Existing: update main-thread AI players for opponent modeling
    for (const [idx, ai] of this.aiPlayers) {
      if (idx === actorIndex) continue;
      const card = cardData
        ? new Card(cardData.suit, cardData.value, false, cardData.id)
        : undefined;
      const melds = meldsData
        ? meldsData.map((m) =>
            m.map((c) => new Card(c.suit, c.value, false, c.id)),
          )
        : undefined;
      ai.updateOpponentModel(actorIndex, action, card, melds);
    }

    // Record action for worker replay (skip self — one player doesn't model itself)
    const entry: OpponentActionEntry = {
      seq: ++this.actionSeq,
      actorIndex,
      action,
    };
    if (cardData) entry.card = { ...cardData };
    if (meldsData) entry.melds = meldsData.map((m) => m.map((c) => ({ ...c })));

    for (const [idx] of this.aiPlayers) {
      if (idx === actorIndex) continue;
      const history = this.actionHistory.get(idx);
      if (history) {
        history.push(entry);
        if (history.length > OPPONENT_ACTION_HISTORY_LIMIT) {
          history.splice(0, history.length - OPPONENT_ACTION_HISTORY_LIMIT);
        }
      }
    }
  }

  /**
   * Place (or decline) the bot's opening "I will win this round" bet.
   *
   * Cheap and self-limiting: the window only opens on each player's first turn,
   * and the decision is skipped once a bet exists.
   */
  private async decidePrediction(
    remi: IRemiGame,
    playerIndex: number,
    ai: AIPlayer,
  ): Promise<void> {
    try {
      if (!remi.isPredictionWindowOpen?.()) return;
      if (remi.hasPredicted?.(playerIndex)) return;

      // Await it: the bet has to land while the window is open, and the window
      // closes as soon as the turn advances.
      const shouldBet = await ai.shouldPredictWin(remi, playerIndex);
      if (shouldBet) remi.registerPrediction?.(playerIndex);
      else remi.skipPrediction?.(playerIndex);
    } catch (err) {
      logger.warn({ err, playerIndex }, "AI prediction decision failed");
      remi.skipPrediction?.(playerIndex);
    }
  }

  /** Run a single AI turn – returns a Promise that resolves when turn is complete */
  async runTurn(
    remi: IRemiGame,
    playerIndex: number,
    broadcast: () => void,
    broadcastDelta?: (extraChangedPlayerIndexes?: number[]) => void,
  ): Promise<{ roundOver: boolean; winner?: string }> {
    logger.debug({ playerIndex }, "AI turn started");
    const ai = this.getOrCreateAI(playerIndex);
    if (!ai) throw new Error(`No AI for player ${playerIndex}`);

    // Intermediate steps use the lightweight delta when provided; the turn
    // ends (and force/round-over paths) still use the full broadcast.
    const delta: (extraChangedPlayerIndexes?: number[]) => void =
      broadcastDelta ?? broadcast;

    // --- PREDICTION ("guess the round") ---
    // Humans decide this on their first turn; online bots used to be auto-passed
    // because nothing asked them, so they never competed for the bonus.
    await this.decidePrediction(remi, playerIndex, ai);

    // --- DRAW PHASE ---
    const handSizeBeforeDraw = remi.getPlayerHand(playerIndex).length;

    let drawSuccess = false;
    let drawnCardId: string | null = null;
    let planResult: FullTurnResult | null = null;

    if (handSizeBeforeDraw >= 15) {
      logger.debug(
        { playerIndex, handSizeBeforeDraw },
        "AI is round dealer — already at 15 cards (STARTING_PLAYER_HAND_SIZE), skipping draw",
      );
      remi.forceMeldPhase?.(playerIndex);
      delta();
    } else {
      // `thinkDelay` is the per-manager pacing knob (0 by default); the
      // constants above pace the steps inside the turn.
      await this.delay(this.config.thinkDelay);
      const discardPileBeforeDraw = remi.getDiscardPile();
      const topDiscardBeforeDraw =
        discardPileBeforeDraw[discardPileBeforeDraw.length - 1] || null;

      let drawFromDiscard: boolean;

      if (this.pool) {
        const snapshot = extractFullTurnTaskData(
          remi,
          playerIndex,
          this.difficultyFor(playerIndex),
          this.randomnessFor(playerIndex),
          this.actionHistory.get(playerIndex),
          {
            roomId: this.roomId,
            opponentActionSeq: this.actionSeq,
            randomSeed: this.randomSeed,
          },
        );
        const result = await this.pool.exec(snapshot);
        if (!("drawFromDiscard" in result))
          throw new Error("Unexpected worker result");
        drawFromDiscard = result.drawFromDiscard;
        planResult = result;
      } else {
        drawFromDiscard = await ai.shouldDrawFromDiscard(remi, playerIndex);
      }

      if (drawFromDiscard) {
        logger.debug({ playerIndex }, "AI drawing from discard");
        drawSuccess = remi.drawFromDiscard(playerIndex);
        if (drawSuccess && topDiscardBeforeDraw) {
          drawnCardId = topDiscardBeforeDraw.id;
        }
        if (drawSuccess && topDiscardBeforeDraw) {
          this.notifyOpponentAction(playerIndex, "pick_discard", {
            id: topDiscardBeforeDraw.id,
            suit: topDiscardBeforeDraw.suit,
            value: topDiscardBeforeDraw.value,
            isFaceUp: topDiscardBeforeDraw.isFaceUp,
          });
        }
      } else {
        logger.debug({ playerIndex }, "AI drawing from deck");
        drawSuccess = remi.drawCard(playerIndex);
        if (drawSuccess) {
          this.notifyOpponentAction(playerIndex, "draw_deck");
        }
      }
      if (!drawSuccess) {
        remi.forceNextTurn?.("draw_failed");
        broadcast();
        return { roundOver: false };
      }
      delta();
    }

    // --- MELD PHASE (optional) ---
    await this.delay(this.config.thinkDelay);
    let plan: {
      meldsToLay: Card[][];
      cardToDiscard: Card | null;
      cardsToAddToMelds: Array<{
        card: Card;
        meldOwner: number;
        meldIndex: number;
      }>;
    };
    try {
      if (this.pool && planResult) {
        const freshHand = remi.getPlayerHand(playerIndex);
        const cardMap = new Map<string, Card>(freshHand.map((c) => [c.id, c]));
        const lookupCard = (cd: CardData): Card =>
          cardMap.get(cd.id) ?? new Card(cd.suit, cd.value, cd.isFaceUp, cd.id);

        plan = {
          meldsToLay: (planResult.meldsToLay || []).map((meld: CardData[]) =>
            meld.map((cd) => lookupCard(cd)),
          ),
          cardToDiscard: planResult.cardToDiscard
            ? lookupCard(planResult.cardToDiscard)
            : null,
          cardsToAddToMelds: (planResult.cardsToAddToMelds ?? []).map(
            (a: { card: CardData; meldOwner: number; meldIndex: number }) => ({
              card: lookupCard(a.card),
              meldOwner: a.meldOwner,
              meldIndex: a.meldIndex,
            }),
          ),
        };
      } else {
        const aiPlan = await ai.planMeldAndDiscard(remi, playerIndex);
        plan = {
          meldsToLay: aiPlan.meldsToLay,
          cardToDiscard: aiPlan.cardToDiscard ?? null,
          cardsToAddToMelds: aiPlan.cardsToAddToMelds ?? [],
        };
      }
    } catch (err) {
      logger.error({ playerIndex, err }, "AI planning failed");
      plan = { meldsToLay: [], cardToDiscard: null, cardsToAddToMelds: [] };
    }

    // --- Everything below this line is UNCHANGED from the original ---

    const hadOpenedBeforeMelds = remi.hasPlayerOpened(playerIndex);

    // Validate melds before attempting to lay them (to avoid CARD_NOT_IN_HAND)
    if (plan.meldsToLay && plan.meldsToLay.length > 0) {
      logger.debug({ playerIndex }, "AI validating melds");
      const handBefore = remi.getPlayerHand(playerIndex).map((c) => c.id);
      let allMeldsValid = true;
      for (const meld of plan.meldsToLay) {
        const validation = remi.validateMelds(playerIndex, meld);
        const missing = meld.filter((c) => !handBefore.includes(c.id));

        if (
          !validation.validMelds ||
          validation.validMelds.length === 0 ||
          missing.length
        ) {
          logger.warn(
            {
              playerIndex,
              meldCards: meld
                .map((c) => `${c.suit}-${c.value}-${c.id}`)
                .join(","),
              handSizeBefore: handBefore.length,
              handIds: handBefore,
              validMeldCount: validation.validMelds?.length ?? -1,
              usingPool: !!this.pool,
            },
            "AI meld validation failed — skipping melds",
          );
          allMeldsValid = false;
          break;
        }
      }
      if (allMeldsValid) {
        const success = remi.layDownMelds(playerIndex, plan.meldsToLay);
        logger.debug({ playerIndex, success }, "AI layDownMelds result");

        if (!success) {
          logger.error({ playerIndex }, "AI layDownMelds returned false");
        } else {
          delta();
          await this.delay(AI_PACING.AFTER_MELDS_MS);
          const meldsData = plan.meldsToLay.map((meld) =>
            meld.map((c) => ({
              id: c.id,
              suit: c.suit,
              value: c.value,
              isFaceUp: c.isFaceUp,
            })),
          );
          this.notifyOpponentAction(
            playerIndex,
            "lay_melds",
            undefined,
            meldsData,
          );
          if (!hadOpenedBeforeMelds) {
            this.notifyOpponentAction(playerIndex, "open");
          }
        }
      } else {
        plan.meldsToLay = [];
        plan.cardsToAddToMelds = [];
      }
    }

    if (drawnCardId) {
      const planMelds = plan.meldsToLay ?? [];
      const planAdditions = plan.cardsToAddToMelds ?? [];
      const usedCardIds = new Set<string>([
        ...planMelds.flatMap((m) => m.map((c) => c.id)),
        ...planAdditions.map((a) => a.card.id),
      ]);

      if (!usedCardIds.has(drawnCardId)) {
        const drawnCard = remi
          .getPlayerHand(playerIndex)
          .find((c) => c.id === drawnCardId);

        if (drawnCard) {
          const drawnCardData = cardsToCardData([drawnCard])[0];
          const state = remi.getState();
          const hasOpened = remi.hasPlayerOpened(playerIndex);
          const isOpeningThisTurn = planMelds.length > 0;
          const legallyAllowedToLayOff = hasOpened || isOpeningThisTurn;

          let injected = false;

          if (legallyAllowedToLayOff) {
            for (
              let owner = 0;
              owner < state.numPlayers && !injected;
              owner++
            ) {
              const ownerMelds = remi.getPlayerMelds(owner);
              for (let mIdx = 0; mIdx < ownerMelds.length; mIdx++) {
                const meldData = cardsToCardData(ownerMelds[mIdx]);
                if (MeldValidator.canAddToMeld(drawnCardData, meldData)) {
                  plan.cardsToAddToMelds = [
                    ...(plan.cardsToAddToMelds ?? []),
                    { card: drawnCard, meldOwner: owner, meldIndex: mIdx },
                  ];
                  logger.warn(
                    {
                      playerIndex,
                      drawnCardId,
                      meldOwner: owner,
                      meldIndex: mIdx,
                    },
                    "AI plan missing discard-drawn card; injected into table meld",
                  );
                  injected = true;
                  break;
                }
              }
            }
            if (!injected) {
              logger.error(
                { playerIndex, drawnCardId },
                "AI drew from discard but no table meld accepts the card; turn will be skipped",
              );
            }
          } else {
            logger.error(
              { playerIndex, drawnCardId },
              "AI drew from discard but cannot lay off (not opened and not opening this turn)",
            );
          }
        }
      }
    }

    const count = (plan.cardsToAddToMelds ?? []).length;
    const details = JSON.stringify(
      (plan.cardsToAddToMelds ?? []).map((a) => ({
        card: `${a.card.suit}-${a.card.value}`,
        owner: a.meldOwner,
        meldIndex: a.meldIndex,
      })),
    );
    logger.debug({ playerIndex, count, details });

    for (const addition of plan.cardsToAddToMelds || []) {
      const currentMeld = remi.getPlayerMelds(addition.meldOwner)[
        addition.meldIndex
      ];
      if (!currentMeld) {
        logger.warn(
          {
            playerIndex,
            cardId: addition.card.id,
            meldOwner: addition.meldOwner,
            meldIndex: addition.meldIndex,
          },
          "AI addition target meld no longer exists; skipping",
        );
        continue;
      }
      const cardData = cardsToCardData([addition.card])[0];
      const meldData = cardsToCardData(currentMeld);
      if (!MeldValidator.canAddToMeld(cardData, meldData)) {
        logger.warn(
          {
            playerIndex,
            cardId: addition.card.id,
            meldOwner: addition.meldOwner,
            meldIndex: addition.meldIndex,
          },
          "AI addition no longer valid after previous addition; skipping",
        );
        continue;
      }
      const ok = remi.addCardToMeld(
        playerIndex,
        addition.card,
        addition.meldOwner,
        addition.meldIndex,
      );
      if (ok) {
        // The meld owner's public entry changed too when the bot attached to
        // someone else's meld; without it the owner's board lags to turn end.
        delta(addition.meldOwner !== playerIndex ? [addition.meldOwner] : []);
        await this.delay(AI_PACING.BETWEEN_ADDITIONS_MS);
      } else {
        logger.warn({
          playerIndex,
          cardId: addition.card.id,
          meldOwner: addition.meldOwner,
          meldIndex: addition.meldIndex,
        });
      }
    }

    // --- FORCE REFRESH HAND before discard phase ---
    let freshHand = remi.getPlayerHand(playerIndex);
    if (freshHand.length === 0) {
      logger.error({ playerIndex }, "AI no cards in hand");
      remi.forceNextTurn?.("ai_empty_hand");
      broadcast();
      return { roundOver: false };
    }

    // The plan must use the card taken from the discard pile — the engine will
    // not let us discard while it is unused, so a plan that ignores it cannot
    // finish the turn. The planner enforces this up front; this is the net for
    // anything that slips through (a stale worker result, a failover).
    if (drawnCardId && freshHand.some((c) => c.id === drawnCardId)) {
      const undone = remi.undoLastDrawFromDiscard(playerIndex);
      if (undone) {
        logger.warn(
          { playerIndex, drawnCardId },
          "AI recovery: discard-drawn card was unused — undoing the draw",
        );
        // Replacing the draw with a deck draw keeps the hand at its normal
        // size. Undoing alone would leave the bot a card short and quietly
        // shrink its hand every time this fired.
        const redrawn = remi.drawCard(playerIndex);
        if (!redrawn) {
          logger.error(
            { playerIndex },
            "AI recovery: deck draw failed after undoing the discard draw",
          );
          remi.forceNextTurn?.("ai_recovery_draw_failed");
          broadcast();
          return { roundOver: false };
        }
        freshHand = remi.getPlayerHand(playerIndex);
        if (freshHand.length === 0) {
          remi.forceNextTurn?.("ai_empty_hand_after_undo");
          broadcast();
          return { roundOver: false };
        }
      }
    }

    // Pick a discard that never strands the hand on only jokers (the server
    // rejects that with JOKER_LAST_CARD and the turn would be force-skipped).
    const cardToDiscard: Card | null = this.chooseDiscard(
      freshHand,
      plan.cardToDiscard,
    );

    if (!cardToDiscard) {
      logger.error({ playerIndex }, "AI no discardable card found");
      remi.forceNextTurn?.("no_discardable_card");
      broadcast();
      return { roundOver: false };
    }

    // --- Ensure we are in DISCARD phase ---
    const phase = remi.getPhase();
    if (phase !== "DISCARD") {
      logger.debug({ playerIndex, phase });
      const skipOk = remi.skipMeld?.(playerIndex) ?? false;
      if (!skipOk) remi.forceDiscardPhase?.(playerIndex);
      delta();
      await this.delay(AI_PACING.BEFORE_DISCARD_MS);
    }

    // --- DISCARD the server‑side card ---
    logger.debug({
      playerIndex,
      cardId: cardToDiscard.id,
      suit: cardToDiscard.suit,
      value: cardToDiscard.value,
    });

    let discardSuccess = remi.discardCard(playerIndex, cardToDiscard);
    if (discardSuccess) {
      this.notifyOpponentAction(playerIndex, "discard", {
        id: cardToDiscard.id,
        suit: cardToDiscard.suit,
        value: cardToDiscard.value,
        isFaceUp: cardToDiscard.isFaceUp,
      });

      // An opened player's joker discard forces one more (bonus) discard.
      // Perform it here, otherwise the turn is left pending and the emergency
      // recovery below would silently skip it.
      if (remi.hasPendingJokerBonus?.()) {
        const bonusCard = this.chooseDiscard(
          remi.getPlayerHand(playerIndex),
          null,
        );
        if (bonusCard) {
          discardSuccess = remi.discardCard(playerIndex, bonusCard);
          if (discardSuccess) {
            this.notifyOpponentAction(playerIndex, "discard", {
              id: bonusCard.id,
              suit: bonusCard.suit,
              value: bonusCard.value,
              isFaceUp: bonusCard.isFaceUp,
            });
          }
        }
      }
    }

    if (!discardSuccess) {
      logger.error({ playerIndex }, "AI discard failed");
      remi.forceNextTurn?.("discard_failed");
    }

    if (remi.checkGameOver()) {
      broadcast();
      const winner = (
        remi as { getRoundWinner?: () => string | undefined }
      ).getRoundWinner?.();
      logger.debug({ playerIndex, winner });
      return { roundOver: true, winner };
    }

    broadcast();
    return { roundOver: false };
  }
  /**
   * Choose a card to discard that will not strand the hand on only jokers.
   * Prefers the AI's planned card, then any regular card, then any legal card.
   * Returns null only when every candidate is illegal (never for a non-empty
   * hand, since discarding a joker is always permitted).
   */
  private chooseDiscard(hand: Card[], preferred: Card | null): Card | null {
    const isLegal = (c: Card): boolean =>
      !MoveValidator.wouldLeaveOnlyJokers(hand, c.id);
    const isJokerCard = (c: Card): boolean =>
      c.suit === "JOKER_RED" || c.suit === "JOKER_BLACK";

    if (preferred) {
      const match = hand.find((c) => c.id === preferred.id && isLegal(c));
      if (match) return match;
    }
    return (
      hand.find((c) => !isJokerCard(c) && isLegal(c)) ||
      hand.find((c) => isLegal(c)) ||
      null
    );
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
