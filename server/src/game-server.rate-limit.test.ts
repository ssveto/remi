// Rate-limit rejection logging is throttled so one misbehaving client cannot
// flood the logs (regression: Oct 7 getGameState incident).
import { GameServer } from "./game-server";
import { SocketRateLimiter } from "./game/socket-rate-limiter";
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

describe("GameServer rate-limit logging", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  test("throttles rejection warnings to one per socket per window", () => {
    const gameServer = new GameServer(createMockIO() as any, true);
    const warnSpy = jest
      .spyOn(logger, "warn")
      .mockImplementation(() => undefined as any);

    const limiter = (
      gameServer as unknown as { rateLimiter: SocketRateLimiter }
    ).rateLimiter;
    const log = limiter.logRejection.bind(limiter);
    const socket = { id: "flood-socket", data: { playerId: "p1" } } as any;

    // A burst of rejections within the window emits a single warning.
    log("getGameState", socket);
    log("getGameState", socket);
    log("getGameState", socket);
    expect(warnSpy).toHaveBeenCalledTimes(1);

    // Next window is allowed to warn again.
    jest.advanceTimersByTime(5001);
    log("getGameState", socket);
    expect(warnSpy).toHaveBeenCalledTimes(2);

    // A different socket is throttled independently.
    log("getGameState", { id: "other-socket", data: {} } as any);
    expect(warnSpy).toHaveBeenCalledTimes(3);
  });

  test("clears throttle state on disconnect", () => {
    const gameServer = new GameServer(createMockIO() as any, true);
    const warnSpy = jest
      .spyOn(logger, "warn")
      .mockImplementation(() => undefined as any);

    const limiter = (
      gameServer as unknown as { rateLimiter: SocketRateLimiter }
    ).rateLimiter;
    const log = limiter.logRejection.bind(limiter);
    const socket = { id: "bye-socket", data: { playerId: "p2" } } as any;

    log("drawCard", socket);
    expect(warnSpy).toHaveBeenCalledTimes(1);

    // A disconnect for an unmapped socket must still clear the throttle entry
    // (the early "unknown player" return previously skipped cleanup).
    (gameServer as any).handleDisconnect(socket, "client namespace disconnect");

    log("drawCard", socket);
    expect(warnSpy).toHaveBeenCalledTimes(2);
  });
});
