// server/src/game/handlers/game-context.test.ts
//
// The action context is the authorisation boundary for every gameplay move.
// Requests no longer carry a room or player id, so the context must derive both
// from the authenticated socket and refuse anything that does not line up.
import { describe, expect, it, jest } from "@jest/globals";
import { ErrorCode } from "../../../../shared";
import { createGameContextResolver } from "./game-context";

function makeSocket(id = "s1") {
  return { id, data: {} } as any;
}

function setup(options: {
  playerId?: string | null;
  roomId?: string | null;
  gameState?: unknown;
}) {
  const sockets = {
    getPlayerId: jest.fn(() => options.playerId ?? null),
    repairFromSocketData: jest.fn(() => options.playerId ?? null),
  };
  const roomManager = {
    getRoomIdForPlayer: jest.fn(() => options.roomId ?? null),
    getRoom: jest.fn(() => ({ updateActivity: jest.fn() })),
  };
  const gameStates = new Map();
  if (options.gameState) gameStates.set(options.roomId, options.gameState);

  const resolve = createGameContextResolver({
    roomManager: roomManager as never,
    gameStates: gameStates as never,
    sockets: sockets as never,
  });

  return { resolve, sockets, roomManager };
}

describe("createGameContextResolver", () => {
  it("derives the room from the authenticated socket", () => {
    const gameState = { id: "game-1" };
    const { resolve } = setup({
      playerId: "p1",
      roomId: "R1",
      gameState,
    });

    const context = resolve(makeSocket());

    expect(context).toEqual({
      playerId: "p1",
      gameState,
      roomId: "R1",
    });
  });

  it("rejects a room the player is not sitting at", () => {
    const { resolve } = setup({
      playerId: "p1",
      roomId: "R1",
      gameState: { id: "game-1" },
    });

    const context = resolve(makeSocket(), "OTHER");

    expect(context.playerId).toBeNull();
    expect(context.error?.code).toBe(ErrorCode.UNAUTHORIZED);
  });

  it("returns PLAYER_NOT_FOUND instead of emitting", () => {
    const { resolve } = setup({ playerId: null });

    const context = resolve(makeSocket());

    expect(context.playerId).toBeNull();
    expect(context.error?.code).toBe(ErrorCode.PLAYER_NOT_FOUND);
  });

  it("repairs a missing socket mapping from socket data", () => {
    const gameState = { id: "game-1" };
    const { resolve, sockets } = setup({
      playerId: "p1",
      roomId: "R1",
      gameState,
    });
    sockets.getPlayerId.mockReturnValue(null as never);

    const context = resolve(makeSocket());

    expect(sockets.repairFromSocketData).toHaveBeenCalled();
    expect(context.playerId).toBe("p1");
  });

  it("returns GAME_NOT_STARTED when the room has no game", () => {
    const { resolve } = setup({ playerId: "p1", roomId: "R1" });

    const context = resolve(makeSocket());

    expect(context.playerId).toBeNull();
    expect(context.error?.code).toBe(ErrorCode.GAME_NOT_STARTED);
  });

  it("touches room activity on a valid action", () => {
    const updateActivity = jest.fn();
    const gameState = { id: "game-1" };
    const sockets = {
      getPlayerId: jest.fn(() => "p1"),
      repairFromSocketData: jest.fn(),
    };
    const roomManager = {
      getRoomIdForPlayer: jest.fn(() => "R1"),
      getRoom: jest.fn(() => ({ updateActivity })),
    };
    const resolve = createGameContextResolver({
      roomManager: roomManager as never,
      gameStates: new Map([["R1", gameState]]) as never,
      sockets: sockets as never,
    });

    resolve(makeSocket());

    expect(updateActivity).toHaveBeenCalled();
  });
});
