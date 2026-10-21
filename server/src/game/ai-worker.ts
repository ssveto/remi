import { parentPort } from "node:worker_threads";
import { SeatCache } from "./ai-seat-cache";
import type { AITaskData, AIWorkerResult } from "./ai-task-data";
import { WorkerGameState } from "./ai-task-data";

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

/** Persistent per-seat bots; see ai-seat-cache.ts for why. */
const seats = new SeatCache();

parentPort.on("message", async (task: AITaskData) => {
  const startTime = performance.now();

  const reply = (payload: Record<string, unknown>) => {
    const computeTimeMs = Number((performance.now() - startTime).toFixed(2));
    parentPort!.postMessage({ taskId: task.taskId, computeTimeMs, ...payload });
  };

  try {
    const seat = seats.seatFor(task);
    seats.applyNewActions(seat, task);

    const game = new WorkerGameState(task);

    if (task.type === "draw") {
      const shouldDraw = await seat.ai.shouldDrawFromDiscard(
        game,
        task.playerIndex,
      );
      reply({ action: shouldDraw ? "drawDiscard" : "drawDeck" });
      return;
    }

    if (task.type === "fullTurn") {
      const drawFromDiscard = await seat.ai.shouldDrawFromDiscard(
        game,
        task.playerIndex,
      );

      // Simulate the draw so meld planning sees the post-draw hand. Same
      // instance as above, so the solve it just did for the draw decision is
      // still warm in its cache.
      if (drawFromDiscard) {
        const discardPile = task.discardPile;
        const topCard = discardPile[discardPile.length - 1];
        if (topCard) {
          task.hands[task.playerIndex] = [
            ...task.hands[task.playerIndex],
            topCard,
          ];
          task.discardPile = discardPile.slice(0, -1);
          task.handSizes = task.handSizes.map((size, index) =>
            index === task.playerIndex ? size + 1 : size,
          );
        }
        // The discard pile shrinks; the draw pile does not.
      } else if (task.deckTopCard) {
        task.hands[task.playerIndex] = [
          ...task.hands[task.playerIndex],
          task.deckTopCard,
        ];
        task.handSizes = task.handSizes.map((size, index) =>
          index === task.playerIndex ? size + 1 : size,
        );
        task.drawPileSize--;
      }

      const postDrawGame = new WorkerGameState(task);
      const plan = await seat.ai.planMeldAndDiscard(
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

    const plan = await seat.ai.planMeldAndDiscard(game, task.playerIndex);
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
