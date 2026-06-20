// server/src/__tests__/game-server.test.js
const { GameServer } = require("./game-server");
const { RoomManager } = require("./room-manager");
const { ServerGameState } = require("./models/ServerGameState");
const { SocketEvent, ErrorCode } = require("./../../shared");

// Mock dependencies
jest.mock("./room-manager");
jest.mock("./models/ServerGameState");

// Helper to create a mock socket
function createMockSocket(id = "socket-1") {
  const mockSocket = {
    id,
    join: jest.fn(),
    leave: jest.fn(),
    emit: jest.fn(),
    on: jest.fn(),
    disconnect: jest.fn(),
    to: jest.fn().mockReturnThis(),
  };
  return mockSocket;
}

// Helper to create a mock IO server
function createMockIO() {
  const mockIO = {
    on: jest.fn(),
    to: jest.fn().mockReturnThis(),
    emit: jest.fn(),
    sockets: {
      sockets: {
        get: jest.fn(),
      },
    },
  };
  return mockIO;
}

describe("GameServer", () => {
  let gameServer: typeof GameServer;
  let mockIO: any;
  let connectionHandler: Function;
  let mockRoomManager: jest.Mocked<typeof RoomManager>;
  let mockGameState: jest.Mocked<typeof ServerGameState>;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();

    mockIO = createMockIO();

    // Capture the connection handler when GameServer registers it
    mockIO.on.mockImplementation((event: string, handler: Function) => {
      if (event === "connection") {
        connectionHandler = handler;
      }
    });

    gameServer = new GameServer(mockIO);

    // Get the mocked RoomManager instance
    mockRoomManager = RoomManager.mock.instances[0];

    // Setup default mock game state
    mockGameState = {
      drawCard: jest.fn().mockReturnValue({
        success: true,
        card: { id: "card-1", suit: "HEART", value: 5 },
      }),
      drawFromDiscard: jest.fn().mockReturnValue({
        success: true,
        card: { id: "card-1", suit: "HEART", value: 5 },
      }),
      takeFinishingCard: jest.fn().mockReturnValue({
        success: true,
        card: { id: "card-1", suit: "HEART", value: 5 },
      }),
      discardCard: jest.fn().mockReturnValue({
        success: true,
        card: { id: "card-1", suit: "HEART", value: 5 },
        roundOver: false,
      }),
      layMelds: jest.fn().mockReturnValue({ success: true, melds: [] }),
      skipMeld: jest.fn().mockReturnValue({ success: true }),
      addToMeld: jest.fn().mockReturnValue({
        success: true,
        card: { id: "card-1", suit: "HEART", value: 5 },
      }),
      reorderHand: jest.fn().mockReturnValue({ success: true }),
      undoSpecialDraw: jest.fn().mockReturnValue({
        success: true,
        newCard: { id: "card-1", suit: "HEART", value: 5 },
      }),
      getState: jest.fn().mockReturnValue({
        currentPlayerId: "player-1",
        phase: "DRAW",
        players: [],
        myHand: [],
        drawPileSize: 50,
        discardPileTop: null,
        finishingCard: null,
      }),
      setPlayerConnected: jest.fn(),
      handleRoundEnd: jest.fn().mockReturnValue({
        roundScores: new Map([
          ["player-1", -50],
          ["player-2", 50],
        ]),
        cumulativeScores: new Map([
          ["player-1", -50],
          ["player-2", 50],
        ]),
        isFinalRound: false,
      }),
      startNewRound: jest.fn(),
      getCurrentRound: jest.fn().mockReturnValue(1),
      getTotalRounds: jest.fn().mockReturnValue(10),
      getPlayerName: jest.fn().mockReturnValue("TestPlayer"),
      getGameStats: jest.fn().mockReturnValue({
        winner: { id: "player-1", name: "TestPlayer", score: -50 },
        finalScores: [],
        roundResults: [],
        totalRounds: 10,
        totalTurns: 5,
        gameLength: 120,
      }),
    };

    ServerGameState.mockImplementation(() => mockGameState);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  // ==========================================================================
  // CONNECTION & SETUP
  // ==========================================================================

  describe("Setup", () => {
    it("should initialize and register connection handler", () => {
      expect(mockIO.on).toHaveBeenCalledWith(
        "connection",
        expect.any(Function),
      );
      expect(gameServer).toBeDefined();
    });

    it("should track stats correctly", () => {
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

    it("should return public rooms", () => {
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

  // ==========================================================================
  // ROOM MANAGEMENT
  // ==========================================================================

  describe("Room Creation", () => {
    it("should create a room and emit events", () => {
      const mockSocket = createMockSocket("socket-1");
      const mockRoom = {
        id: "ABC123",
        toJSON: jest
          .fn()
          .mockReturnValue({ id: "ABC123", hostId: "socket-1", players: [] }),
      };

      mockRoomManager.createRoom.mockReturnValue(mockRoom);

      // Trigger connection
      connectionHandler(mockSocket);

      // Find and call CREATE_ROOM handler
      const createRoomHandler = mockSocket.on.mock.calls.find(
        ([event]) => event === SocketEvent.CREATE_ROOM,
      )?.[1];

      createRoomHandler({
        playerName: "TestHost",
        maxPlayers: 3,
        isPrivate: false,
        password: undefined,
      });

      expect(mockRoomManager.createRoom).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "socket-1",
          name: "TestHost",
          isHost: true,
          isConnected: true,
        }),
        3,
        false,
        undefined,
      );
      expect(mockSocket.join).toHaveBeenCalledWith("ABC123");
      expect(mockSocket.emit).toHaveBeenCalledWith(
        SocketEvent.ROOM_CREATED,
        expect.objectContaining({ success: true, roomId: "ABC123" }),
      );
      expect(mockSocket.emit).toHaveBeenCalledWith(
        SocketEvent.ROOM_UPDATED,
        expect.any(Object),
      );
    });

    it("should handle room creation errors", () => {
      const mockSocket = createMockSocket("socket-1");
      mockRoomManager.createRoom.mockImplementation(() => {
        throw new Error("Database error");
      });

      connectionHandler(mockSocket);

      const createRoomHandler = mockSocket.on.mock.calls.find(
        ([event]) => event === SocketEvent.CREATE_ROOM,
      )?.[1];

      createRoomHandler({
        playerName: "TestHost",
        maxPlayers: 3,
        isPrivate: false,
      });

      expect(mockSocket.emit).toHaveBeenCalledWith(
        SocketEvent.ERROR,
        expect.objectContaining({ code: ErrorCode.INTERNAL_SERVER_ERROR }),
      );
    });
  });

  describe("Room Joining", () => {
    it("should allow player to join a room", () => {
      const mockSocket = createMockSocket("socket-2");
      const mockRoom = {
        id: "ABC123",
        isFull: jest.fn().mockReturnValue(false),
        hasStarted: false,
        toJSON: jest.fn().mockReturnValue({
          id: "ABC123",
          players: [{ id: "socket-1" }, { id: "socket-2" }],
        }),
      };

      mockRoomManager.joinRoom.mockReturnValue({
        success: true,
        room: mockRoom,
      });

      connectionHandler(mockSocket);

      const joinRoomHandler = mockSocket.on.mock.calls.find(
        ([event]) => event === SocketEvent.JOIN_ROOM,
      )?.[1];

      joinRoomHandler({
        roomId: "ABC123",
        playerName: "TestPlayer",
        password: undefined,
      });

      expect(mockRoomManager.joinRoom).toHaveBeenCalledWith(
        "ABC123",
        expect.objectContaining({ name: "TestPlayer", isHost: false }),
        undefined,
      );
      expect(mockSocket.join).toHaveBeenCalledWith("ABC123");
      expect(mockSocket.emit).toHaveBeenCalledWith(
        SocketEvent.ROOM_JOINED,
        expect.objectContaining({ success: true, roomId: "ABC123" }),
      );
      expect(mockIO.to).toHaveBeenCalledWith("ABC123");
    });

    it("should reject join with incorrect password", () => {
      const mockSocket = createMockSocket("socket-2");
      mockRoomManager.joinRoom.mockReturnValue({
        success: false,
        error: "Incorrect password",
      });

      connectionHandler(mockSocket);

      const joinRoomHandler = mockSocket.on.mock.calls.find(
        ([event]) => event === SocketEvent.JOIN_ROOM,
      )?.[1];

      joinRoomHandler({
        roomId: "ABC123",
        playerName: "TestPlayer",
        password: "wrongpass",
      });

      expect(mockSocket.emit).toHaveBeenCalledWith(
        SocketEvent.ERROR,
        expect.objectContaining({ code: ErrorCode.ROOM_NOT_FOUND }),
      );
    });

    it("should auto-start game when room is full", () => {
      const mockSocket = createMockSocket("socket-3");
      const mockRoom = {
        id: "ABC123",
        isFull: jest.fn().mockReturnValue(true),
        hasStarted: false,
        players: [
          { id: "socket-1", name: "Host", socketId: "socket-1" },
          { id: "socket-2", name: "P2", socketId: "socket-2" },
          { id: "socket-3", name: "P3", socketId: "socket-3" },
        ],
        startGame: jest.fn(),
        isHost: jest.fn().mockReturnValue(false),
        toJSON: jest.fn().mockReturnValue({ id: "ABC123" }),
      };

      mockRoomManager.joinRoom.mockReturnValue({
        success: true,
        room: mockRoom,
      });
      mockRoomManager.getRoom.mockReturnValue(mockRoom);
      mockRoomManager.getRoomIdForPlayer.mockReturnValue("ABC123");

      connectionHandler(mockSocket);

      const joinRoomHandler = mockSocket.on.mock.calls.find(
        ([event]) => event === SocketEvent.JOIN_ROOM,
      )?.[1];

      joinRoomHandler({
        roomId: "ABC123",
        playerName: "TestPlayer",
      });

      // Fast-forward auto-start timer
      jest.advanceTimersByTime(1500);

      expect(mockRoom.startGame).toHaveBeenCalled();
      expect(ServerGameState).toHaveBeenCalled();
    });
  });

  describe("Leave Room", () => {
    it("should handle player leaving room", () => {
      const mockSocket = createMockSocket("socket-1");
      mockRoomManager.leaveRoom.mockReturnValue({
        success: true,
        roomId: "ABC123",
      });

      const mockRoom = {
        toJSON: jest.fn().mockReturnValue({ id: "ABC123", players: [] }),
      };
      mockRoomManager.getRoom.mockReturnValue(mockRoom);

      connectionHandler(mockSocket);

      // First create a room to establish mapping
      const createRoomHandler = mockSocket.on.mock.calls.find(
        ([event]) => event === SocketEvent.CREATE_ROOM,
      )?.[1];

      const mockRoomCreate = {
        id: "ABC123",
        toJSON: jest.fn().mockReturnValue({ id: "ABC123" }),
      };
      mockRoomManager.createRoom.mockReturnValue(mockRoomCreate);

      createRoomHandler({
        playerName: "Host",
        maxPlayers: 3,
        isPrivate: false,
      });

      // Now leave
      const leaveHandler = mockSocket.on.mock.calls.find(
        ([event]) => event === SocketEvent.LEAVE_ROOM,
      )?.[1];

      leaveHandler();

      expect(mockSocket.leave).toHaveBeenCalledWith("ABC123");
      expect(mockRoomManager.leaveRoom).toHaveBeenCalledWith("socket-1");
    });
  });

  // ==========================================================================
  // GAME START
  // ==========================================================================

  describe("Game Start", () => {
    it("should start game when host requests it", () => {
      const mockSocket = createMockSocket("socket-1");
      const mockRoom = {
        id: "ABC123",
        isHost: jest.fn().mockReturnValue(true),
        hasStarted: false,
        players: [
          { id: "socket-1", name: "Host", socketId: "socket-1" },
          { id: "socket-2", name: "P2", socketId: "socket-2" },
        ],
        startGame: jest.fn(),
        toJSON: jest.fn().mockReturnValue({ id: "ABC123" }),
      };

      mockRoomManager.getRoomIdForPlayer.mockReturnValue("ABC123");
      mockRoomManager.getRoom.mockReturnValue(mockRoom);

      connectionHandler(mockSocket);

      // Create room first
      const createRoomHandler = mockSocket.on.mock.calls.find(
        ([event]) => event === SocketEvent.CREATE_ROOM,
      )?.[1];
      mockRoomManager.createRoom.mockReturnValue(mockRoom);
      createRoomHandler({
        playerName: "Host",
        maxPlayers: 3,
        isPrivate: false,
      });

      // Start game
      const startHandler = mockSocket.on.mock.calls.find(
        ([event]) => event === SocketEvent.START_GAME,
      )?.[1];

      startHandler();

      expect(mockRoom.startGame).toHaveBeenCalled();
      expect(ServerGameState).toHaveBeenCalledWith(
        ["socket-1", "socket-2"],
        expect.any(Map),
        10,
      );
      expect(mockIO.to).toHaveBeenCalledWith("ABC123");
      expect(mockIO.emit).toHaveBeenCalledWith(SocketEvent.GAME_STARTED);
      expect(mockIO.emit).toHaveBeenCalledWith(SocketEvent.ROUND_STARTED, {
        round: 1,
        totalRounds: 10,
      });
    });

    it("should reject game start from non-host", () => {
      const mockSocket = createMockSocket("socket-2");
      const mockRoom = {
        id: "ABC123",
        isHost: jest.fn().mockReturnValue(false),
      };

      mockRoomManager.getRoomIdForPlayer.mockReturnValue("ABC123");
      mockRoomManager.getRoom.mockReturnValue(mockRoom);

      connectionHandler(mockSocket);

      const startHandler = mockSocket.on.mock.calls.find(
        ([event]) => event === SocketEvent.START_GAME,
      )?.[1];

      startHandler();

      expect(mockSocket.emit).toHaveBeenCalledWith(
        SocketEvent.ERROR,
        expect.objectContaining({ code: ErrorCode.NOT_HOST }),
      );
    });

    it("should reject game start with too few players", () => {
      const mockSocket = createMockSocket("socket-1");
      const mockRoom = {
        id: "ABC123",
        isHost: jest.fn().mockReturnValue(true),
        players: [{ id: "socket-1" }], // Only 1 player
        startGame: jest.fn().mockReturnValue(false),
        toJSON: jest.fn().mockReturnValue({ id: "ABC123" }),
      };

      mockRoomManager.getRoomIdForPlayer.mockReturnValue("ABC123");
      mockRoomManager.getRoom.mockReturnValue(mockRoom);

      connectionHandler(mockSocket);

      const createRoomHandler = mockSocket.on.mock.calls.find(
        ([event]) => event === SocketEvent.CREATE_ROOM,
      )?.[1];
      mockRoomManager.createRoom.mockReturnValue(mockRoom);
      createRoomHandler({
        playerName: "Host",
        maxPlayers: 3,
        isPrivate: false,
      });

      const startHandler = mockSocket.on.mock.calls.find(
        ([event]) => event === SocketEvent.START_GAME,
      )?.[1];

      startHandler();

      expect(mockIO.to).toHaveBeenCalledWith("ABC123");
      expect(mockIO.emit).toHaveBeenCalledWith(
        SocketEvent.ERROR,
        expect.objectContaining({ code: ErrorCode.TOO_FEW_PLAYERS }),
      );
    });
  });

  // ==========================================================================
  // RECONNECTION
  // ==========================================================================

  describe("Reconnection", () => {
    it("should handle successful reconnection", () => {
      const mockSocket = createMockSocket("new-socket-id");
      const mockRoom = {
        id: "ABC123",
        getPlayer: jest.fn().mockReturnValue({
          id: "player-1",
          name: "TestPlayer",
          socketId: "old-socket-id",
          isConnected: false,
        }),
      };
      const mockGameStateInstance = {
        setPlayerConnected: jest.fn(),
        getState: jest.fn().mockReturnValue({ phase: "DRAW" }),
      };

      mockRoomManager.getRoom.mockReturnValue(mockRoom);
      gameServer.gameStates.set("ABC123", mockGameStateInstance);

      connectionHandler(mockSocket);

      const reconnectHandler = mockSocket.on.mock.calls.find(
        ([event]) => event === SocketEvent.RECONNECT,
      )?.[1];

      reconnectHandler({ roomId: "ABC123", playerId: "player-1" });

      expect(mockSocket.join).toHaveBeenCalledWith("ABC123");
      expect(mockGameStateInstance.setPlayerConnected).toHaveBeenCalledWith(
        "player-1",
        true,
      );
      expect(mockIO.to).toHaveBeenCalledWith("ABC123");
      expect(mockIO.emit).toHaveBeenCalledWith(
        SocketEvent.PLAYER_RECONNECTED,
        expect.objectContaining({ playerId: "player-1" }),
      );
      expect(mockSocket.emit).toHaveBeenCalledWith(
        SocketEvent.GAME_STATE_UPDATE,
        expect.any(Object),
      );
    });

    it("should reject reconnection to non-existent room", () => {
      const mockSocket = createMockSocket("socket-1");
      mockRoomManager.getRoom.mockReturnValue(undefined);

      connectionHandler(mockSocket);

      const reconnectHandler = mockSocket.on.mock.calls.find(
        ([event]) => event === SocketEvent.RECONNECT,
      )?.[1];

      reconnectHandler({ roomId: "ABC123", playerId: "player-1" });

      expect(mockSocket.emit).toHaveBeenCalledWith(
        SocketEvent.ERROR,
        expect.objectContaining({ code: ErrorCode.ROOM_NOT_FOUND }),
      );
    });
  });

  // ==========================================================================
  // DISCONNECTION
  // ==========================================================================

  describe("Disconnection", () => {
    it("should handle player disconnection during game", () => {
      const mockSocket = createMockSocket("socket-1");
      const mockRoom = {
        id: "ABC123",
        hasStarted: true,
        getPlayer: jest.fn().mockReturnValue({
          id: "socket-1",
          name: "TestPlayer",
          isConnected: true,
        }),
      };
      const mockGameStateInstance = {
        setPlayerConnected: jest.fn(),
      };

      mockRoomManager.getRoomIdForPlayer.mockReturnValue("ABC123");
      mockRoomManager.getRoom.mockReturnValue(mockRoom);
      gameServer.gameStates.set("ABC123", mockGameStateInstance);
      gameServer.socketToPlayer.set("socket-1", "socket-1");

      connectionHandler(mockSocket);

      const disconnectHandler = mockSocket.on.mock.calls.find(
        ([event]) => event === "disconnect",
      )?.[1];

      disconnectHandler("transport close");

      expect(mockGameStateInstance.setPlayerConnected).toHaveBeenCalledWith(
        "socket-1",
        false,
      );
      expect(mockIO.to).toHaveBeenCalledWith("ABC123");
      expect(mockIO.emit).toHaveBeenCalledWith(
        SocketEvent.PLAYER_LEFT,
        expect.objectContaining({ playerId: "socket-1", disconnected: true }),
      );
    });

    it("should remove player from room if game has not started", () => {
      const mockSocket = createMockSocket("socket-1");
      const mockRoom = {
        id: "ABC123",
        hasStarted: false,
        getPlayer: jest.fn().mockReturnValue({
          id: "socket-1",
          name: "TestPlayer",
          isConnected: true,
        }),
      };

      mockRoomManager.getRoomIdForPlayer.mockReturnValue("ABC123");
      mockRoomManager.getRoom.mockReturnValue(mockRoom);
      mockRoomManager.leaveRoom.mockReturnValue({ success: true });
      gameServer.socketToPlayer.set("socket-1", "socket-1");

      connectionHandler(mockSocket);

      const disconnectHandler = mockSocket.on.mock.calls.find(
        ([event]) => event === "disconnect",
      )?.[1];

      disconnectHandler("client namespace disconnect");

      expect(mockRoomManager.leaveRoom).toHaveBeenCalledWith("socket-1");
    });
  });

  // ==========================================================================
  // GAME ACTIONS
  // ==========================================================================

  describe("Draw Card", () => {
    it("should handle draw card action", () => {
      const mockSocket = createMockSocket("socket-1");
      setupGameContext(mockSocket, "socket-1", "ABC123");

      connectionHandler(mockSocket);

      const drawHandler = mockSocket.on.mock.calls.find(
        ([event]) => event === SocketEvent.DRAW_CARD,
      )?.[1];

      drawHandler({ roomId: "ABC123" });

      expect(mockGameState.drawCard).toHaveBeenCalledWith("socket-1");
      expect(mockGameState.getState).toHaveBeenCalled();
    });

    it("should emit error on invalid draw", () => {
      const mockSocket = createMockSocket("socket-1");
      mockGameState.drawCard.mockReturnValue({
        success: false,
        error: { code: ErrorCode.WRONG_PHASE, message: "Not draw phase" },
      });
      setupGameContext(mockSocket, "socket-1", "ABC123");

      connectionHandler(mockSocket);

      const drawHandler = mockSocket.on.mock.calls.find(
        ([event]) => event === SocketEvent.DRAW_CARD,
      )?.[1];

      drawHandler({ roomId: "ABC123" });

      expect(mockSocket.emit).toHaveBeenCalledWith(
        SocketEvent.ERROR,
        expect.objectContaining({ code: ErrorCode.WRONG_PHASE }),
      );
    });
  });

  describe("Draw From Discard", () => {
    it("should handle draw from discard", () => {
      const mockSocket = createMockSocket("socket-1");
      setupGameContext(mockSocket, "socket-1", "ABC123");

      connectionHandler(mockSocket);

      const drawDiscardHandler = mockSocket.on.mock.calls.find(
        ([event]) => event === SocketEvent.DRAW_FROM_DISCARD,
      )?.[1];

      drawDiscardHandler({ roomId: "ABC123" });

      expect(mockGameState.drawFromDiscard).toHaveBeenCalledWith("socket-1");
    });
  });

  describe("Take Finishing Card", () => {
    it("should handle taking finishing card", () => {
      const mockSocket = createMockSocket("socket-1");
      setupGameContext(mockSocket, "socket-1", "ABC123");

      connectionHandler(mockSocket);

      const takeHandler = mockSocket.on.mock.calls.find(
        ([event]) => event === SocketEvent.TAKE_FINISHING_CARD,
      )?.[1];

      takeHandler({ roomId: "ABC123" });

      expect(mockGameState.takeFinishingCard).toHaveBeenCalledWith("socket-1");
    });
  });

  describe("Discard Card", () => {
    it("should handle discard and continue game", () => {
      const mockSocket = createMockSocket("socket-1");
      setupGameContext(mockSocket, "socket-1", "ABC123");

      connectionHandler(mockSocket);

      const discardHandler = mockSocket.on.mock.calls.find(
        ([event]) => event === SocketEvent.DISCARD_CARD,
      )?.[1];

      discardHandler({ roomId: "ABC123", cardId: "card-1" });

      expect(mockGameState.discardCard).toHaveBeenCalledWith(
        "socket-1",
        "card-1",
      );
      expect(mockGameState.getState).toHaveBeenCalled();
    });

    it("should handle round end on winning discard", () => {
      const mockSocket = createMockSocket("socket-1");
      mockGameState.discardCard.mockReturnValue({
        success: true,
        card: { id: "card-1" },
        roundOver: true,
        winner: "socket-1",
      });
      setupGameContext(mockSocket, "socket-1", "ABC123");

      connectionHandler(mockSocket);

      const discardHandler = mockSocket.on.mock.calls.find(
        ([event]) => event === SocketEvent.DISCARD_CARD,
      )?.[1];

      discardHandler({ roomId: "ABC123", cardId: "card-1" });

      expect(mockGameState.handleRoundEnd).toHaveBeenCalledWith("socket-1");
      expect(mockIO.to).toHaveBeenCalledWith("ABC123");
      expect(mockIO.emit).toHaveBeenCalledWith(
        SocketEvent.ROUND_ENDED,
        expect.any(Object),
      );
    });
  });

  describe("Lay Melds", () => {
    it("should handle laying melds", () => {
      const mockSocket = createMockSocket("socket-1");
      setupGameContext(mockSocket, "socket-1", "ABC123");

      connectionHandler(mockSocket);

      const layHandler = mockSocket.on.mock.calls.find(
        ([event]) => event === SocketEvent.LAY_MELDS,
      )?.[1];

      layHandler({ roomId: "ABC123", melds: [["card-1", "card-2", "card-3"]] });

      expect(mockGameState.layMelds).toHaveBeenCalledWith("socket-1", [
        ["card-1", "card-2", "card-3"],
      ]);
    });

    it("should emit error on invalid melds", () => {
      const mockSocket = createMockSocket("socket-1");
      mockGameState.layMelds.mockReturnValue({
        success: false,
        error: { code: ErrorCode.INVALID_MELD, message: "Invalid meld" },
      });
      setupGameContext(mockSocket, "socket-1", "ABC123");

      connectionHandler(mockSocket);

      const layHandler = mockSocket.on.mock.calls.find(
        ([event]) => event === SocketEvent.LAY_MELDS,
      )?.[1];

      layHandler({ roomId: "ABC123", melds: [["invalid"]] });

      expect(mockSocket.emit).toHaveBeenCalledWith(
        SocketEvent.ERROR,
        expect.objectContaining({ code: ErrorCode.INVALID_MELD }),
      );
    });
  });

  describe("Skip Meld", () => {
    it("should handle skip meld phase", () => {
      const mockSocket = createMockSocket("socket-1");
      setupGameContext(mockSocket, "socket-1", "ABC123");

      connectionHandler(mockSocket);

      const skipHandler = mockSocket.on.mock.calls.find(
        ([event]) => event === SocketEvent.SKIP_MELD,
      )?.[1];

      skipHandler({ roomId: "ABC123" });

      expect(mockGameState.skipMeld).toHaveBeenCalledWith("socket-1");
      expect(mockIO.to).toHaveBeenCalledWith("ABC123");
      expect(mockIO.emit).toHaveBeenCalledWith(
        SocketEvent.MELD_PHASE_SKIPPED,
        expect.objectContaining({ playerId: "socket-1" }),
      );
    });
  });

  describe("Add To Meld", () => {
    it("should handle adding card to existing meld", () => {
      const mockSocket = createMockSocket("socket-1");
      setupGameContext(mockSocket, "socket-1", "ABC123");

      connectionHandler(mockSocket);

      const addHandler = mockSocket.on.mock.calls.find(
        ([event]) => event === SocketEvent.ADD_TO_MELD,
      )?.[1];

      addHandler({
        roomId: "ABC123",
        cardId: "card-1",
        meldOwner: "socket-2",
        meldIndex: 0,
      });

      expect(mockGameState.addToMeld).toHaveBeenCalledWith(
        "socket-1",
        "card-1",
        "socket-2",
        0,
      );
    });
  });

  describe("Reorder Hand", () => {
    it("should handle hand reordering and send state only to player", () => {
      const mockSocket = createMockSocket("socket-1");
      setupGameContext(mockSocket, "socket-1", "ABC123");

      connectionHandler(mockSocket);

      const reorderHandler = mockSocket.on.mock.calls.find(
        ([event]) => event === SocketEvent.REORDER_HAND,
      )?.[1];

      reorderHandler({ roomId: "ABC123", fromIndex: 0, toIndex: 5 });

      expect(mockGameState.reorderHand).toHaveBeenCalledWith("socket-1", 0, 5);
      expect(mockSocket.emit).toHaveBeenCalledWith(
        SocketEvent.GAME_STATE_UPDATE,
        expect.any(Object),
      );
      // Should NOT broadcast to all players
      expect(mockIO.to).not.toHaveBeenCalled();
    });
  });

  describe("Undo Special Draw", () => {
    it("should handle undo special draw", () => {
      const mockSocket = createMockSocket("socket-1");
      setupGameContext(mockSocket, "socket-1", "ABC123");

      connectionHandler(mockSocket);

      const undoHandler = mockSocket.on.mock.calls.find(
        ([event]) => event === SocketEvent.UNDO_SPECIAL_DRAW,
      )?.[1];

      undoHandler({ roomId: "ABC123" });

      expect(mockGameState.undoSpecialDraw).toHaveBeenCalledWith("socket-1");
      expect(mockSocket.emit).toHaveBeenCalledWith(
        SocketEvent.UNDO_CONFIRMED,
        expect.objectContaining({ type: "SPECIAL_DRAW" }),
      );
    });
  });

  // ==========================================================================
  // ROUND & GAME END
  // ==========================================================================

  describe("Round End", () => {
    it("should handle round end and schedule next round", () => {
      const mockSocket = createMockSocket("socket-1");
      const mockRoom = {
        id: "ABC123",
        players: [
          { id: "socket-1", socketId: "socket-1" },
          { id: "socket-2", socketId: "socket-2" },
        ],
        hasStarted: true,
      };

      mockRoomManager.getRoom.mockReturnValue(mockRoom);
      gameServer.gameStates.set("ABC123", mockGameState);

      // Manually trigger round end via discard
      connectionHandler(mockSocket);
      setupGameContext(mockSocket, "socket-1", "ABC123");

      mockGameState.discardCard.mockReturnValue({
        success: true,
        card: { id: "card-1" },
        roundOver: true,
        winner: "socket-1",
      });

      const discardHandler = mockSocket.on.mock.calls.find(
        ([event]) => event === SocketEvent.DISCARD_CARD,
      )?.[1];

      discardHandler({ roomId: "ABC123", cardId: "card-1" });

      expect(mockGameState.handleRoundEnd).toHaveBeenCalledWith("socket-1");
      expect(mockIO.emit).toHaveBeenCalledWith(
        SocketEvent.ROUND_ENDED,
        expect.objectContaining({
          round: 1,
          winner: expect.objectContaining({ id: "socket-1" }),
        }),
      );

      // Fast-forward to next round
      jest.advanceTimersByTime(5000);
      expect(mockGameState.startNewRound).toHaveBeenCalled();
    });

    it("should handle final round and game over", () => {
      const mockSocket = createMockSocket("socket-1");
      const mockRoom = {
        id: "ABC123",
        players: [
          { id: "socket-1", socketId: "socket-1" },
          { id: "socket-2", socketId: "socket-2" },
        ],
        hasStarted: true,
      };

      mockRoomManager.getRoom.mockReturnValue(mockRoom);
      gameServer.gameStates.set("ABC123", mockGameState);

      mockGameState.handleRoundEnd.mockReturnValue({
        roundScores: new Map(),
        cumulativeScores: new Map(),
        isFinalRound: true,
      });

      connectionHandler(mockSocket);
      setupGameContext(mockSocket, "socket-1", "ABC123");

      mockGameState.discardCard.mockReturnValue({
        success: true,
        card: { id: "card-1" },
        roundOver: true,
        winner: "socket-1",
      });

      const discardHandler = mockSocket.on.mock.calls.find(
        ([event]) => event === SocketEvent.DISCARD_CARD,
      )?.[1];

      discardHandler({ roomId: "ABC123", cardId: "card-1" });

      // Fast-forward game over delay
      jest.advanceTimersByTime(3000);

      expect(mockIO.emit).toHaveBeenCalledWith(
        SocketEvent.GAME_OVER,
        expect.any(Object),
      );
      expect(gameServer.gameStates.has("ABC123")).toBe(false);
    });
  });

  describe("Start New Round (Manual)", () => {
    it("should allow host to start new round manually", () => {
      const mockSocket = createMockSocket("socket-1");
      const mockRoom = {
        id: "ABC123",
        isHost: jest.fn().mockReturnValue(true),
        hasStarted: true,
        players: [{ id: "socket-1", socketId: "socket-1" }],
      };

      mockRoomManager.getRoom.mockReturnValue(mockRoom);
      gameServer.gameStates.set("ABC123", mockGameState);
      gameServer.socketToPlayer.set("socket-1", "socket-1");

      connectionHandler(mockSocket);

      const startRoundHandler = mockSocket.on.mock.calls.find(
        ([event]) => event === SocketEvent.START_NEW_ROUND,
      )?.[1];

      startRoundHandler({ roomId: "ABC123" });

      expect(mockGameState.startNewRound).toHaveBeenCalled();
      expect(mockIO.emit).toHaveBeenCalledWith(
        SocketEvent.ROUND_STARTED,
        expect.any(Object),
      );
    });

    it("should reject non-host from starting new round", () => {
      const mockSocket = createMockSocket("socket-2");
      const mockRoom = {
        id: "ABC123",
        isHost: jest.fn().mockReturnValue(false),
        hasStarted: true,
      };

      mockRoomManager.getRoom.mockReturnValue(mockRoom);
      gameServer.socketToPlayer.set("socket-2", "socket-2");

      connectionHandler(mockSocket);

      const startRoundHandler = mockSocket.on.mock.calls.find(
        ([event]) => event === SocketEvent.START_NEW_ROUND,
      )?.[1];

      startRoundHandler({ roomId: "ABC123" });

      expect(mockSocket.emit).toHaveBeenCalledWith(
        SocketEvent.ERROR,
        expect.objectContaining({ code: ErrorCode.NOT_HOST }),
      );
    });
  });

  // ==========================================================================
  // CHAT
  // ==========================================================================

  describe("Chat Messages", () => {
    it("should broadcast chat messages to room", () => {
      const mockSocket = createMockSocket("socket-1");
      const mockRoom = {
        id: "ABC123",
        getPlayer: jest.fn().mockReturnValue({
          id: "socket-1",
          name: "TestPlayer",
        }),
      };

      mockRoomManager.getRoom.mockReturnValue(mockRoom);
      gameServer.socketToPlayer.set("socket-1", "socket-1");

      connectionHandler(mockSocket);

      const chatHandler = mockSocket.on.mock.calls.find(
        ([event]) => event === SocketEvent.CHAT_MESSAGE,
      )?.[1];

      chatHandler({ roomId: "ABC123", message: "Hello!" });

      expect(mockIO.to).toHaveBeenCalledWith("ABC123");
      expect(mockIO.emit).toHaveBeenCalledWith(
        SocketEvent.CHAT_MESSAGE,
        expect.objectContaining({
          playerId: "socket-1",
          playerName: "TestPlayer",
          message: "Hello!",
          timestamp: expect.any(Number),
        }),
      );
    });
  });

  // ==========================================================================
  // GET ROOMS
  // ==========================================================================

  describe("Get Rooms", () => {
    it("should return room list to requester only", () => {
      const mockSocket = createMockSocket("socket-1");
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

      connectionHandler(mockSocket);

      const getRoomsHandler = mockSocket.on.mock.calls.find(
        ([event]) => event === SocketEvent.GET_ROOMS,
      )?.[1];

      getRoomsHandler();

      expect(mockRoomManager.getPublicRooms).toHaveBeenCalled();
      expect(mockSocket.emit).toHaveBeenCalledWith(
        SocketEvent.ROOM_LIST,
        rooms,
      );
      expect(mockIO.to).not.toHaveBeenCalled();
    });
  });

  // ==========================================================================
  // ERROR HANDLING & EDGE CASES
  // ==========================================================================

  describe("Error Handling", () => {
    it("should handle game action when player not found", () => {
      const mockSocket = createMockSocket("socket-1");
      // Don't set up socketToPlayer mapping

      connectionHandler(mockSocket);

      const drawHandler = mockSocket.on.mock.calls.find(
        ([event]) => event === SocketEvent.DRAW_CARD,
      )?.[1];

      drawHandler({ roomId: "ABC123" });

      expect(mockSocket.emit).toHaveBeenCalledWith(
        SocketEvent.ERROR,
        expect.objectContaining({ code: ErrorCode.PLAYER_NOT_FOUND }),
      );
    });

    it("should handle game action when game not started", () => {
      const mockSocket = createMockSocket("socket-1");
      gameServer.socketToPlayer.set("socket-1", "socket-1");
      // Don't add game state

      connectionHandler(mockSocket);

      const drawHandler = mockSocket.on.mock.calls.find(
        ([event]) => event === SocketEvent.DRAW_CARD,
      )?.[1];

      drawHandler({ roomId: "ABC123" });

      expect(mockSocket.emit).toHaveBeenCalledWith(
        SocketEvent.ERROR,
        expect.objectContaining({ code: ErrorCode.GAME_NOT_STARTED }),
      );
    });

    it("should handle start new round when game state throws", () => {
      const mockSocket = createMockSocket("socket-1");
      const mockRoom = {
        id: "ABC123",
        isHost: jest.fn().mockReturnValue(true),
        hasStarted: true,
      };

      mockRoomManager.getRoom.mockReturnValue(mockRoom);
      mockGameState.startNewRound.mockImplementation(() => {
        throw new Error("Cannot start new round");
      });
      gameServer.gameStates.set("ABC123", mockGameState);
      gameServer.socketToPlayer.set("socket-1", "socket-1");

      connectionHandler(mockSocket);

      const startRoundHandler = mockSocket.on.mock.calls.find(
        ([event]) => event === SocketEvent.START_NEW_ROUND,
      )?.[1];

      startRoundHandler({ roomId: "ABC123" });

      expect(mockIO.to).toHaveBeenCalledWith("ABC123");
      expect(mockIO.emit).toHaveBeenCalledWith(
        SocketEvent.ERROR,
        expect.objectContaining({ code: ErrorCode.INTERNAL_SERVER_ERROR }),
      );
    });
  });

  describe("Destroy", () => {
    it("should clean up all resources", () => {
      gameServer.gameStates.set("ABC123", mockGameState);

      gameServer.destroy();

      expect(mockRoomManager.destroy).toHaveBeenCalled();
      expect(gameServer.gameStates.size).toBe(0);
      expect(gameServer.socketToPlayer.size).toBe(0);
    });
  });

  // ==========================================================================
  // HELPER FUNCTIONS
  // ==========================================================================

  function setupGameContext(
    mockSocket: any,
    playerId: string,
    roomId: string,
  ): void {
    const mockRoom = {
      id: roomId,
      players: [
        { id: playerId, socketId: mockSocket.id },
        { id: "socket-2", socketId: "socket-2" },
      ],
    };

    mockRoomManager.getRoom.mockReturnValue(mockRoom);
    gameServer.gameStates.set(roomId, mockGameState);
    gameServer.socketToPlayer.set(mockSocket.id, playerId);

    // Setup mock socket retrieval for broadcast
    (mockIO.sockets.sockets.get as jest.Mock).mockImplementation(
      (id: string) => {
        if (id === mockSocket.id) return mockSocket;
        return createMockSocket(id);
      },
    );
  }
});
