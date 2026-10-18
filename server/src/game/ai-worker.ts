import { parentPort } from "node:worker_threads";
import { AIPlayer } from "../../../shared/AI/ai-player";
import type { AITaskData, AIWorkerResult } from "./ai-task-data";
import { WorkerGameState } from "./ai-task-data";
import { Card } from "../../../shared/index";

if (!parentPort) {
  throw new Error("ai-worker.ts must be run as a worker thread");
}

process.on("uncaughtException", (err) => {
  console.error("AI Worker uncaughtException:", err);
  try {
    parentPort?.postMessage({ error: true, message: err.message });
  } catch {}
  process.exit(1); // die cleanly so pool respawns
});
process.on("unhandledRejection", (reason) => {
  console.error("AI Worker unhandledRejection:", reason);
  process.exit(1);
});

parentPort.on("message", async (task: AITaskData) => {
  const startTime = performance.now();

  const reply = (payload: Record<string, unknown>) => {
    const computeTimeMs = Number((performance.now() - startTime).toFixed(2));
    parentPort!.postMessage({ taskId: task.taskId, computeTimeMs, ...payload });
  };

  try {
    const game = new WorkerGameState(task);
    const ai = new AIPlayer({
      difficulty: task.difficulty,
      thinkDelay: 0,
      randomness: task.randomness,
    });

    if (task.opponentActionHistory) {
      for (const entry of task.opponentActionHistory) {
        const card = entry.card
          ? new Card(
              entry.card.suit,
              entry.card.value,
              entry.card.isFaceUp,
              entry.card.id,
            )
          : undefined;
        const melds = entry.melds
          ? entry.melds.map((m) =>
              m.map((c) => new Card(c.suit, c.value, c.isFaceUp, c.id)),
            )
          : undefined;
        ai.updateOpponentModel(entry.actorIndex, entry.action, card, melds);
      }
    }

    if (task.type === "draw") {
      const shouldDraw = await ai.shouldDrawFromDiscard(game, task.playerIndex);
      reply({ action: shouldDraw ? "drawDiscard" : "drawDeck" });
      return;
    }

    if (task.type === "fullTurn") {
      const drawFromDiscard = await ai.shouldDrawFromDiscard(
        game,
        task.playerIndex,
      );

      // Simulate the draw so meld planning sees the post-draw hand
      if (drawFromDiscard) {
        const discardPile = task.discardPile;
        const topCard = discardPile[discardPile.length - 1];
        if (topCard) {
          task.hands[task.playerIndex] = [
            ...task.hands[task.playerIndex],
            topCard,
          ];
          task.discardPile = discardPile.slice(0, -1);
        }
      } else if (task.deckTopCard) {
        task.hands[task.playerIndex] = [
          ...task.hands[task.playerIndex],
          task.deckTopCard,
        ];
      }
      task.drawPileSize--;

      // Run meld planning on the simulated post-draw state
      const postDrawGame = new WorkerGameState(task);
      const meldAI = new AIPlayer({
        difficulty: task.difficulty,
        thinkDelay: 0,
        randomness: task.randomness,
      });
      if (task.opponentActionHistory) {
        for (const entry of task.opponentActionHistory) {
          const card = entry.card
            ? new Card(
                entry.card.suit,
                entry.card.value,
                entry.card.isFaceUp,
                entry.card.id,
              )
            : undefined;
          const melds = entry.melds
            ? entry.melds.map((m) =>
                m.map((c) => new Card(c.suit, c.value, c.isFaceUp, c.id)),
              )
            : undefined;
          meldAI.updateOpponentModel(
            entry.actorIndex,
            entry.action,
            card,
            melds,
          );
        }
      }
      const plan = await meldAI.planMeldAndDiscard(
        postDrawGame,
        task.playerIndex,
      );

      reply({
        drawFromDiscard,
        meldsToLay: (plan.meldsToLay || []).map((meld) =>
          meld.map((card) => card.toCardData()),
        ),
        cardToDiscard: plan.cardToDiscard
          ? plan.cardToDiscard.toCardData()
          : null,
        cardsToAddToMelds: (plan.cardsToAddToMelds ?? []).map((a) => ({
          card: a.card.toCardData(),
          meldOwner: a.meldOwner,
          meldIndex: a.meldIndex,
        })),
      });
      return;
    }

    const plan = await ai.planMeldAndDiscard(game, task.playerIndex);
    reply({
      meldsToLay: (plan.meldsToLay || []).map((meld) =>
        meld.map((card) => card.toCardData()),
      ),
      cardToDiscard: plan.cardToDiscard
        ? plan.cardToDiscard.toCardData()
        : null,
      cardsToAddToMelds: (plan.cardsToAddToMelds ?? []).map((a) => ({
        card: a.card.toCardData(),
        meldOwner: a.meldOwner,
        meldIndex: a.meldIndex,
      })),
    });
  } catch (err) {
    console.error("AI Worker Error Details:", err);
    reply({
      error: true,
      message: err instanceof Error ? err.message : String(err),
    });
  }
});
