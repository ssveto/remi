import { describe, expect, it, jest } from "@jest/globals";
import { SocketRegistry } from "./socket-registry";

function makeIo(socket?: unknown) {
  return {
    sockets: {
      sockets: {
        get: jest.fn(() => socket),
      },
    },
  } as never;
}

describe("SocketRegistry", () => {
  it("stores both directions and caches the live socket", () => {
    const socket = { id: "s1" };
    const registry = new SocketRegistry(makeIo(socket));

    registry.setMapping("s1", "p1");

    expect(registry.socketToPlayer.get("s1")).toBe("p1");
    expect(registry.playerToSocket.get("p1")).toBe("s1");
    expect(registry.playerSockets.get("p1")).toBe(socket);
    expect(registry.getPlayerId("s1")).toBe("p1");
    expect(registry.getSocketId("p1")).toBe("s1");
    expect(registry.getSocket("p1")).toBe(socket);
  });

  it("does not clobber a newer reverse mapping on a stale socket", () => {
    const registry = new SocketRegistry(makeIo());
    registry.setMapping("old-socket", "p1");
    registry.setMapping("new-socket", "p1");

    registry.clearMapping("old-socket", "p1");

    expect(registry.socketToPlayer.has("old-socket")).toBe(false);
    expect(registry.getSocketId("p1")).toBe("new-socket");
  });

  it("removes the cached socket only when it belongs to that socket id", () => {
    const registry = new SocketRegistry(makeIo());
    const socket = { id: "new-socket" };
    (
      registry as unknown as {
        io: { sockets: { sockets: { get: jest.Mock } } };
      }
    ).io.sockets.sockets.get.mockReturnValue(socket);
    registry.setMapping("new-socket", "p1");

    registry.clearMapping("stale-socket", "p1");
    expect(registry.playerSockets.get("p1")).toBe(socket);

    registry.clearMapping("new-socket", "p1");
    expect(registry.playerSockets.get("p1")).toBeUndefined();
    expect(registry.playerToSocket.get("p1")).toBeUndefined();
  });

  it("falls back to the io lookup when the cached socket is missing", () => {
    const socket = { id: "s9" };
    const registry = new SocketRegistry(makeIo());
    (
      registry as unknown as { playerToSocket: Map<string, string> }
    ).playerToSocket.set("p9", "s9");
    const io = (
      registry as unknown as {
        io: { sockets: { sockets: { get: jest.Mock } } };
      }
    ).io;
    io.sockets.sockets.get.mockReturnValue(socket);

    expect(registry.getSocket("p9")).toBe(socket);
  });

  it("repairs a stale mapping from socket.data.playerId", () => {
    const socket = { id: "s1", data: { playerId: "p1" } };
    const registry = new SocketRegistry(makeIo(socket));

    expect(registry.repairFromSocketData(socket as never)).toBe("p1");
    expect(registry.getPlayerId("s1")).toBe("p1");
  });

  it("returns undefined when the socket carries no identity", () => {
    const registry = new SocketRegistry(makeIo());
    expect(
      registry.repairFromSocketData({ id: "s1", data: {} } as never),
    ).toBeUndefined();
  });

  it("clears every mapping on shutdown", () => {
    const registry = new SocketRegistry(makeIo());
    registry.setMapping("s1", "p1");

    registry.clearAll();

    expect(registry.socketToPlayer.size).toBe(0);
    expect(registry.playerToSocket.size).toBe(0);
    expect(registry.playerSockets.size).toBe(0);
  });
});
