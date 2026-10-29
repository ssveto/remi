import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import { SocketEvent } from "../../../../shared";
import type {
  CardData,
  GameStateUpdate,
} from "../../../../shared/types/socket-events";
import type { Server, Socket } from "socket.io";
import { SocketRegistry } from "../socket/socket-registry";
import { GameBroadcaster } from "./game-broadcaster";

function makeSocket(id: string) {
  return { id, emit: jest.fn(), to: jest.fn() } as unknown as Socket;
}

function card(id: string): CardData {
  return { id, suit: "HEART", value: 10, isFaceUp: true };
}

function makeState(overrides: Partial<GameStateUpdate> = {}): GameStateUpdate {
  return {
    currentPlayerId: "p1",
    currentPlayerName: "P1",
    phase: "MELD" as GameStateUpdate["phase"],
    cumulativeScores: [],
    version: 5,
    currentRound: 1,
    totalRounds: 3,
    players: [
      {
        id: "p1",
        name: "P1",
        handSize: 1,
        hasOpened: true,
        melds: [[card("m1"), card("m2"), card("m3")]],
        isCurrentPlayer: true,
        isConnected: true,
        score: 0,
        predictionStreak: 0,
      },
      {
        id: "p2",
        name: "P2",
        handSize: 2,
        hasOpened: false,
        melds: [],
        isCurrentPlayer: false,
        isConnected: true,
        score: 0,
        predictionStreak: 0,
      },
    ],
    drawPileSize: 40,
    discardPileTop: card("d1"),
    finishingCard: null,
    finishingCardDrawn: false,
    predictionRevealed: false,
    turnNumber: 1,
    gameStartTime: 0,
    ...overrides,
  };
}

function setup() {
  const roomEmit = jest.fn();
  const socketMap = new Map<string, Socket>();
  const io = {
    to: jest.fn().mockReturnValue({ emit: roomEmit }),
    sockets: { sockets: socketMap },
  } as unknown as Server;

  const sockets = new SocketRegistry(io);
  const gameStates = new Map();
  const roomManager = {
    getRoom: jest.fn(),
    getPublicRooms: jest.fn().mockReturnValue([{ id: "R1" }]),
  };
  const onStateBroadcast = jest.fn();

  const broadcaster = new GameBroadcaster({
    io,
    roomManager: roomManager as never,
    gameStates: gameStates as never,
    sockets,
    onStateBroadcast,
  });

  return {
    broadcaster,
    io,
    roomEmit,
    socketMap,
    sockets,
    gameStates,
    roomManager,
    onStateBroadcast,
  };
}

/** Encoded payload emitted on a given event, from the room emit mock. */
function emittedPayload(roomEmit: jest.Mock, event: string): any {
  const call = roomEmit.mock.calls.find((args) => args[0] === event);
  return call?.[1];
}

describe("GameBroadcaster", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it("sends the first state payload plainly and later ones encoded", () => {
    const h = setup();
    const socket = makeSocket("s1");
    h.socketMap.set("s1", socket);
    h.sockets.setMapping("s1", "p1");

    let version = 5;
    const gameState = {
      getPublicState: jest.fn(() => makeState({ version })),
      getPrivateState: jest.fn().mockReturnValue({
        myHand: [card("c1")],
        drewFinishingCard: true,
      }),
      getHandSizes: jest.fn().mockReturnValue({ p1: 1 }),
      getVersion: jest.fn(() => version),
    };
    h.gameStates.set("R1", gameState);
    h.roomManager.getRoom.mockReturnValue({
      players: [{ id: "p1" }, { id: "p2" }],
    });

    h.broadcaster.broadcastGameState("R1");

    expect(h.io.to).toHaveBeenCalledWith("R1");

    // First payload: plain. Encoding a full dictionary would be larger, and the
    // receiver has nothing cached yet.
    const first = emittedPayload(h.roomEmit, SocketEvent.GAME_STATE_UPDATE);
    expect(first.format).toBeUndefined();
    expect(first.version).toBe(5);
    expect(first.players[0].melds[0][0]).toEqual(card("m1"));

    // Second payload: incremental wire form, melds as card ids into the
    // dictionary the first payload seeded.
    version = 6;
    h.broadcaster.broadcastGameState("R1");
    const second = h.roomEmit.mock.calls[
      h.roomEmit.mock.calls.length - 1
    ][1] as any;
    expect(second.format).toBe("d1");
    expect(second.state.version).toBe(6);
    expect(second.players[0].melds).toEqual([["m1", "m2", "m3"]]);
    // Every definition is already in the receiver's dictionary.
    expect(second.cards).toHaveLength(0);

    expect(socket.emit).toHaveBeenCalledWith(SocketEvent.MY_HAND_UPDATE, {
      myHand: [card("c1")],
      drewFinishingCard: true,
      version: 5,
    });
    expect(h.onStateBroadcast).toHaveBeenCalledWith("R1");
  });

  it("sends each card definition only once per room", () => {
    const h = setup();
    const socket = makeSocket("s1");
    h.socketMap.set("s1", socket);
    h.sockets.setMapping("s1", "p1");

    let state = makeState();
    const gameState = {
      getPublicState: jest.fn(() => state),
      getPrivateState: jest
        .fn()
        .mockReturnValue({ myHand: [], drewFinishingCard: false }),
      getHandSizes: jest.fn().mockReturnValue({}),
      getVersion: jest.fn().mockReturnValue(5),
    };
    h.gameStates.set("R1", gameState);
    h.roomManager.getRoom.mockReturnValue({ players: [{ id: "p1" }] });

    // The first payload is plain and defines the whole table.
    h.broadcaster.broadcastGameState("R1");
    const first = h.roomEmit.mock.calls[
      h.roomEmit.mock.calls.length - 1
    ][1] as any;
    expect(first.format).toBeUndefined();
    expect(first.players[0].melds[0][0]).toEqual(card("m1"));

    // Same table, one new version: no definitions should be re-sent.
    state = { ...state, version: 6 };
    h.broadcaster.broadcastGameState("R1");
    const second = h.roomEmit.mock.calls[
      h.roomEmit.mock.calls.length - 1
    ][1] as any;
    expect(second.state.version).toBe(6);
    expect(second.cards).toHaveLength(0);
  });

  it("sends a new meld card's definition when one appears", () => {
    const h = setup();
    const socket = makeSocket("s1");
    h.socketMap.set("s1", socket);
    h.sockets.setMapping("s1", "p1");

    let state = makeState();
    const gameState = {
      getPublicState: jest.fn(() => state),
      getPrivateState: jest
        .fn()
        .mockReturnValue({ myHand: [], drewFinishingCard: false }),
      getHandSizes: jest.fn().mockReturnValue({}),
      getVersion: jest.fn().mockReturnValue(5),
    };
    h.gameStates.set("R1", gameState);
    h.roomManager.getRoom.mockReturnValue({ players: [{ id: "p1" }] });

    h.broadcaster.broadcastGameState("R1");

    state = makeState({
      version: 6,
      players: [
        {
          ...makeState().players[0],
          melds: [[card("m1"), card("m2"), card("m3"), card("m4")]],
        },
        makeState().players[1],
      ],
    });
    h.broadcaster.broadcastGameState("R1");

    const payload = h.roomEmit.mock.calls[
      h.roomEmit.mock.calls.length - 1
    ][1] as any;
    expect(payload.cards.map((c: CardData) => c.id)).toEqual(["m4"]);
    expect(payload.players[0].melds[0]).toEqual(["m1", "m2", "m3", "m4"]);
  });

  it("includes avatars only when the roster changed", () => {
    const h = setup();
    const socket = makeSocket("s1");
    h.socketMap.set("s1", socket);
    h.sockets.setMapping("s1", "p1");

    let state = makeState();
    state = {
      ...state,
      players: state.players.map((p) => ({
        ...p,
        avatarUrl: `/a/${p.id}.webp`,
      })),
    };
    const gameState = {
      getPublicState: jest.fn(() => state),
      getPrivateState: jest
        .fn()
        .mockReturnValue({ myHand: [], drewFinishingCard: false }),
      getHandSizes: jest.fn().mockReturnValue({}),
      getVersion: jest.fn().mockReturnValue(5),
    };
    h.gameStates.set("R1", gameState);
    h.roomManager.getRoom.mockReturnValue({
      players: [{ id: "p1" }, { id: "p2" }],
    });

    h.broadcaster.broadcastGameState("R1");
    expect(
      (h.roomEmit.mock.calls[h.roomEmit.mock.calls.length - 1][1] as any)
        .players[0].avatarUrl,
    ).toBe("/a/p1.webp");

    // Same roster: avatars omitted, the client keeps its cache.
    state = { ...state, version: 6 };
    h.broadcaster.broadcastGameState("R1");
    expect(
      (h.roomEmit.mock.calls[h.roomEmit.mock.calls.length - 1][1] as any)
        .players[0].avatarUrl,
    ).toBeUndefined();
  });

  it("skips the hand update when a player's hand is unchanged", () => {
    const h = setup();
    const socket = makeSocket("s1");
    h.socketMap.set("s1", socket);
    h.sockets.setMapping("s1", "p1");

    let hand = [card("c1")];
    let version = 1;
    const gameState = {
      getPublicState: jest.fn(() => makeState({ version })),
      getPrivateState: jest.fn(() => ({
        myHand: hand,
        drewFinishingCard: false,
      })),
      getHandSizes: jest.fn().mockReturnValue({}),
      getVersion: jest.fn(() => version),
    };
    h.gameStates.set("R1", gameState);
    h.roomManager.getRoom.mockReturnValue({ players: [{ id: "p1" }] });

    h.broadcaster.broadcastGameState("R1");
    expect(socket.emit).toHaveBeenCalledTimes(1);

    // Same hand, new version: nothing to send.
    version = 2;
    h.broadcaster.broadcastGameState("R1");
    expect(socket.emit).toHaveBeenCalledTimes(1);

    // Hand changed: send again.
    hand = [card("c1"), card("c2")];
    h.broadcaster.broadcastGameState("R1");
    expect(socket.emit).toHaveBeenCalledTimes(2);
  });

  it("re-sends after the finishing-card flag flips", () => {
    const h = setup();
    const socket = makeSocket("s1");
    h.socketMap.set("s1", socket);
    h.sockets.setMapping("s1", "p1");

    let drewFinishingCard = false;
    const gameState = {
      getPublicState: jest.fn(() => makeState()),
      getPrivateState: jest.fn(() => ({
        myHand: [card("c1")],
        drewFinishingCard,
      })),
      getHandSizes: jest.fn().mockReturnValue({}),
      getVersion: jest.fn().mockReturnValue(5),
    };
    h.gameStates.set("R1", gameState);
    h.roomManager.getRoom.mockReturnValue({ players: [{ id: "p1" }] });

    h.broadcaster.broadcastGameState("R1");
    h.broadcaster.broadcastGameState("R1");
    expect(socket.emit).toHaveBeenCalledTimes(1);

    drewFinishingCard = true;
    h.broadcaster.broadcastGameState("R1");
    expect(socket.emit).toHaveBeenCalledTimes(2);
  });

  it("clearRoom forgets hand signatures and the card dictionary", () => {
    const h = setup();
    const socket = makeSocket("s1");
    h.socketMap.set("s1", socket);
    h.sockets.setMapping("s1", "p1");

    const gameState = {
      getPublicState: jest.fn(() => makeState()),
      getPrivateState: jest.fn(() => ({
        myHand: [card("c1")],
        drewFinishingCard: false,
      })),
      getHandSizes: jest.fn().mockReturnValue({}),
      getVersion: jest.fn().mockReturnValue(5),
    };
    h.gameStates.set("R1", gameState);
    h.roomManager.getRoom.mockReturnValue({ players: [{ id: "p1" }] });

    h.broadcaster.broadcastGameState("R1");
    h.broadcaster.clearRoom("R1");
    h.broadcaster.broadcastGameState("R1");

    // A fresh room state must re-send the hand and the dictionary; with the
    // dictionary gone, the payload falls back to plain.
    expect(socket.emit).toHaveBeenCalledTimes(2);
    const afterClear = h.roomEmit.mock.calls[
      h.roomEmit.mock.calls.length - 1
    ][1] as any;
    expect(afterClear.format).toBeUndefined();
    expect(afterClear.players[0].melds[0][0]).toEqual(card("m1"));
  });

  it("skips players without a socket mapping", () => {
    const h = setup();
    const gameState = {
      getPublicState: jest.fn(() => makeState()),
      getPrivateState: jest.fn(),
      getHandSizes: jest.fn().mockReturnValue({}),
      getVersion: jest.fn().mockReturnValue(5),
    };
    h.gameStates.set("R1", gameState);
    h.roomManager.getRoom.mockReturnValue({ players: [{ id: "offline" }] });

    h.broadcaster.broadcastGameState("R1");

    expect(gameState.getPrivateState).not.toHaveBeenCalled();
    expect(h.onStateBroadcast).toHaveBeenCalledWith("R1");
  });

  it("does nothing when the game or room is gone", () => {
    const h = setup();
    h.broadcaster.broadcastGameState("R1");
    expect(h.io.to).not.toHaveBeenCalled();

    h.gameStates.set("R1", { getPublicState: jest.fn() });
    h.roomManager.getRoom.mockReturnValue(undefined);
    h.broadcaster.broadcastGameState("R1");
    expect(h.io.to).not.toHaveBeenCalled();
  });

  it("broadcasts an encoded mid-turn delta for the acting player", () => {
    const h = setup();
    const delta = {
      version: 4,
      currentPlayerId: "p1",
      phase: "MELD" as GameStateUpdate["phase"],
      drawPileSize: 39,
      discardPileTop: card("d2"),
      discardCardDrawnId: null,
      jokerDiscardPending: false,
      changedPlayers: [makeState().players[0]],
    };
    h.gameStates.set("R1", {
      getPublicDeltaFor: jest.fn(() => delta),
      getPublicState: jest.fn(() => makeState()),
      getPrivateState: jest.fn(() => ({
        myHand: [],
        drewFinishingCard: false,
      })),
      getHandSizes: jest.fn(() => ({})),
      getVersion: jest.fn(() => 4),
    });
    h.roomManager.getRoom.mockReturnValue({ players: [] });

    // Seed the dictionary the way a game does (one plain state broadcast).
    h.broadcaster.broadcastGameState("R1");

    h.broadcaster.broadcastGameDelta("R1", "p1");

    const payload = emittedPayload(h.roomEmit, SocketEvent.GAME_STATE_DELTA);
    expect(payload.format).toBe("d1");
    expect(payload.delta.version).toBe(4);
    expect(payload.changedPlayers[0].melds).toEqual([["m1", "m2", "m3"]]);
    expect(payload.discardPileTopId).toBe("d2");
  });

  it("forwards extra changed players so their melds land in the same patch", () => {
    const h = setup();
    const [p1, p2] = makeState().players;
    const delta = {
      version: 4,
      currentPlayerId: "p1",
      phase: "MELD" as GameStateUpdate["phase"],
      drawPileSize: 39,
      discardPileTop: card("d2"),
      discardCardDrawnId: null,
      jokerDiscardPending: false,
      changedPlayers: [p1, { ...p2, melds: [[card("m4")]] }],
    };
    const getPublicDeltaFor = jest.fn(
      (_playerId: string, _extraChangedPlayerIds: string[] = []) => delta,
    );
    h.gameStates.set("R1", {
      getPublicDeltaFor,
      getPublicState: jest.fn(() => makeState()),
      getPrivateState: jest.fn(() => ({
        myHand: [],
        drewFinishingCard: false,
      })),
      getHandSizes: jest.fn(() => ({})),
      getVersion: jest.fn(() => 4),
    });
    h.roomManager.getRoom.mockReturnValue({ players: [] });

    h.broadcaster.broadcastGameState("R1");
    h.broadcaster.broadcastGameDelta("R1", "p1", ["p2"]);

    expect(getPublicDeltaFor).toHaveBeenCalledWith("p1", ["p2"]);
    const payload = emittedPayload(h.roomEmit, SocketEvent.GAME_STATE_DELTA);
    expect(payload.changedPlayers.map((p: any) => p.id)).toEqual(["p1", "p2"]);
    expect(payload.changedPlayers[1].melds).toEqual([["m4"]]);
  });

  it("sends the first delta plainly when nothing has been broadcast yet", () => {
    const h = setup();
    const delta = {
      version: 1,
      currentPlayerId: "p1",
      phase: "MELD" as GameStateUpdate["phase"],
      drawPileSize: 39,
      discardPileTop: card("d2"),
      discardCardDrawnId: null,
      jokerDiscardPending: false,
      changedPlayers: [makeState().players[0]],
    };
    h.gameStates.set("R1", { getPublicDeltaFor: jest.fn(() => delta) });
    h.roomManager.getRoom.mockReturnValue({ players: [] });

    h.broadcaster.broadcastGameDelta("R1", "p1");

    // Encoding would need the whole dictionary, which is larger than the delta.
    const payload = emittedPayload(h.roomEmit, SocketEvent.GAME_STATE_DELTA);
    expect(payload.format).toBeUndefined();
    expect(payload.changedPlayers[0].melds[0][0]).toEqual(card("m1"));

    // That plain payload seeded the dictionary, so the next one is encoded.
    h.broadcaster.broadcastGameDelta("R1", "p1");
    const next = h.roomEmit.mock.calls[
      h.roomEmit.mock.calls.length - 1
    ][1] as any;
    expect(next.format).toBe("d1");
    expect(next.cards).toHaveLength(0);
  });

  it("publishes a restarted deadline without re-broadcasting state", () => {
    const h = setup();
    const getPublicState = jest.fn();
    h.gameStates.set("R1", {
      getTurnDeadline: jest.fn(() => 1_700_000_000_000),
      getPublicState,
      getPrivateState: jest.fn(),
    } as never);
    h.roomManager.getRoom.mockReturnValue({ players: [] });

    h.broadcaster.publishTurnDeadline("R1");

    const payload = emittedPayload(h.roomEmit, SocketEvent.TURN_DEADLINE);
    expect(payload.turnDeadline).toBe(1_700_000_000_000);
    expect(payload.serverTime).toEqual(expect.any(Number));
    // A chat line or a hand reorder must not trigger a full state encode.
    expect(getPublicState).not.toHaveBeenCalled();
    expect(emittedPayload(h.roomEmit, SocketEvent.GAME_STATE_UPDATE)).toBe(
      undefined,
    );
  });

  it("sendGameSync emits one authoritative, full snapshot to the player", () => {
    const h = setup();
    const socket = makeSocket("s1");
    h.socketMap.set("s1", socket);
    h.sockets.setMapping("s1", "p1");

    const state = makeState();
    h.gameStates.set("R1", {
      getPublicState: jest.fn(() => state),
      getPrivateState: jest.fn(() => ({
        myHand: [card("h1")],
        drewFinishingCard: false,
      })),
      getVersion: jest.fn(() => state.version),
    });

    h.broadcaster.sendGameSync("R1", "p1");

    const [event, payload] = (
      socket.emit as unknown as jest.Mock
    ).mock.calls.find(
      (call: unknown[]) => call[0] === SocketEvent.GAME_SYNC,
    )! as [string, any];

    expect(event).toBe(SocketEvent.GAME_SYNC);
    // Encoded with full:true. The sync is the one message allowed to rebuild the
    // receiver's card dictionary, so it must carry every definition the state
    // references — otherwise sender and receiver drift and every later
    // incremental payload becomes undecodable.
    expect(payload.format).toBe("d1");
    expect(payload.full).toBe(true);
    expect(payload.state.version).toBe(state.version);
    expect(payload.players[0].melds[0]).toEqual(["m1", "m2", "m3"]);
    expect(payload.myHandIds).toEqual(["h1"]);
    expect(payload.cards.map((c: CardData) => c.id).sort()).toEqual([
      "d1",
      "h1",
      "m1",
      "m2",
      "m3",
    ]);

    // A sync is private: it must not go to the room.
    expect(h.roomEmit).not.toHaveBeenCalledWith(
      SocketEvent.GAME_STATE_UPDATE,
      expect.anything(),
    );
  });

  it("a sync replaces the room dictionary instead of unioning into it", () => {
    const h = setup();
    const socket = makeSocket("s1");
    h.socketMap.set("s1", socket);
    h.sockets.setMapping("s1", "p1");

    let state = makeState();
    const gameState = {
      getPublicState: jest.fn(() => state),
      getPrivateState: jest
        .fn()
        .mockReturnValue({ myHand: [], drewFinishingCard: false }),
      getHandSizes: jest.fn(() => ({})),
      getVersion: jest.fn(() => state.version),
    };
    h.gameStates.set("R1", gameState);
    h.roomManager.getRoom.mockReturnValue({ players: [{ id: "p1" }] });

    // A plain first broadcast teaches the room the whole table (m1..m3, d1).
    h.broadcaster.broadcastGameState("R1");

    // The table shrinks to a single meld card, then the player resyncs.
    state = makeState();
    state.players[0].melds = [state.players[0].melds[0].slice(0, 1)];
    h.broadcaster.sendGameSync("R1", "p1");

    // A card that appeared after the sync must be sent, not assumed known: the
    // server's dictionary is now exactly what the sync carried.
    state = makeState({ version: 77 });
    state.players[0].melds = [
      [card("m1"), card("m2"), card("m3"), card("brand-new")],
    ];
    h.broadcaster.broadcastGameState("R1");

    const payload = h.roomEmit.mock.calls[
      h.roomEmit.mock.calls.length - 1
    ][1] as any;
    expect(payload.cards.map((c: CardData) => c.id)).toContain("brand-new");
  });
  it("broadcasts room updates", () => {
    const h = setup();
    const payload = { id: "R1", players: [] };
    h.roomManager.getRoom.mockReturnValue({ toJSON: () => payload });

    h.broadcaster.broadcastRoomUpdate("R1");

    expect(h.roomEmit).toHaveBeenCalledWith(SocketEvent.ROOM_UPDATED, payload);
  });

  it("coalesces lobby refreshes into one emit per window", () => {
    const h = setup();

    h.broadcaster.broadcastPublicRooms();
    h.broadcaster.broadcastPublicRooms();
    h.broadcaster.broadcastPublicRooms();
    jest.advanceTimersByTime(100);

    expect(h.roomEmit).toHaveBeenCalledTimes(1);
    expect(h.roomEmit).toHaveBeenCalledWith(SocketEvent.ROOM_LIST, [
      { id: "R1" },
    ]);

    h.broadcaster.broadcastPublicRooms();
    jest.advanceTimersByTime(100);
    expect(h.roomEmit).toHaveBeenCalledTimes(2);
  });

  it("dispose cancels a pending lobby refresh", () => {
    const h = setup();

    h.broadcaster.broadcastPublicRooms();
    h.broadcaster.dispose();
    jest.advanceTimersByTime(200);

    expect(h.roomEmit).not.toHaveBeenCalled();
  });

  it("emits to peers only through socket.to", () => {
    const h = setup();
    const peerEmit = jest.fn();
    const socket = {
      id: "s1",
      to: jest.fn().mockReturnValue({ emit: peerEmit }),
    } as unknown as Socket;

    h.broadcaster.emitToRoomExceptSender(
      socket,
      "R1",
      SocketEvent.CHAT_MESSAGE,
      {
        playerId: "p1",
        playerName: "A",
        message: "hi",
        timestamp: 1,
      },
    );

    expect(socket.to).toHaveBeenCalledWith("R1");
    expect(peerEmit).toHaveBeenCalledWith(SocketEvent.CHAT_MESSAGE, {
      playerId: "p1",
      playerName: "A",
      message: "hi",
      timestamp: 1,
    });
  });

  it("emits directly to a socket", () => {
    const h = setup();
    const socket = makeSocket("s1");

    h.broadcaster.emitToSocket(socket, SocketEvent.ERROR, {
      code: "X",
      message: "nope",
    } as never);

    expect(socket.emit).toHaveBeenCalledWith(SocketEvent.ERROR, {
      code: "X",
      message: "nope",
    });
  });
});
