// shared/AI/remi.prediction.test.ts
//
// Covers the "guess the round" prediction bet added to the single-player
// engine: windowing, auto-pass, reveal, and scoring/streak behaviour.
import { Remi } from "./remi";
import { GameEventType } from "./game-event";

describe("Remi prediction (guess the round)", () => {
  it("opens the bet window at the start of a round", () => {
    const remi = new Remi();
    remi.newGame(2);

    expect(remi.isPredictionEnabled()).toBe(true);
    expect(remi.isPredictionWindowOpen()).toBe(true);
    expect(remi.isPredictionRevealed()).toBe(false);
    expect(remi.hasPredicted(0)).toBe(false);
  });

  it("accepts one bet per player and rejects duplicates", () => {
    const remi = new Remi();
    remi.newGame(2);

    expect(remi.registerPrediction(0)).toBe(true);
    expect(remi.hasPredicted(0)).toBe(true);
    expect(remi.registerPrediction(0)).toBe(false);
  });

  it("is inert when the feature is disabled", () => {
    const remi = new Remi();
    remi.newGame(2, 0, { predictionEnabled: false });

    expect(remi.isPredictionEnabled()).toBe(false);
    expect(remi.isPredictionWindowOpen()).toBe(false);
    expect(remi.registerPrediction(0)).toBe(false);
  });

  it("auto-passes players who never bet and reveals after the first cycle", () => {
    const remi = new Remi();
    remi.newGame(2);

    const revealEvents: number[][] = [];
    remi.on(GameEventType.PREDICTION_REVEAL, (e) => {
      revealEvents.push(e.predictors);
    });

    expect(remi.registerPrediction(0)).toBe(true);

    remi.endTurn(); // player 0 done; window still open (turn 1 < 2)
    expect(remi.isPredictionWindowOpen()).toBe(true);
    expect(remi.hasPredicted(1)).toBe(false);

    remi.endTurn(); // player 1 done; window closes and bets reveal

    expect(remi.isPredictionWindowOpen()).toBe(false);
    expect(remi.isPredictionRevealed()).toBe(true);
    expect(remi.hasPredicted(1)).toBe(true); // auto-passed
    expect(revealEvents).toEqual([[0]]);
    expect(remi.registerPrediction(1)).toBe(false); // closed
  });

  it("rewards a correct bet and penalises a wrong one", () => {
    const remi = new Remi();
    remi.newGame(2);
    remi.registerPrediction(0);
    remi.endTurn();
    remi.endTurn(); // reveal

    const scores = [-40, 30];
    remi.applyPredictionScoring(0, scores);

    expect(scores[0]).toBe(-45); // -40 - 5 stake
    expect(scores[1]).toBe(30); // player 1 didn't bet
    expect(remi.getPredictionStreak(0)).toBe(1);
  });

  it("escalates the stake with the streak and resets it on a miss", () => {
    const remi = new Remi();
    remi.newGame(2);
    remi.registerPrediction(0);
    remi.endTurn();
    remi.endTurn();
    remi.applyPredictionScoring(0, [-40, 30]); // streak -> 1

    // Round 2: streaks persist across newGame.
    remi.newGame(2);
    expect(remi.getPredictionStreak(0)).toBe(1);
    expect(remi.isPredictionWindowOpen()).toBe(true);

    remi.registerPrediction(0);
    remi.endTurn();
    remi.endTurn();

    const scores = [-40, 10];
    remi.applyPredictionScoring(1, scores); // player 0 bet but lost

    expect(scores[0]).toBe(-33); // -40 + 7 stake (streak 1)
    expect(remi.getPredictionStreak(0)).toBe(0); // reset
  });
});
