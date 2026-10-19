import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import { SocketEvent } from "../../../../shared";
import type { Server, Socket } from "socket.io";
import { SocketRegistry } from "../socket/socket-registry";
import { GameBroadcaster } from "./game-broadcaster";

function makeSocket(id: string) {
  return { id, emit: jest.fn(), to: jest.fn() } as unknown as Socket;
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

describe("GameBroadcaster", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it("broadcasts public state and per-player hand updates", () => {
    const h = setup();
    const socket = makeSocket("s1");
    h.socketMap.set("s1", socket);
    h.sockets.setMapping("s1", "p1");

    const gameState = {
      getPublicState: jest.fn().mockReturnValue({ version: 5 }),
      getPrivateState: jest.fn().mockReturnValue({
        myHand: [{ id: "c1" }],
        drewFinishingCard: true,
      }),
      getHandSizes: jest.fn().mockReturnValue({ p1: 1 }),
    };
    h.gameStates.set("R1", gameState);
    h.roomManager.getRoom.mockReturnValue({
      players: [{ id: "p1" }, { id: "p2" }],
    });

    h.broadcaster.broadcastGameState("R1");

    expect(h.io.to).toHaveBeenCalledWith("R1");
    expect(h.roomEmit).toHaveBeenCalledWith(SocketEvent.GAME_STATE_UPDATE, {
      version: 5,
    });
    expect(socket.emit).toHaveBeenCalledWith(SocketEvent.MY_HAND_UPDATE, {
      myHand: [{ id: "c1" }],
      drewFinishingCard: true,
      version: 5,
    });
    expect(h.onStateBroadcast).toHaveBeenCalledWith("R1");
  });

  it("skips the hand update when a player's hand is unchanged", () => {
    const h = setup();
    const socket = makeSocket("s1");
    h.socketMap.set("s1", socket);
    h.sockets.setMapping("s1", "p1");

    let hand = [{ id: "c1" }];
    const gameState = {
      getPublicState: jest.fn().mockReturnValue({ version: 1 }),
      getPrivateState: jest.fn(() => ({
        myHand: hand,
        drewFinishingCard: false,
      })),
      getHandSizes: jest.fn().mockReturnValue({}),
    };
    h.gameStates.set("R1", gameState);
    h.roomManager.getRoom.mockReturnValue({ players: [{ id: "p1" }] });

    h.broadcaster.broadcastGameState("R1");
    expect(socket.emit).toHaveBeenCalledTimes(1);

    // Same hand, new version: nothing to send.
    (gameState.getPublicState as jest.Mock).mockReturnValue({ version: 2 });
    h.broadcaster.broadcastGameState("R1");
    expect(socket.emit).toHaveBeenCalledTimes(1);

    // Hand changed: send again.
    hand = [{ id: "c1" }, { id: "c2" }];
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
      getPublicState: jest.fn().mockReturnValue({ version: 1 }),
      getPrivateState: jest.fn(() => ({
        myHand: [{ id: "c1" }],
        drewFinishingCard,
      })),
      getHandSizes: jest.fn().mockReturnValue({}),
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

  it("clearRoom forgets a deleted room's hand signatures", () => {
    const h = setup();
    const socket = makeSocket("s1");
    h.socketMap.set("s1", socket);
    h.sockets.setMapping("s1", "p1");

    const gameState = {
      getPublicState: jest.fn().mockReturnValue({ version: 1 }),
      getPrivateState: jest.fn(() => ({
        myHand: [{ id: "c1" }],
        drewFinishingCard: false,
      })),
      getHandSizes: jest.fn().mockReturnValue({}),
    };
    h.gameStates.set("R1", gameState);
    h.roomManager.getRoom.mockReturnValue({ players: [{ id: "p1" }] });

    h.broadcaster.broadcastGameState("R1");
    h.broadcaster.clearRoom("R1");
    h.broadcaster.broadcastGameState("R1");

    // A fresh room state must re-send the hand even if ids repeat.
    expect(socket.emit).toHaveBeenCalledTimes(2);
  });

  it("skips players without a socket mapping", () => {
    const h = setup();
    const gameState = {
      getPublicState: jest.fn().mockReturnValue({ version: 1 }),
      getPrivateState: jest.fn(),
      getHandSizes: jest.fn().mockReturnValue({}),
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

  it("broadcasts a mid-turn delta for the acting player", () => {
    const h = setup();
    const delta = { phase: "MELD", version: 4 };
    h.gameStates.set("R1", { getPublicDeltaFor: jest.fn(() => delta) });
    h.roomManager.getRoom.mockReturnValue({ players: [] });

    h.broadcaster.broadcastGameDelta("R1", "p1");

    expect(h.roomEmit).toHaveBeenCalledWith(
      SocketEvent.GAME_STATE_DELTA,
      delta,
    );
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
