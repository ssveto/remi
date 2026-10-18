// server/src/__tests__/shutdown.test.ts
//
// Coverage for the shutdown paths that graceful termination depends on:
// GameServer.shutdown() must clear every timer/interval it owns and be safe to
// call repeatedly, and the createGameApp() handle's close() must be idempotent
// so a signal arriving during teardown cannot wedge the process.
process.env.JWT_SECRET = "test-secret-key-do-not-use-in-prod-1234567890";
process.env.SKIP_AI_POOL = "true";
process.env.NODE_ENV = "test";

// The real logger spins up a pino-roll transport (and its own timers), which
// would pollute the fake-timer count this suite inspects. Stub it out.
jest.mock("../utils/logger", () => ({
  __esModule: true,
  default: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
  withCorrelation: (_id: string, fn: () => unknown) => fn(),
  getCorrelationId: () => "test",
  correlationStorage: { run: (_store: unknown, fn: () => unknown) => fn() },
}));

const { GameServer } = require("../game-server");
const { createGameApp } = require("../setup-server");

export {};

function makeIo() {
  const sockets = new Map<string, unknown>();
  const roomEmitter = { emit: jest.fn() };
  return {
    on: jest.fn(),
    emit: jest.fn(),
    to: jest.fn(() => roomEmitter),
    sockets: {
      sockets,
      adapter: { rooms: new Map<string, Set<string>>() },
    },
    __roomEmitter: roomEmitter,
  };
}

describe("GameServer.shutdown", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("clears the timers it owns", () => {
    const baseline = jest.getTimerCount();
    const io = makeIo();
    const server = new GameServer(io as never, true);

    expect(jest.getTimerCount()).toBeGreaterThan(baseline);

    server.shutdown();

    expect(jest.getTimerCount()).toBe(baseline);
  });

  it("is idempotent", () => {
    const io = makeIo();
    const server = new GameServer(io as never, true);

    server.shutdown();
    expect(() => server.shutdown()).not.toThrow();
    expect(() => server.destroy()).not.toThrow();
    expect(jest.getTimerCount()).toBe(0);
  });

  it("notifies players in active games with an error broadcast", () => {
    const io = makeIo();
    const server = new GameServer(io as never, true);
    // Simulate an in-progress game without going through room creation.
    (server as unknown as { gameStates: Map<string, unknown> }).gameStates.set(
      "ROOM1",
      {},
    );

    server.shutdown();

    expect(io.to).toHaveBeenCalledWith("ROOM1");
    expect(io.__roomEmitter.emit).toHaveBeenCalled();
  });
});

describe("createGameApp().close", () => {
  it("is idempotent and resolves when called twice", async () => {
    const handle = createGameApp();

    await expect(handle.close()).resolves.toBeUndefined();
    await expect(handle.close()).resolves.toBeUndefined();
  });
});
