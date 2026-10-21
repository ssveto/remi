import type { Socket } from "socket.io";
import { ErrorCode, createError } from "../../../../shared";
import type { RoomManager } from "../../room-manager";
import type { ServerGameState } from "../../models/ServerGameState";
import type { SocketRegistry } from "../socket/socket-registry";
import type { GameContextResult } from "./types";

export interface GameContextDeps {
  roomManager: RoomManager;
  gameStates: Map<string, ServerGameState>;
  sockets: SocketRegistry;
}

/**
 * Resolve the caller of a game action.
 *
 * Repairs a stale socket mapping from `socket.data.playerId` (set by a
 * successful REJOIN_ROOM) and derives the room from the authenticated socket.
 * Gameplay requests no longer carry a room id, so a stale client cannot aim an
 * action at a table it is not sitting at.
 *
 * Failures are *returned*, not emitted: ack-based callers answer the action,
 * while legacy callers emit the ERROR event themselves.
 */
export function createGameContextResolver(
  deps: GameContextDeps,
): (socket: Socket, roomId?: string) => GameContextResult {
  return (socket: Socket, roomId?: string): GameContextResult => {
    let playerId = deps.sockets.getPlayerId(socket.id);

    // Defensive: if the explicit map is missing but the socket still knows
    // the player (from a successful REJOIN_ROOM), repair the mapping.
    if (!playerId) {
      playerId = deps.sockets.repairFromSocketData(socket);
    }

    if (!playerId) {
      return {
        playerId: null,
        gameState: null,
        error: createError(ErrorCode.PLAYER_NOT_FOUND),
      };
    }

    const actualRoomId = deps.roomManager.getRoomIdForPlayer(playerId);
    if (!actualRoomId || (roomId !== undefined && actualRoomId !== roomId)) {
      return {
        playerId: null,
        gameState: null,
        error: createError(ErrorCode.UNAUTHORIZED, "Not a member of this room"),
      };
    }

    const gameState = deps.gameStates.get(actualRoomId);
    deps.roomManager.getRoom(actualRoomId)?.updateActivity();

    if (!gameState) {
      return {
        playerId: null,
        gameState: null,
        error: createError(ErrorCode.GAME_NOT_STARTED),
      };
    }

    return { playerId, gameState, roomId: actualRoomId };
  };
}
