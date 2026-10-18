// Regression: armTurnTimer must clear a stale turn timer before its early
// returns (bots / AI-controlled players), otherwise a timer armed for a
// previous human turn keeps firing on the wrong player.
import { GameServer } from "./game-server";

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

describe("GameServer.armTurnTimer", () => {
  let gs: any;

  beforeEach(() => {
    jest.useFakeTimers();
    gs = new GameServer(createMockIO() as any, true);
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  const KEY = "turn_timeout_ROOM1";

  test("clears a stale human timer when the turn passes to a bot", () => {
    // A timer from the previous (human) turn is still armed.
    gs.activeTimers.set(
      KEY,
      setTimeout(() => {}, 60_000),
    );
    expect(gs.activeTimers.has(KEY)).toBe(true);

    gs.gameStates.set("ROOM1", {
      playerOrderIds: ["human1", "bot1"],
      currentPlayerIndexValue: 1, // bot's turn
    });
    gs.roomManager.getRoom = jest.fn().mockReturnValue({
      getHumanConnectedPlayerCount: () => 1,
      getPlayer: () => ({ id: "bot1", isBot: true }),
      shouldAIControlPlayer: () => false,
    });

    gs.armTurnTimer("ROOM1");

    expect(gs.activeTimers.has(KEY)).toBe(false);
  });

  test("clears the stale timer when no humans are connected", () => {
    gs.activeTimers.set(
      KEY,
      setTimeout(() => {}, 60_000),
    );

    gs.gameStates.set("ROOM1", {
      playerOrderIds: ["human1"],
      currentPlayerIndexValue: 0,
    });
    gs.roomManager.getRoom = jest.fn().mockReturnValue({
      getHumanConnectedPlayerCount: () => 0,
      getPlayer: () => ({ id: "human1", isBot: false }),
      shouldAIControlPlayer: () => false,
    });

    gs.armTurnTimer("ROOM1");

    expect(gs.activeTimers.has(KEY)).toBe(false);
  });

  test("arms a fresh timer for a human-controlled turn", () => {
    gs.gameStates.set("ROOM1", {
      playerOrderIds: ["human1", "bot1"],
      currentPlayerIndexValue: 0,
    });
    gs.roomManager.getRoom = jest.fn().mockReturnValue({
      getHumanConnectedPlayerCount: () => 1,
      getPlayer: () => ({ id: "human1", isBot: false }),
      shouldAIControlPlayer: () => false,
    });

    gs.armTurnTimer("ROOM1");

    expect(gs.activeTimers.has(KEY)).toBe(true);
  });

  test("does not arm a timer for an AI-controlled human seat", () => {
    gs.activeTimers.set(
      KEY,
      setTimeout(() => {}, 60_000),
    );

    gs.gameStates.set("ROOM1", {
      playerOrderIds: ["human1"],
      currentPlayerIndexValue: 0,
    });
    gs.roomManager.getRoom = jest.fn().mockReturnValue({
      getHumanConnectedPlayerCount: () => 1,
      getPlayer: () => ({ id: "human1", isBot: false }),
      shouldAIControlPlayer: () => true, // disconnected human being bot-played
    });

    gs.armTurnTimer("ROOM1");

    expect(gs.activeTimers.has(KEY)).toBe(false);
  });
});
