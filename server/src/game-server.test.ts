// server/src/game-server.test.ts
//
// Composition/integration coverage for GameServer. Behavioural handlers are
// tested next to their modules (game/handlers/*, game/socket/*, game/turn/*,
// game/broadcast/*).
const { GameServer } = require("./game-server");
const { RoomManager } = require("./room-manager");
const { ServerGameState } = require("./models/ServerGameState");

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
    sockets: {
      sockets: {
        get: jest.fn(),
      },
    },
  };
}

describe("GameServer", () => {
  let gameServer: typeof GameServer;
  let mockIO: any;
  let mockRoomManager: jest.Mocked<typeof RoomManager>;

  beforeEach(() => {
    jest.clearAllMocks();
    // GameServer starts the session-cleanup interval; fake timers keep that
    // from holding the worker open after the suite finishes.
    jest.useFakeTimers();
    mockIO = createMockIO();
    gameServer = new GameServer(mockIO, true);
    mockRoomManager = RoomManager.mock.instances[0];
  });

  afterEach(() => {
    gameServer.destroy();
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  describe("Setup", () => {
    it("should initialize and register connection handler", async () => {
      expect(mockIO.on).toHaveBeenCalledWith(
        "connection",
        expect.any(Function),
      );
      expect(gameServer).toBeDefined();
    });

    it("should track stats correctly", async () => {
      mockRoomManager.getStats.mockReturnValue({
        totalRooms: 2,
        activeGames: 1,
        totalPlayers: 3,
        publicRooms: 1,
        privateRooms: 1,
      });

      const stats = gameServer.getStats();

      expect(stats).toEqual({
        totalRooms: 2,
        activeGames: expect.any(Number),
        totalPlayers: 3,
        publicRooms: 1,
        privateRooms: 1,
      });
    });

    it("should return public rooms", async () => {
      const rooms = [
        {
          id: "ABC",
          hostName: "Host1",
          playerCount: 2,
          maxPlayers: 3,
          hasStarted: false,
          createdAt: Date.now(),
        },
      ];
      mockRoomManager.getPublicRooms.mockReturnValue(rooms);

      const result = gameServer.getPublicRooms();

      expect(result).toEqual(rooms);
      expect(mockRoomManager.getPublicRooms).toHaveBeenCalled();
    });
  });

  describe("Destroy", () => {
    it("should clean up all resources", async () => {
      gameServer.gameStates.set("ABC123", {});

      gameServer.destroy();

      expect(mockRoomManager.destroy).toHaveBeenCalled();
      expect(gameServer.gameStates.size).toBe(0);
      expect(gameServer.sockets.socketToPlayer.size).toBe(0);
    });
  });
});
