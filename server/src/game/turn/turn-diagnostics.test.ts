import { afterEach, describe, expect, it, jest } from "@jest/globals";
import logger from "../../utils/logger";
import { TurnDiagnostics } from "./turn-diagnostics";

function fakeGameState(overrides: Record<string, unknown> = {}) {
  return {
    playerOrderIds: ["human1", "bot1"],
    currentPlayerIndexValue: 0,
    isRoundOver: () => ({ roundOver: false }),
    getCurrentRound: () => 1,
    getHandSizes: () => ({ human1: 5, bot1: 4 }),
    getOpenedPlayerIds: () => ["human1"],
    getVersion: () => 7,
    currentPhase: "DRAW",
    forceDiscardForTimeout: jest
      .fn()
      .mockReturnValue({ success: true, roundOver: false }),
    ...overrides,
  } as never;
}

describe("TurnDiagnostics", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("builds the diagnostic snapshot", () => {
    const diagnostics = new TurnDiagnostics();

    const snapshot = diagnostics.noteTimeout("R1", "human1", fakeGameState());

    expect(snapshot).toMatchObject({
      roomId: "R1",
      playerId: "human1",
      round: 1,
      phase: "DRAW",
      version: 7,
      handSizes: { human1: 5, bot1: 4 },
      opened: ["human1"],
      consecutiveTimeouts: 1,
    });
  });

  it("counts consecutive timeouts for the same player and round", () => {
    const diagnostics = new TurnDiagnostics();
    const state = fakeGameState();

    diagnostics.noteTimeout("R1", "human1", state);
    diagnostics.noteTimeout("R1", "human1", state);
    const third = diagnostics.noteTimeout("R1", "human1", state);

    expect(third.consecutiveTimeouts).toBe(3);
  });

  it("resets the counter when the round changes", () => {
    const diagnostics = new TurnDiagnostics();
    diagnostics.noteTimeout("R1", "human1", fakeGameState());

    const nextRound = diagnostics.noteTimeout(
      "R1",
      "human1",
      fakeGameState({ getCurrentRound: () => 2 }),
    );

    expect(nextRound.consecutiveTimeouts).toBe(1);
  });

  it("resets the counter when a different player times out", () => {
    const diagnostics = new TurnDiagnostics();
    diagnostics.noteTimeout("R1", "human1", fakeGameState());

    const other = diagnostics.noteTimeout("R1", "bot1", fakeGameState());

    expect(other.consecutiveTimeouts).toBe(1);
  });

  it("reports state mutations since the previous timeout", () => {
    const diagnostics = new TurnDiagnostics();
    let version = 7;
    diagnostics.noteTimeout(
      "R1",
      "human1",
      fakeGameState({ getVersion: () => version }),
    );

    version = 10;
    const second = diagnostics.noteTimeout(
      "R1",
      "human1",
      fakeGameState({ getVersion: () => version }),
    );

    expect(second.stateMutationsSinceLastTimeout).toBe(3);
    expect(second.onlyForcedTimeoutsSinceLast).toBe(false);
  });

  it("flags a frozen table when nothing mutated between timeouts", () => {
    const diagnostics = new TurnDiagnostics();
    diagnostics.noteTimeout("R1", "human1", fakeGameState());

    const second = diagnostics.noteTimeout("R1", "human1", fakeGameState());

    expect(second.stateMutationsSinceLastTimeout).toBe(0);
    expect(second.onlyForcedTimeoutsSinceLast).toBe(true);
  });

  it("warns when a player is holding an empty hand mid-round", () => {
    const warn = jest
      .spyOn(logger, "warn")
      .mockImplementation(() => undefined as never);
    const diagnostics = new TurnDiagnostics();

    diagnostics.noteTimeout(
      "R1",
      "human1",
      fakeGameState({ getHandSizes: () => ({ human1: 0, bot1: 4 }) }),
    );

    const call = warn.mock.calls.find(
      (c) => typeof c[1] === "string" && c[1].includes("empty hand"),
    );
    expect(call).toBeTruthy();
    expect((call![0] as { emptyHands: string[] }).emptyHands).toEqual([
      "human1",
    ]);
  });

  it("forgets a room on delete and everything on clear", () => {
    const diagnostics = new TurnDiagnostics();
    diagnostics.noteTimeout("R1", "human1", fakeGameState());
    diagnostics.delete("R1");
    // After deletion the counter restarts.
    const afterDelete = diagnostics.noteTimeout(
      "R1",
      "human1",
      fakeGameState(),
    );
    expect(afterDelete.consecutiveTimeouts).toBe(1);

    diagnostics.clear();
    const afterClear = diagnostics.noteTimeout("R1", "human1", fakeGameState());
    expect(afterClear.consecutiveTimeouts).toBe(1);
  });
});
