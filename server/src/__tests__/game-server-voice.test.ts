// server/src/__tests__/game-server-voice.test.ts
import { GameServer } from "../game-server";
import { SocketEvent } from "../../../shared";

jest.mock("../room-manager");
jest.mock("../models/ServerGameState");
jest.mock("../game/ServerAIManager", () => ({
  ServerAIManager: jest.fn().mockImplementation(() => ({
    initialize: jest.fn(),
    runTurn: jest.fn(),
    notifyOpponentAction: jest.fn(),
  })),
}));

function createMockSocket(id: string) {
  return {
    id,
    join: jest.fn(),
    leave: jest.fn(),
    emit: jest.fn(),
    on: jest.fn(),
    to: jest.fn().mockReturnThis(),
    broadcast: { to: jest.fn().mockReturnThis(), emit: jest.fn() },
    data: {} as any,
  };
}

function createMockIO() {
  return {
    on: jest.fn(),
    to: jest.fn().mockReturnThis(),
    emit: jest.fn(),
    sockets: { sockets: { get: jest.fn() } },
  };
}

describe("GameServer VOICE_CLIP", () => {
  let gameServer: any;
  let mockIO: any;
  let connectionHandler: Function;
  let mockRoomManager: any;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();

    mockIO = createMockIO();
    mockIO.on.mockImplementation((event: string, handler: Function) => {
      if (event === "connection") connectionHandler = handler;
    });

    gameServer = new GameServer(mockIO);

    const { RoomManager } = require("../room-manager");
    mockRoomManager = RoomManager.mock.instances[0];
  });

  test("happy path: sender clip is relayed to peer but not back to sender", async () => {
    const sender = createMockSocket("socket-sender");
    sender.data.playerId = "player-sender";
    // The server patches `socket.emit` on connection (for redaction/logging);
    // hold onto the underlying mock so the relayed call can be asserted.
    const originalSenderEmit = sender.emit;
    const peer = createMockSocket("socket-peer");
    peer.data.playerId = "player-peer";

    mockRoomManager.getRoomIdForPlayer.mockImplementation((pid: string) => {
      if (pid === "player-sender") return "room-1";
      if (pid === "player-peer") return "room-1";
      return null;
    });

    connectionHandler(sender);
    connectionHandler(peer);

    const senderHandlerCall = sender.on.mock.calls.find(
      ([e]: [string]) => e === SocketEvent.VOICE_CLIP,
    );
    expect(senderHandlerCall).toBeDefined();
    const [, senderHandler] = senderHandlerCall!;

    const buffer = new Uint8Array([1, 2, 3]).buffer;
    await senderHandler(
      { roomId: "room-1", clipId: "clip-1", durationMs: 2000 },
      buffer,
    );

    expect(sender.to).toHaveBeenCalledWith("room-1");
    expect(originalSenderEmit).toHaveBeenCalledWith(
      SocketEvent.VOICE_CLIP,
      { from: "player-sender", clipId: "clip-1", durationMs: 2000 },
      expect.any(ArrayBuffer),
    );
    const emittedBuffer = (originalSenderEmit as jest.Mock).mock.calls[0][2] as
      ArrayBuffer | undefined;
    expect(new Uint8Array(emittedBuffer as ArrayBuffer)).toEqual(
      new Uint8Array([1, 2, 3]),
    );
  });

  test("rejects clip from sender not in room", async () => {
    const sender = createMockSocket("socket-rogue");
    sender.data.playerId = "rogue-player";
    mockRoomManager.getRoomIdForPlayer.mockReturnValue(null);

    connectionHandler(sender);

    const handlerCall = sender.on.mock.calls.find(
      ([e]: [string]) => e === SocketEvent.VOICE_CLIP,
    );
    expect(handlerCall).toBeDefined();
    const [, handler] = handlerCall!;

    const buffer = new Uint8Array([1, 2, 3]).buffer;
    await handler(
      { roomId: "room-fake", clipId: "clip-1", durationMs: 2000 },
      buffer,
    );

    expect(sender.to).not.toHaveBeenCalled();
    expect(mockIO.to).not.toHaveBeenCalled();
  });
});
