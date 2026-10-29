// Turn progression: AI takeover, turn-timer arming and forced-discard timeouts.
// (moved from game-server.turn-timer / game-server.turn-diagnostics)
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import logger from "../../utils/logger";
import { TimerRegistry } from "../turn/timer-registry";
import { TurnDiagnostics } from "../turn/turn-diagnostics";
import { TurnController } from "./turn-controller";
import { GAME_CONFIG } from "../../../../shared";
import {
  createMockGameState,
  createMockRoomManager,
} from "../../test-support/game-server-harness";

function makeController(overrides: Record<string, unknown> = {}) {
  const gameStates = new Map<string, never>();
  const roomManager = createMockRoomManager();
  const timers = new TimerRegistry();
  const turnDiagnostics = new TurnDiagnostics();
  const deps = {
    gameStates,
    roomManager: roomManager as never,
    timers,
    turnDiagnostics,
    runAITurn: jest.fn(),
    broadcastGameState: jest.fn(),
    publishTurnDeadline: jest.fn(),
    handleRoundEnd: jest.fn(),
    ...overrides,
  };
  const controller = new TurnController(deps as never);
  return {
    controller,
    gameStates,
    roomManager,
    timers,
    turnDiagnostics,
    runAITurn: deps.runAITurn,
    broadcastGameState: deps.broadcastGameState,
    publishTurnDeadline: deps.publishTurnDeadline,
    handleRoundEnd: deps.handleRoundEnd,
  };
}

function fakeRoom(overrides: Record<string, unknown> = {}) {
  return {
    getHumanConnectedPlayerCount: () => 1,
    getPlayer: () => ({ id: "human1", isBot: false }),
    shouldAIControlPlayer: () => false,
    players: [],
    ...overrides,
  };
}

describe("TurnController.armTurnTimer", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const KEY = "turn_timeout_ROOM1";

  /** Minimal game state for the timer tests, with the deadline accessors. */
  function stateAt(currentPlayerIndexValue: number, playerOrderIds: string[]) {
    return {
      playerOrderIds,
      currentPlayerIndexValue,
      setTurnDeadline: jest.fn(),
      getTurnDeadline: jest.fn().mockReturnValue(null),
    };
  }

  it("clears a stale human timer when the turn passes to a bot", () => {
    const h = makeController();
    h.timers.timers.set(
      KEY,
      setTimeout(() => {}, 60_000),
    );
    expect(h.timers.timers.has(KEY)).toBe(true);

    const gameState = stateAt(1, ["human1", "bot1"]);
    h.gameStates.set("ROOM1", gameState as never);
    h.roomManager.getRoom.mockReturnValue(
      fakeRoom({ getPlayer: () => ({ id: "bot1", isBot: true }) }),
    );

    h.controller.armTurnTimer("ROOM1");

    expect(h.timers.timers.has(KEY)).toBe(false);
    // The countdown is cleared with the timer.
    expect(gameState.setTurnDeadline).toHaveBeenCalledWith(null);
  });

  it("clears the stale timer when no humans are connected", () => {
    const h = makeController();
    h.timers.timers.set(
      KEY,
      setTimeout(() => {}, 60_000),
    );

    const gameState = stateAt(0, ["human1"]);
    h.gameStates.set("ROOM1", gameState as never);
    h.roomManager.getRoom.mockReturnValue(
      fakeRoom({ getHumanConnectedPlayerCount: () => 0 }),
    );

    h.controller.armTurnTimer("ROOM1");

    expect(h.timers.timers.has(KEY)).toBe(false);
    expect(gameState.setTurnDeadline).toHaveBeenCalledWith(null);
  });

  it("arms a fresh timer for a human-controlled turn and publishes the deadline", () => {
    const h = makeController();
    const gameState = stateAt(0, ["human1", "bot1"]);
    h.gameStates.set("ROOM1", gameState as never);
    h.roomManager.getRoom.mockReturnValue(fakeRoom());

    h.controller.armTurnTimer("ROOM1");

    expect(h.timers.timers.has(KEY)).toBe(true);

    // The client renders this: it must match the timer that was armed.
    expect(gameState.setTurnDeadline).toHaveBeenCalledWith(expect.any(Number));
    const deadline = gameState.setTurnDeadline.mock.calls[0][0] as number;
    const remaining = deadline - Date.now();
    expect(remaining).toBeGreaterThan(GAME_CONFIG.TURN_TIMEOUT - 1000);
    expect(remaining).toBeLessThanOrEqual(GAME_CONFIG.TURN_TIMEOUT);
  });

  it("does not arm a timer for an AI-controlled human seat", () => {
    const h = makeController();
    h.timers.timers.set(
      KEY,
      setTimeout(() => {}, 60_000),
    );

    const gameState = stateAt(0, ["human1"]);
    h.gameStates.set("ROOM1", gameState as never);
    h.roomManager.getRoom.mockReturnValue(
      fakeRoom({ shouldAIControlPlayer: () => true }),
    );

    h.controller.armTurnTimer("ROOM1");

    expect(h.timers.timers.has(KEY)).toBe(false);
    expect(gameState.setTurnDeadline).toHaveBeenCalledWith(null);
  });
});

describe("TurnController.touchTurnTimer", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const KEY = "turn_timeout_ROOM1";

  function stateAt(
    currentPlayerIndexValue: number,
    playerOrderIds: string[],
    roundOver = false,
  ) {
    return {
      playerOrderIds,
      currentPlayerIndexValue,
      isRoundOver: () => ({ roundOver }),
      setTurnDeadline: jest.fn(),
      getTurnDeadline: jest.fn().mockReturnValue(null),
    };
  }

  it("restarts the clock when the current player acts mid-turn", () => {
    const h = makeController();
    const gameState = stateAt(0, ["human1", "bot1"]);
    h.gameStates.set("ROOM1", gameState as never);
    h.roomManager.getRoom.mockReturnValue(fakeRoom());

    h.controller.touchTurnTimer("ROOM1", "human1");

    // The timeout is rescheduled, not merely re-published: a stale timer would
    // still fire on the original deadline.
    expect(h.timers.timers.has(KEY)).toBe(true);
    const deadline = gameState.setTurnDeadline.mock.calls[0][0] as number;
    const remaining = deadline - Date.now();
    expect(remaining).toBeGreaterThan(GAME_CONFIG.TURN_TIMEOUT - 1000);
    expect(remaining).toBeLessThanOrEqual(GAME_CONFIG.TURN_TIMEOUT);
    // The client's countdown is told about the new deadline.
    expect(h.publishTurnDeadline).toHaveBeenCalledWith("ROOM1");
  });

  it("keeps extending the clock as long as the player keeps acting", () => {
    const h = makeController();
    const gameState = stateAt(0, ["human1", "bot1"]);
    h.gameStates.set("ROOM1", gameState as never);
    h.roomManager.getRoom.mockReturnValue(fakeRoom());
    const timeout = jest.spyOn(h.controller, "handleTurnTimeout");

    h.controller.armTurnTimer("ROOM1");

    // The player keeps acting at intervals well inside the timeout, for far
    // longer than one turn's worth of time. The timeout must never fire.
    for (
      let elapsed = 0;
      elapsed < GAME_CONFIG.TURN_TIMEOUT * 5;
      elapsed += Math.floor(GAME_CONFIG.TURN_TIMEOUT / 4)
    ) {
      jest.advanceTimersByTime(Math.floor(GAME_CONFIG.TURN_TIMEOUT / 4));
      h.controller.touchTurnTimer("ROOM1", "human1");
    }

    expect(timeout).not.toHaveBeenCalled();
  });

  it("does not touch another player's clock", () => {
    const h = makeController();
    const gameState = stateAt(0, ["human1", "human2"]);
    h.gameStates.set("ROOM1", gameState as never);
    h.roomManager.getRoom.mockReturnValue(fakeRoom());

    h.controller.touchTurnTimer("ROOM1", "human2");

    expect(gameState.setTurnDeadline).not.toHaveBeenCalled();
    expect(h.publishTurnDeadline).not.toHaveBeenCalled();
  });

  it("does nothing when the seat is AI-controlled or the round is over", () => {
    const ai = makeController();
    ai.gameStates.set("ROOM1", stateAt(0, ["human1"]) as never);
    ai.roomManager.getRoom.mockReturnValue(
      fakeRoom({ shouldAIControlPlayer: () => true }),
    );
    ai.controller.touchTurnTimer("ROOM1", "human1");
    expect(ai.publishTurnDeadline).not.toHaveBeenCalled();

    const finished = makeController();
    const gameState = stateAt(0, ["human1"], true);
    finished.gameStates.set("ROOM1", gameState as never);
    finished.roomManager.getRoom.mockReturnValue(fakeRoom());
    finished.controller.touchTurnTimer("ROOM1", "human1");
    expect(gameState.setTurnDeadline).not.toHaveBeenCalled();
  });
});

describe("TurnController.handleTurnTimeout diagnostics", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  function setup(gameStateOverrides: Record<string, unknown> = {}) {
    const h = makeController();
    const gameState = createMockGameState({
      isRoundOver: () => ({ roundOver: false }),
      ...gameStateOverrides,
    });
    h.gameStates.set("R1", gameState as never);
    h.roomManager.getRoom.mockReturnValue(fakeRoom());
    return { ...h, gameState };
  }

  it("logs a diagnostic snapshot on turn timeout", () => {
    const warn = jest
      .spyOn(logger, "warn")
      .mockImplementation(() => undefined as never);
    const h = setup();

    h.controller.handleTurnTimeout("R1");

    const call = warn.mock.calls.find(
      (c) => c[1] === "Turn timeout — forcing discard and advancing turn",
    );
    expect(call).toBeTruthy();
    expect(call![0]).toMatchObject({
      roomId: "R1",
      playerId: "socket-1",
      round: 1,
      phase: "DRAW",
      version: 1,
      handSizes: { "socket-1": 5, "socket-2": 4 },
      opened: [],
      consecutiveTimeouts: 1,
    });
  });

  it("escalates to ERROR after repeated timeouts for the same player/round", () => {
    const error = jest
      .spyOn(logger, "error")
      .mockImplementation(() => undefined as never);
    const h = setup();

    h.controller.handleTurnTimeout("R1");
    h.controller.handleTurnTimeout("R1");
    h.controller.handleTurnTimeout("R1"); // threshold is 3

    const call = error.mock.calls.find(
      (c) => typeof c[1] === "string" && c[1].includes("possible stuck game"),
    );
    expect(call).toBeTruthy();
    expect(
      (call![0] as { consecutiveTimeouts: number }).consecutiveTimeouts,
    ).toBe(3);
  });

  it("counter resets when the round changes", () => {
    const error = jest
      .spyOn(logger, "error")
      .mockImplementation(() => undefined as never);
    let round = 1;
    const h = setup({ getCurrentRound: () => round });

    h.controller.handleTurnTimeout("R1");
    round = 2;
    h.controller.handleTurnTimeout("R1");
    round = 2;
    h.controller.handleTurnTimeout("R1");

    const stuckCalls = error.mock.calls.filter(
      (c) => typeof c[1] === "string" && c[1].includes("possible stuck game"),
    );
    expect(stuckCalls).toHaveLength(0);
  });

  it("warns when a player is holding an empty hand mid-round", () => {
    const warn = jest
      .spyOn(logger, "warn")
      .mockImplementation(() => undefined as never);
    const h = setup({ getHandSizes: () => ({ human1: 0, bot1: 4 }) });

    h.controller.handleTurnTimeout("R1");

    const call = warn.mock.calls.find(
      (c) => typeof c[1] === "string" && c[1].includes("empty hand"),
    );
    expect(call).toBeTruthy();
    expect((call![0] as { emptyHands: string[] }).emptyHands).toEqual([
      "human1",
    ]);
  });

  it("reports state mutations since the previous timeout (progressing vs frozen)", () => {
    const warn = jest
      .spyOn(logger, "warn")
      .mockImplementation(() => undefined as never);
    let version = 7;
    const h = setup({ getVersion: () => version });

    h.controller.handleTurnTimeout("R1"); // first timeout: no previous sample
    version = 10; // other activity (bots moved) happened in between
    h.controller.handleTurnTimeout("R1");

    const timeouts = warn.mock.calls.filter(
      (c) => c[1] === "Turn timeout — forcing discard and advancing turn",
    );
    expect(
      (timeouts[0][0] as { stateMutationsSinceLastTimeout?: number })
        .stateMutationsSinceLastTimeout,
    ).toBeUndefined();
    expect(
      (timeouts[1][0] as { stateMutationsSinceLastTimeout?: number })
        .stateMutationsSinceLastTimeout,
    ).toBe(3);
    expect(
      (timeouts[1][0] as { onlyForcedTimeoutsSinceLast?: boolean })
        .onlyForcedTimeoutsSinceLast,
    ).toBe(false);
  });

  it("flags a frozen table (only forced timeouts since the last)", () => {
    const warn = jest
      .spyOn(logger, "warn")
      .mockImplementation(() => undefined as never);
    const h = setup({ getVersion: () => 7 });

    h.controller.handleTurnTimeout("R1");
    h.controller.handleTurnTimeout("R1");

    const timeouts = warn.mock.calls.filter(
      (c) => c[1] === "Turn timeout — forcing discard and advancing turn",
    );
    expect(
      (timeouts[1][0] as { stateMutationsSinceLastTimeout?: number })
        .stateMutationsSinceLastTimeout,
    ).toBe(0);
    expect(
      (timeouts[1][0] as { onlyForcedTimeoutsSinceLast?: boolean })
        .onlyForcedTimeoutsSinceLast,
    ).toBe(true);
  });

  it("broadcasts before ending the round when the timeout ends it", () => {
    jest.spyOn(logger, "warn").mockImplementation(() => undefined as never);
    const h = setup({
      forceDiscardForTimeout: jest.fn().mockReturnValue({
        success: true,
        roundOver: true,
        winner: "socket-1",
      }),
    });
    const calls: string[] = [];
    (h.broadcastGameState as jest.Mock).mockImplementation(() =>
      calls.push("broadcast"),
    );
    (h.handleRoundEnd as jest.Mock).mockImplementation(() =>
      calls.push("round"),
    );

    h.controller.handleTurnTimeout("R1");

    expect(calls).toEqual(["broadcast", "round"]);
    expect(h.handleRoundEnd).toHaveBeenCalledWith(
      "R1",
      "socket-1",
      false,
      false,
    );
    expect(h.runAITurn).not.toHaveBeenCalled();
  });

  it("hands an AI-controlled seat to the AI instead of forcing a discard", () => {
    const h = makeController();
    const gameState = createMockGameState({
      isRoundOver: () => ({ roundOver: false }),
    }) as any;
    h.gameStates.set("R1", gameState as never);
    h.roomManager.getRoom.mockReturnValue(
      fakeRoom({ shouldAIControlPlayer: () => true }),
    );

    h.controller.handleTurnTimeout("R1");

    expect(h.runAITurn).toHaveBeenCalledWith("R1");
    expect(gameState.forceDiscardForTimeout).not.toHaveBeenCalled();
  });
});

describe("TurnController.checkAndRunAITurn", () => {
  it("runs an AI turn when the active seat is AI-controlled", () => {
    const h = makeController();
    h.gameStates.set("R1", {
      playerOrderIds: ["p1"],
      currentPlayerIndexValue: 0,
    } as never);
    h.roomManager.getRoom.mockReturnValue(
      fakeRoom({ shouldAIControlPlayer: () => true }),
    );

    h.controller.checkAndRunAITurn("R1");

    expect(h.runAITurn).toHaveBeenCalledWith("R1");
  });

  it("does nothing when no humans are connected", () => {
    jest.spyOn(logger, "info").mockImplementation(() => undefined as never);
    const h = makeController();
    h.gameStates.set("R1", {
      playerOrderIds: ["p1"],
      currentPlayerIndexValue: 0,
    } as never);
    h.roomManager.getRoom.mockReturnValue(
      fakeRoom({ getHumanConnectedPlayerCount: () => 0 }),
    );

    h.controller.checkAndRunAITurn("R1");

    expect(h.runAITurn).not.toHaveBeenCalled();
  });

  it("does nothing when the seat belongs to a human", () => {
    const h = makeController();
    h.gameStates.set("R1", {
      playerOrderIds: ["p1"],
      currentPlayerIndexValue: 0,
    } as never);
    h.roomManager.getRoom.mockReturnValue(fakeRoom());

    h.controller.checkAndRunAITurn("R1");

    expect(h.runAITurn).not.toHaveBeenCalled();
  });
});
