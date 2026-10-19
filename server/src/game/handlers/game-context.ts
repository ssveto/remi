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
  emitError(socket: Socket, error: ReturnType<typeof createError>): void;
}

/**
 * Resolve and authorise the caller of a game action.
 *
 * Repairs a stale socket mapping from `socket.data.playerId` (set by a
 * successful REJOIN_ROOM), verifies the player is in the claimed room, and
 * requires an active game. Emits the same errors as the former
 * GameServer.getGameContext().
 */
export function createGameContextResolver(
  deps: GameContextDeps,
): (socket: Socket, roomId: string) => GameContextResult {
  return (socket: Socket, roomId: string): GameContextResult => {
    let playerId = deps.sockets.getPlayerId(socket.id);

    // Defensive: if the explicit map is missing but the socket still knows
    // the player (from a successful REJOIN_ROOM), repair the mapping.
    if (!playerId) {
      playerId = deps.sockets.repairFromSocketData(socket);
    }

    if (!playerId) {
      deps.emitError(socket, createError(ErrorCode.PLAYER_NOT_FOUND));
      return { playerId: null, gameState: null };
    }

    const actualRoomId = deps.roomManager.getRoomIdForPlayer(playerId);
    if (!actualRoomId || actualRoomId !== roomId) {
      deps.emitError(
        socket,
        createError(ErrorCode.UNAUTHORIZED, "Not a member of this room"),
      );
      return { playerId: null, gameState: null };
    }

    const gameState = deps.gameStates.get(roomId);
    deps.roomManager.getRoom(roomId)?.updateActivity();

    if (!gameState) {
      deps.emitError(socket, createError(ErrorCode.GAME_NOT_STARTED));
      return { playerId: null, gameState: null };
    }

    return { playerId, gameState };
  };
}
