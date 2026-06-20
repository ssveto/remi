// __tests__/network-multiplayer.test.ts
import { io, Socket } from "socket.io-client";
import { NetworkManager } from "../lib/network-manager";
import { MultiplayerHandler } from "../scenes/handlers/MultiplayerHandler";
import {
  SocketEvent,
  GameStateUpdate,
  CardData,
  GamePhase,
} from "../../shared";

// ------------------------------------------------------------------------
// Mocks
// ------------------------------------------------------------------------
jest.mock("socket.io-client");
const mockedIo = io as jest.MockedFunction<typeof io>;

// Mock Phaser objects
jest.mock("phaser", () => ({
  GameObjects: {
    Image: class {},
    Container: class {},
  },
  Tweens: {
    TweenManager: class {},
  },
  Scene: class {},
}));

// Fake socket implementation
class MockSocket {
  events: Map<string, Function[]> = new Map();
  id = "mock-socket-id";

  on(event: string, cb: Function) {
    if (!this.events.has(event)) this.events.set(event, []);
    this.events.get(event)!.push(cb);
    return this;
  }

  emit(event: string, data?: any) {
    // store emitted calls for assertions
    (this as any).__emitted = (this as any).__emitted || [];
    (this as any).__emitted.push({ event, data });
    return this;
  }

  off(event: string, cb?: Function) {
    if (event && cb) {
      const cbs = this.events.get(event);
      if (cbs) {
        const idx = cbs.indexOf(cb);
        if (idx !== -1) cbs.splice(idx, 1);
      }
    } else if (event) {
      this.events.delete(event);
    } else {
      this.events.clear();
    }
    return this;
  }

  disconnect() {}
  removeAllListeners() {
    this.events.clear();
  }

  // Helper to simulate a server event
  _emitServerEvent(event: string, data: any) {
    const cbs = this.events.get(event);
    if (cbs) cbs.forEach((cb) => cb(data));
  }
}

// ------------------------------------------------------------------------
// Tests for NetworkManager
// ------------------------------------------------------------------------
describe("NetworkManager", () => {
  let networkManager: NetworkManager;
  let mockSocket: MockSocket;

  beforeEach(() => {
    mockSocket = new MockSocket() as unknown as MockSocket;
    mockedIo.mockReturnValue(mockSocket as unknown as Socket);
    networkManager = new NetworkManager();
  });

  afterEach(() => {
    networkManager.disconnect();
    jest.clearAllMocks();
  });

  test("connect resolves on connect event", async () => {
    const connectPromise = networkManager.connect();
    mockSocket._emitServerEvent("connect", undefined);
    await expect(connectPromise).resolves.toBeUndefined();
    expect(networkManager.getConnectionStatus()).toBe("connected");
    expect(networkManager.getPlayerId()).toBe("mock-socket-id");
  });

  test("connect rejects on connect_error", async () => {
    const connectPromise = networkManager.connect();
    const error = new Error("Connection failed");
    mockSocket._emitServerEvent("connect_error", error);
    await expect(connectPromise).rejects.toBe(error);
  });

  test("createRoom emits CREATE_ROOM with correct data", () => {
    networkManager.connect();
    mockSocket._emitServerEvent("connect", undefined);
    networkManager.createRoom("Alice", 4, true);

    const emitted = (mockSocket as any).__emitted;
    expect(emitted).toContainEqual({
      event: SocketEvent.CREATE_ROOM,
      data: { playerName: "Alice", maxPlayers: 4, isPrivate: true },
    });
  });

  test("drawCard emits DRAW_CARD only when connected and in room", () => {
    networkManager.connect();
    mockSocket._emitServerEvent("connect", undefined);
    // Not in room yet – should fail silently (console.error)
    networkManager.drawCard();
    expect((mockSocket as any).__emitted).toBeUndefined();

    // Simulate joining a room
    mockSocket._emitServerEvent(SocketEvent.ROOM_JOINED, { roomId: "room123" });
    networkManager.drawCard();
    const emitted = (mockSocket as any).__emitted;
    expect(emitted).toContainEqual({
      event: SocketEvent.DRAW_CARD,
      data: { roomId: "room123" },
    });
  });

  test("discardCard emits DISCARD_CARD with cardId", () => {
    networkManager.connect();
    mockSocket._emitServerEvent("connect", undefined);
    mockSocket._emitServerEvent(SocketEvent.ROOM_JOINED, { roomId: "room123" });
    networkManager.discardCard("card-abc");

    const emitted = (mockSocket as any).__emitted;
    expect(emitted).toContainEqual({
      event: SocketEvent.DISCARD_CARD,
      data: { roomId: "room123", cardId: "card-abc" },
    });
  });

  test("layMelds emits LAY_MELDS with meld array", () => {
    networkManager.connect();
    mockSocket._emitServerEvent("connect", undefined);
    mockSocket._emitServerEvent(SocketEvent.ROOM_JOINED, { roomId: "room123" });
    const melds = [["card1", "card2", "card3"]];
    networkManager.layMelds(melds);

    const emitted = (mockSocket as any).__emitted;
    expect(emitted).toContainEqual({
      event: SocketEvent.LAY_MELDS,
      data: { roomId: "room123", melds },
    });
  });

  test("skipMeld emits SKIP_MELD", () => {
    networkManager.connect();
    mockSocket._emitServerEvent("connect", undefined);
    mockSocket._emitServerEvent(SocketEvent.ROOM_JOINED, { roomId: "room123" });
    networkManager.skipMeld();

    const emitted = (mockSocket as any).__emitted;
    expect(emitted).toContainEqual({
      event: SocketEvent.SKIP_MELD,
      data: { roomId: "room123", playerId: "mock-socket-id" },
    });
  });

  test("addCardToMeld emits ADD_TO_MELD", () => {
    networkManager.connect();
    mockSocket._emitServerEvent("connect", undefined);
    mockSocket._emitServerEvent(SocketEvent.ROOM_JOINED, { roomId: "room123" });
    networkManager.addCardToMeld("card-x", "owner-id", 2);

    const emitted = (mockSocket as any).__emitted;
    expect(emitted).toContainEqual({
      event: SocketEvent.ADD_TO_MELD,
      data: {
        roomId: "room123",
        playerId: "mock-socket-id",
        cardId: "card-x",
        meldOwner: "owner-id",
        meldIndex: 2,
      },
    });
  });

  test("event listeners forward server events to internal emitter", () => {
    const onStateUpdate = jest.fn();
    networkManager.on(SocketEvent.GAME_STATE_UPDATE, onStateUpdate);

    networkManager.connect();
    mockSocket._emitServerEvent("connect", undefined);
    const mockGameState = {
      phase: "DRAW",
      players: [],
      currentPlayerId: "",
      currentPlayerName: "",
      currentRound: 1,
      totalRounds: 10,
      deckCount: 0,
      myHand: [],
      discardPileTop: null,
      finishingCard: null,
      timestamp: Date.now(),
    } as unknown as GameStateUpdate;
    mockSocket._emitServerEvent(SocketEvent.GAME_STATE_UPDATE, mockGameState);

    expect(onStateUpdate).toHaveBeenCalledWith(mockGameState);
  });

  test("disconnect cleans up state", () => {
    networkManager.connect();
    mockSocket._emitServerEvent("connect", undefined);
    mockSocket._emitServerEvent(SocketEvent.ROOM_JOINED, { roomId: "room123" });

    networkManager.disconnect();

    expect(networkManager.getRoomId()).toBeNull();
    expect(networkManager.getPlayerId()).toBeNull();
    expect(networkManager.getConnectionStatus()).toBe("disconnected");
    expect(networkManager.getLastGameState()).toBeNull();
  });
});

// ------------------------------------------------------------------------
// Tests for MultiplayerHandler (pure logic parts)
// ------------------------------------------------------------------------
describe("MultiplayerHandler", () => {
  // Minimal mock of the game scene interface
  let mockGameScene: any;
  let mockConfig: any;
  let handler: MultiplayerHandler;
  let mockNetwork: NetworkManager;
  let mockState: GameStateUpdate;

  beforeEach(() => {
    mockNetwork = new NetworkManager();
    // Inject a fake socket into network to avoid real connections
    (mockNetwork as any).socket = {
      emit: jest.fn(),
      on: jest.fn(),
      off: jest.fn(),
    };
    mockGameScene = {
      handManager: {
        getHandCards: jest.fn(() => []),
        removeCard: jest.fn(),
        updateHandDisplay: jest.fn(),
        updateHandDropZones: jest.fn(),
        destroyCardSafely: jest.fn(),
        getCardFrame: jest.fn(() => 0),
        clearSelection: jest.fn(),
        setHand: jest.fn(),
        addCard: jest.fn(),
        clearHand: jest.fn(),
      },
      meldManager: {
        getMeld: jest.fn(),
        addCardToMeldVisual: jest.fn(),
        updateFromServerState: jest.fn(),
        clearAllMelds: jest.fn(),
        refreshMeldViewIfOpen: jest.fn(),
        showOpponentMelds: jest.fn(),
      },
      playerIconManager: {
        updateAll: jest.fn(),
        createIcons: jest.fn(),
        setCurrentPlayer: jest.fn(),
        pulseIcon: jest.fn(),
        highlightCardCountChange: jest.fn(),
        flashMeldIndicator: jest.fn(),
        setPlayerDisconnected: jest.fn(),
      },
      dragDropManager: {
        setDiscardHighlight: jest.fn(),
        createDiscardDropZone: jest.fn(),
      },
      showMessage: jest.fn(),
      setIsMyTurn: jest.fn(),
      setCurrentPhase: jest.fn(),
      updatePhaseUI: jest.fn(),
      createDrawPile: jest.fn(),
      createDiscardPile: jest.fn(),
      createFinishingCardFromServer: jest.fn(),
      tweens: { add: jest.fn() },
      scale: { width: 800, height: 600 },
    };
    mockConfig = {
      networkManager: mockNetwork,
      myPlayerId: "player-1",
      layout: {
        DRAW_PILE: { x: 100, y: 500 },
        DISCARD_PILE: { x: 300, y: 500 },
        FINISHING_CARD: { x: 500, y: 500 },
      },
    };
    handler = new MultiplayerHandler(mockGameScene, mockConfig);

    // Sample state for getters
    mockState = {
      players: [
        {
          id: "player-1",
          name: "Alice",
          handSize: 3,
          hasOpened: false,
          melds: [],
          isCurrentPlayer: false,
          isConnected: true,
          score: 0,
        },
        {
          id: "player-2",
          name: "Bob",
          handSize: 4,
          hasOpened: true,
          melds: [[{ id: "c1", suit: "HEART", value: 5, isFaceUp: true }]],
          isCurrentPlayer: true,
          isConnected: true,
          score: 120,
        },
      ],
      myHand: [],
      discardPileTop: null,
      finishingCard: null,
      currentPlayerId: "player-2",
      currentPlayerName: "Bob",
      currentRound: 1,
      totalRounds: 10,
      phase: "DRAW" as GamePhase,
      // ✅ Add missing properties
      drawPileSize: 42,
      finishingCardDrawn: false,
      turnNumber: 1,
      gameStartTime: Date.now(),
      // Also include if your type expects these (not shown in error, but safe):
      //timestamp: Date.now(),
      //deckCount: 42, // if needed, but error didn't mention it
    };
    (handler as any).currentServerState = mockState;
  });

  describe("getters", () => {
    test("getMyPlayerIndex returns correct index", () => {
      expect(handler.getMyPlayerIndex()).toBe(0);
    });

    test("hasPlayerOpened returns correct flag", () => {
      expect(handler.hasPlayerOpened(0)).toBe(false);
      expect(handler.hasPlayerOpened(1)).toBe(true);
    });

    test("getPlayerMelds returns melds for given player", () => {
      expect(handler.getPlayerMelds(1)).toEqual([
        [{ id: "c1", suit: "HEART", value: 5 }],
      ]);
      expect(handler.getPlayerMelds(0)).toEqual([]);
    });
  });

  describe("validateSelection (core logic)", () => {
    // Helper to create Card objects
    const createCard = (suit: string, value: number, id: string) => {
      const card = { suit, value, id, isFaceUp: true } as any;
      card.serverId = id;
      return card;
    };

    test("returns invalid when less than 3 cards", () => {
      const cards = [createCard("HEART", 3, "h3")];
      const result = handler.validateSelection(cards);
      expect(result.isValid).toBe(false);
      expect(result.score).toBe(0);
    });

    test("valid run of three hearts", () => {
      const cards = [
        createCard("HEART", 4, "h4"),
        createCard("HEART", 5, "h5"),
        createCard("HEART", 6, "h6"),
      ];
      const result = handler.validateSelection(cards);
      expect(result.isValid).toBe(true);
      expect(result.score).toBe(4 + 5 + 6); // 15
      expect(result.validMelds.length).toBe(1);
      expect(result.invalidCards.length).toBe(0);
    });

    test("valid set of three 7s", () => {
      const cards = [
        createCard("HEART", 7, "h7"),
        createCard("CLUB", 7, "c7"),
        createCard("SPADE", 7, "s7"),
      ];
      const result = handler.validateSelection(cards);
      expect(result.isValid).toBe(true);
      expect(result.score).toBe(7 + 7 + 7);
      expect(result.validMelds.length).toBe(1);
    });

    test("splits into two separate melds", () => {
      const cards = [
        createCard("HEART", 2, "h2"),
        createCard("HEART", 3, "h3"),
        createCard("HEART", 4, "h4"),
        createCard("CLUB", 10, "c10"),
        createCard("DIAMOND", 10, "d10"),
        createCard("SPADE", 10, "s10"),
      ];
      const result = handler.validateSelection(cards);
      expect(result.isValid).toBe(true);
      expect(result.validMelds.length).toBe(2);
      expect(result.score).toBe(2 + 3 + 4 + 10 + 10 + 10);
    });

    test("invalid cards are reported", () => {
      const cards = [
        createCard("HEART", 2, "h2"),
        createCard("HEART", 3, "h3"),
        createCard("HEART", 4, "h4"),
        createCard("CLUB", 5, "c5"), // leftover
      ];
      const result = handler.validateSelection(cards);
      expect(result.isValid).toBe(false);
      expect(result.validMelds.length).toBe(1);
      expect(result.invalidCards.length).toBe(1);
      expect((result.invalidCards[0] as any).id).toBe("c5");
    });

    test("meetsOpenRequirement: false when not opened and score < 51", () => {
      const cards = [
        createCard("HEART", 5, "h5"),
        createCard("HEART", 6, "h6"),
        createCard("HEART", 7, "h7"),
      ];
      const result = handler.validateSelection(cards);
      expect(result.meetsOpenRequirement).toBe(false);
      expect(result.score).toBe(5 + 6 + 7); // 18
    });

    test("meetsOpenRequirement: true when already opened", () => {
      // Simulate player already opened
      (handler as any).currentServerState.players[0].hasOpened = true;
      const cards = [
        createCard("HEART", 5, "h5"),
        createCard("HEART", 6, "h6"),
        createCard("HEART", 7, "h7"),
      ];
      const result = handler.validateSelection(cards);
      expect(result.meetsOpenRequirement).toBe(true);
    });

    test("meetsOpenRequirement: true when score >= 51", () => {
      const cards = [
        createCard("HEART", 10, "h10"),
        createCard("HEART", 11, "h11"),
        createCard("HEART", 12, "h12"),
        createCard("HEART", 13, "h13"),
        createCard("CLUB", 10, "c10"),
        createCard("CLUB", 10, "c10b"), // joker? not needed, just high values
      ];
      // sum > 51
      const result = handler.validateSelection(cards);
      expect(result.score).toBeGreaterThanOrEqual(51);
      expect(result.meetsOpenRequirement).toBe(true);
    });
  });

  describe("sortMeldData", () => {
    test("sorts runs by value ascending", () => {
      const meldData: CardData[] = [
        { id: "c1", suit: "HEART", value: 10, isFaceUp: true },
        { id: "c2", suit: "HEART", value: 8, isFaceUp: true },
        { id: "c3", suit: "HEART", value: 9, isFaceUp: true },
      ];
      const sorted = (handler as any).sortMeldData(meldData);
      expect(sorted.map((c: CardData) => c.value)).toEqual([8, 9, 10]);
    });

    test("sorts sets by suit order then value", () => {
      const meldData: CardData[] = [
        { id: "c1", suit: "SPADE", value: 7, isFaceUp: true },
        { id: "c2", suit: "HEART", value: 7, isFaceUp: true },
        { id: "c3", suit: "CLUB", value: 7, isFaceUp: true },
      ];
      const sorted = (handler as any).sortMeldData(meldData);
      // Suit order: CLUB(0), DIAMOND(1), HEART(2), SPADE(3)
      expect(sorted.map((c: CardData) => c.suit)).toEqual([
        "CLUB",
        "HEART",
        "SPADE",
      ]);
    });

    test("jokers are placed at the end", () => {
      const meldData: CardData[] = [
        { id: "c1", suit: "HEART", value: 8, isFaceUp: true },
        { id: "j1", suit: "JOKER_RED", value: 0, isFaceUp: true },
        { id: "c2", suit: "HEART", value: 9, isFaceUp: true },
      ];
      const sorted = (handler as any).sortMeldData(meldData);
      expect(sorted[2].suit).toBe("JOKER_RED");
    });
  });

  describe("resetDrawTracking", () => {
    test("resets all draw-related flags", () => {
      (handler as any).drewFromDiscardId = "some-id";
      (handler as any).tookFinishingCard = true;
      (handler as any).drawnCardUsedInMeld = true;

      (handler as any).resetDrawTracking();

      expect((handler as any).drewFromDiscardId).toBeNull();
      expect((handler as any).tookFinishingCard).toBe(false);
      expect((handler as any).drawnCardUsedInMeld).toBe(false);
    });
  });
});
