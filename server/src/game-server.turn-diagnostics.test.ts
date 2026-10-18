// Diagnostics added to detect the "stuck turn / out of cards" class of bugs
// (see the Oct 6 incidents: KZKMHF, W63GLN).
import { GameServer } from "./game-server";
import logger from "./utils/logger";

jest.mock("./room-manager");
jest.mock("./models/ServerGameState");
jest.mock("./game/ServerAIManager", () => ({
  ServerAIManager: jest.fn().mockImplementation(() => ({
    initialize: jest.fn(),
    runTurn: jest.fn(),
    notifyOpponentAction: jest.fn(),
  })),
}));

function createMockIO() {
  return {
    on: jest.fn(),
    to: jest.fn().mockReturnThis(),
    emit: jest.fn(),
    sockets: { sockets: { get: jest.fn() } },
  };
}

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
  };
}

const fakeRoom = {
  shouldAIControlPlayer: () => false,
  getHumanConnectedPlayerCount: () => 1,
  players: [],
};

describe("GameServer turn-timeout diagnostics", () => {
  let gs: any;

  beforeEach(() => {
    jest.useFakeTimers();
    gs = new GameServer(createMockIO() as any, true);
    // Keep the test focused on the timeout logic.
    gs.broadcastGameState = jest.fn();
    gs.checkAndRunAITurn = jest.fn();
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  test("logs a diagnostic snapshot on turn timeout", () => {
    const warn = jest
      .spyOn(logger, "warn")
      .mockImplementation(() => undefined as any);
    gs.gameStates.set("R1", fakeGameState());
    gs.roomManager.getRoom = jest.fn().mockReturnValue(fakeRoom);

    gs.handleTurnTimeout("R1");

    const call = warn.mock.calls.find(
      (c: any[]) =>
        c[1] === "Turn timeout — forcing discard and advancing turn",
    );
    expect(call).toBeTruthy();
    expect(call![0]).toMatchObject({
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

  test("escalates to ERROR after repeated timeouts for the same player/round", () => {
    const error = jest
      .spyOn(logger, "error")
      .mockImplementation(() => undefined as any);
    gs.gameStates.set("R1", fakeGameState());
    gs.roomManager.getRoom = jest.fn().mockReturnValue(fakeRoom);

    gs.handleTurnTimeout("R1");
    gs.handleTurnTimeout("R1");
    gs.handleTurnTimeout("R1"); // threshold is 3

    const call = error.mock.calls.find(
      (c: any[]) =>
        typeof c[1] === "string" && c[1].includes("possible stuck game"),
    );
    expect(call).toBeTruthy();
    expect((call![0] as any).consecutiveTimeouts).toBe(3);
  });

  test("counter resets when the round changes", () => {
    const error = jest
      .spyOn(logger, "error")
      .mockImplementation(() => undefined as any);
    let round = 1;
    gs.gameStates.set("R1", fakeGameState({ getCurrentRound: () => round }));
    gs.roomManager.getRoom = jest.fn().mockReturnValue(fakeRoom);

    gs.handleTurnTimeout("R1");
    round = 2; // new round → counter resets
    gs.handleTurnTimeout("R1");
    round = 2;
    gs.handleTurnTimeout("R1");

    const stuckCalls = error.mock.calls.filter(
      (c: any[]) =>
        typeof c[1] === "string" && c[1].includes("possible stuck game"),
    );
    expect(stuckCalls).toHaveLength(0);
  });

  test("warns when a player is holding an empty hand mid-round", () => {
    const warn = jest
      .spyOn(logger, "warn")
      .mockImplementation(() => undefined as any);
    gs.gameStates.set(
      "R1",
      fakeGameState({ getHandSizes: () => ({ human1: 0, bot1: 4 }) }),
    );
    gs.roomManager.getRoom = jest.fn().mockReturnValue(fakeRoom);

    gs.handleTurnTimeout("R1");

    const call = warn.mock.calls.find(
      (c: any[]) => typeof c[1] === "string" && c[1].includes("empty hand"),
    );
    expect(call).toBeTruthy();
    expect((call![0] as any).emptyHands).toEqual(["human1"]);
  });

  test("reports state mutations since the previous timeout (progressing vs frozen)", () => {
    const warn = jest
      .spyOn(logger, "warn")
      .mockImplementation(() => undefined as any);
    let version = 7;
    gs.gameStates.set("R1", fakeGameState({ getVersion: () => version }));
    gs.roomManager.getRoom = jest.fn().mockReturnValue(fakeRoom);

    gs.handleTurnTimeout("R1"); // first timeout: no previous sample
    version = 10; // other activity (bots moved) happened in between
    gs.handleTurnTimeout("R1");

    const timeouts = warn.mock.calls.filter(
      (c: any[]) =>
        c[1] === "Turn timeout — forcing discard and advancing turn",
    );
    expect(
      (timeouts[0][0] as any).stateMutationsSinceLastTimeout,
    ).toBeUndefined();
    expect((timeouts[1][0] as any).stateMutationsSinceLastTimeout).toBe(3);
    expect((timeouts[1][0] as any).onlyForcedTimeoutsSinceLast).toBe(false);
  });

  test("flags a frozen table (only forced timeouts since the last)", () => {
    const warn = jest
      .spyOn(logger, "warn")
      .mockImplementation(() => undefined as any);
    // Version never moves: nothing mutates the game between timeouts.
    gs.gameStates.set("R1", fakeGameState({ getVersion: () => 7 }));
    gs.roomManager.getRoom = jest.fn().mockReturnValue(fakeRoom);

    gs.handleTurnTimeout("R1");
    gs.handleTurnTimeout("R1");

    const timeouts = warn.mock.calls.filter(
      (c: any[]) =>
        c[1] === "Turn timeout — forcing discard and advancing turn",
    );
    expect((timeouts[1][0] as any).stateMutationsSinceLastTimeout).toBe(0);
    expect((timeouts[1][0] as any).onlyForcedTimeoutsSinceLast).toBe(true);
  });

  describe("client move rejection logging", () => {
    test("throttles rejected-move warnings per socket", () => {
      const warn = jest
        .spyOn(logger, "warn")
        .mockImplementation(() => undefined as any);
      const socket = { id: "s1", data: { playerId: "p1" } } as any;

      gs.clientErrorThrottle.log(socket, {
        code: "NOT_YOUR_TURN",
        message: "Not your turn",
      });
      gs.clientErrorThrottle.log(socket, {
        code: "NOT_YOUR_TURN",
        message: "Not your turn",
      });
      const rejected = () =>
        warn.mock.calls.filter((c: any[]) => c[1] === "Client move rejected");
      expect(rejected()).toHaveLength(1);

      jest.advanceTimersByTime(5001);
      gs.clientErrorThrottle.log(socket, {
        code: "WRONG_PHASE",
        message: "Wrong phase",
      });
      expect(rejected()).toHaveLength(2);
    });

    test("logs rejected-move warnings for distinct sockets independently", () => {
      const warn = jest
        .spyOn(logger, "warn")
        .mockImplementation(() => undefined as any);
      gs.clientErrorThrottle.log({ id: "s1", data: {} } as any, { code: "X" });
      gs.clientErrorThrottle.log({ id: "s2", data: {} } as any, { code: "X" });
      expect(
        warn.mock.calls.filter((c: any[]) => c[1] === "Client move rejected"),
      ).toHaveLength(2);
    });
  });
});
