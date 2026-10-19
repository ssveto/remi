import type { Server, Socket } from "socket.io";

/**
 * Tracks the socket <-> player mapping for every connected client.
 *
 * `playerSockets` is a fast path for broadcast fan-out; it is kept in sync with
 * `playerToSocket` and falls back to the io lookup if it is ever missing.
 */
export class SocketRegistry {
  readonly socketToPlayer = new Map<string, string>();
  readonly playerToSocket = new Map<string, string>();
  readonly playerSockets = new Map<string, Socket>();

  constructor(private readonly io: Server) {}

  setMapping(socketId: string, playerId: string): void {
    this.socketToPlayer.set(socketId, playerId);
    this.playerToSocket.set(playerId, socketId);
    const socket = this.io.sockets.sockets.get(socketId);
    if (socket) this.playerSockets.set(playerId, socket);
  }

  clearMapping(socketId: string, playerId: string): void {
    this.socketToPlayer.delete(socketId);
    // Only remove the reverse mapping if it still points to this socket
    // (the player may have reconnected on a newer socket).
    if (this.playerToSocket.get(playerId) === socketId) {
      this.playerToSocket.delete(playerId);
    }
    if (this.playerSockets.get(playerId)?.id === socketId) {
      this.playerSockets.delete(playerId);
    }
  }

  getPlayerId(socketId: string): string | undefined {
    return this.socketToPlayer.get(socketId);
  }

  getSocketId(playerId: string): string | undefined {
    return this.playerToSocket.get(playerId);
  }

  getSocket(playerId: string): Socket | undefined {
    return (
      this.playerSockets.get(playerId) ??
      this.io.sockets.sockets.get(this.playerToSocket.get(playerId) ?? "")
    );
  }

  /**
   * Repair a stale mapping from the identity the socket already carries
   * (set by a successful REJOIN_ROOM).
   */
  repairFromSocketData(socket: Socket): string | undefined {
    const playerId = socket.data?.playerId as string | undefined;
    if (playerId) this.setMapping(socket.id, playerId);
    return playerId;
  }

  clearAll(): void {
    this.socketToPlayer.clear();
    this.playerToSocket.clear();
    this.playerSockets.clear();
  }
}
