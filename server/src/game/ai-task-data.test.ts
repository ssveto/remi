// server/src/game/ai-task-data.test.ts
//
// The snapshot handed to the worker has to describe the same game the
// in-process engine sees. It used to send `[]` for opponents' hands, so the
// worker's average-hand-size estimate read mostly zeros and every online bot
// believed the round was in its final phase from the opening deal.
import { describe, expect, it } from "@jest/globals";
import { Remi } from "../../../shared/AI/remi";
import { AIDifficulty } from "../../../shared/AI/ai-player";
import { extractFullTurnTaskData, WorkerGameState } from "./ai-task-data";

function freshGame(numPlayers = 4): Remi {
  const remi = new Remi();
  remi.newGame(numPlayers);
  return remi;
}

describe("extractFullTurnTaskData", () => {
  it("reports real hand sizes, not the withheld hand arrays", () => {
    const remi = freshGame(4);
    const inProcess = remi.getState().handSizes;

    const task = extractFullTurnTaskData(
      remi,
      1,
      AIDifficulty.EXPERT,
      0.02,
      undefined,
      { roomId: "R1" },
    );
    const workerState = new WorkerGameState(task).getState();

    expect(task.handSizes).toEqual(inProcess);
    // The acting player's hand is visible; the others are withheld as arrays…
    expect(task.hands[1]).toHaveLength(inProcess[1]);
    expect(task.hands[0]).toHaveLength(0);
    // …but their sizes are not.
    expect(workerState.handSizes).toEqual(inProcess);
  });

  it("gives the worker the same phase the in-process engine would infer", () => {
    const remi = freshGame(4);
    remi.endTurn(); // move off the dealer

    const inProcessState = remi.getState();
    const workerState = new WorkerGameState(
      extractFullTurnTaskData(remi, 1, AIDifficulty.EXPERT, 0.02),
    ).getState();

    const average = (sizes: number[]) =>
      sizes.reduce((a, b) => a + b, 0) / sizes.length;

    // Early/mid/late is decided by the average hand size, so equal averages
    // mean equal phase estimates.
    expect(average(workerState.handSizes)).toBe(
      average(inProcessState.handSizes),
    );
  });

  it("carries the room, seed and action cursor for per-seat reuse", () => {
    const task = extractFullTurnTaskData(
      freshGame(2),
      0,
      AIDifficulty.HARD,
      0.08,
      [],
      { roomId: "ROOM9", randomSeed: 4242, opponentActionSeq: 7 },
    );

    expect(task.roomId).toBe("ROOM9");
    expect(task.randomSeed).toBe(4242);
    expect(task.opponentActionSeq).toBe(7);
  });
});
