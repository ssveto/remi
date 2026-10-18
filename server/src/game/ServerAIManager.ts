// server/src/game/ServerAIManager.ts
import { IRemiGame } from "../../../shared/AI/interfaceRemi";
import { AIPlayer, AIDifficulty } from "../../../shared/AI/ai-player";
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

export class ServerAIManager {
  private aiPlayers = new Map<number, AIPlayer>();
  private config: ServerAIConfig;
  private actionHistory: Map<number, OpponentActionEntry[]> = new Map();

  constructor(
    config?: Partial<ServerAIConfig>,
    private pool?: AIWorkerPool,
  ) {
    this.config = {
      difficulty: config?.difficulty ?? AIDifficulty.EXPERT,
      thinkDelay: config?.thinkDelay ?? 0,
      randomness: config?.randomness ?? 0.05,
    };
  }

  /** Call when starting a game – creates AIs for all bot players */
  initialize(botIndices: number[]): void {
    this.aiPlayers.clear();
    this.actionHistory.clear();
    for (const idx of botIndices) {
      this.aiPlayers.set(idx, new AIPlayer(this.config));
      this.actionHistory.set(idx, []);
    }
  }

  /** Number of AI players currently registered (observability/diagnostics). */
  get aiPlayerCount(): number {
    return this.aiPlayers.size;
  }
  // Lazy getter: creates AI on demand for any player index (bot or human)
  private getOrCreateAI(playerIndex: number): AIPlayer {
    if (!this.aiPlayers.has(playerIndex)) {
      this.aiPlayers.set(playerIndex, new AIPlayer(this.config));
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

    // NEW: Record action for worker replay (skip self — one player doesn't model itself)
    const entry: OpponentActionEntry = { actorIndex, action };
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

  /** Run a single AI turn – returns a Promise that resolves when turn is complete */
  async runTurn(
    remi: IRemiGame,
    playerIndex: number,
    broadcast: () => void,
    broadcastDelta?: () => void,
  ): Promise<{ roundOver: boolean; winner?: string }> {
    logger.debug({ playerIndex }, "AI turn started");
    const ai = this.getOrCreateAI(playerIndex);
    if (!ai) throw new Error(`No AI for player ${playerIndex}`);

    // Intermediate steps use the lightweight delta when provided; the turn
    // ends (and force/round-over paths) still use the full broadcast.
    const delta = broadcastDelta ?? broadcast;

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
      await this.delay(this.config.thinkDelay);
      const discardPileBeforeDraw = remi.getDiscardPile();
      const topDiscardBeforeDraw =
        discardPileBeforeDraw[discardPileBeforeDraw.length - 1] || null;

      let drawFromDiscard: boolean;

      if (this.pool) {
        const snapshot = extractFullTurnTaskData(
          remi,
          playerIndex,
          this.config.difficulty,
          this.config.randomness,
          this.actionHistory.get(playerIndex),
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
          await this.delay(300);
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
        delta();
        await this.delay(200);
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

    if (drawnCardId && freshHand.some((c) => c.id === drawnCardId)) {
      const undone = remi.undoLastDrawFromDiscard(playerIndex);
      if (undone) {
        logger.warn(
          { playerIndex, drawnCardId },
          "AI recovery: discard-drawn card was unused — undoing draw",
        );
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
      await this.delay(100);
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
