// server/src/room-manager.ts
import { createError, ErrorCode, GAME_CONFIG } from "../../shared/index";
import { Room, Player } from "./models/Room";
import logger from "./utils/logger";
import { ENV } from "./config/env";
import { sanitizeForLog } from "./utils/sanitize";
import { randomBytes } from "crypto";

/**
 * Manages all active game rooms
 */
export class RoomManager {
  private static readonly DEFAULT_MAX_PLAYERS = ENV.MAX_PLAYERS_PER_ROOM;
  private static readonly CLEANUP_INTERVAL_MS = ENV.ROOM_CLEANUP_INTERVAL;
  private rooms: Map<string, Room> = new Map();
  private playerToRoom: Map<string, string> = new Map(); // playerId -> roomId
  private cleanupInterval: NodeJS.Timeout | null = null;
  private disconnectTimeouts: Map<string, NodeJS.Timeout> = new Map();
  private readonly RECONNECTION_TIMEOUT_MS = ENV.RECONNECTION_GRACE_MS;
  private onPlayerPermanentlyRemoved?: (
    playerId: string,
    roomId: string,
  ) => void;
  private onRoomDeleted?: (roomId: string, room: Room) => void;
  public setOnRoomDeleted(cb: (roomId: string, room: Room) => void): void {
    this.onRoomDeleted = cb;
  }

  constructor(
    onPlayerPermanentlyRemoved?: (playerId: string, roomId: string) => void,
  ) {
    this.onPlayerPermanentlyRemoved = onPlayerPermanentlyRemoved;
    this.startCleanupTask();
  }

  /**
   * Create a new room
   */
  async createRoom(
    hostPlayer: Player,
    maxPlayers: number = RoomManager.DEFAULT_MAX_PLAYERS,
    isPrivate: boolean = false,
    password?: string,
  ): Promise<Room> {
    if (this.rooms.size >= ENV.MAX_ROOMS) {
      throw createError(ErrorCode.ROOM_LIMIT_REACHED, "Server je pun");
    }
    if (password) {
      if (password.length > 200) {
        password = password.slice(0, 200);
      }
      const { hashPassword } = await import("./utils/password-hash");
      password = await hashPassword(password);
    }
    if (
      maxPlayers < GAME_CONFIG.MIN_PLAYERS ||
      maxPlayers > ENV.MAX_PLAYERS_PER_ROOM
    ) {
      maxPlayers = RoomManager.DEFAULT_MAX_PLAYERS;
      logger.warn({ maxPlayers }, "Invalid maxPlayers, using default");
    }
    const room = new Room(hostPlayer, maxPlayers, isPrivate, password);
    let attempts = 0;
    while (this.rooms.has(room.id)) {
      if (++attempts > 10) {
        throw createError(
          ErrorCode.INTERNAL_SERVER_ERROR,
          "Nije moguće generisati jedinstveni kod sobe",
        );
      }
      room.regenerateId();
    }

    this.rooms.set(room.id, room);
    this.playerToRoom.set(hostPlayer.id, room.id);

    logger.info(
      {
        roomId: room.id,
        hostId: hostPlayer.id,
        hostName: sanitizeForLog(hostPlayer.name),
        maxPlayers,
        isPrivate,
      },
      "Room created",
    );

    return room;
  }

  /**
   * Join an existing room
   */
  async joinRoom(
    roomId: string,
    player: Player,
    password?: string,
  ): Promise<{ success: boolean; error?: string; room?: Room }> {
    const room = this.rooms.get(roomId);

    if (!room) {
      return { success: false, error: "Soba nije pronađena" };
    }

    // Check if player is already in this room (reconnection)
    const existingPlayer = room.getPlayer(player.id);
    if (existingPlayer) {
      // Cancel the pending removal timeout
      const timeout = this.disconnectTimeouts.get(player.id);
      if (timeout) {
        clearTimeout(timeout);
        this.disconnectTimeouts.delete(player.id);
      }
      // Update socketId and mark connected
      existingPlayer.isConnected = true;
      existingPlayer.name = player.name; // update name if changed
      logger.info(
        {
          roomId,
          playerId: player.id,
          playerName: sanitizeForLog(player.name),
          graceMs: this.RECONNECTION_TIMEOUT_MS,
        },
        "Player reconnected; grace timeout cancelled",
      );
      return { success: true, room };
    }

    // Cap the raw input before verification (scrypt is expensive on huge input).
    if (password && password.length > 200) {
      password = password.slice(0, 200);
    }

    // Check password for private rooms. The stored value is a hash and
    // checkPassword() re-derives it, so the raw password must be passed here.
    if (!(await room.checkPassword(password || ""))) {
      return { success: false, error: "Pogrešna lozinka" };
    }

    // Check if room is full
    if (room.isFull()) {
      return { success: false, error: "Soba je puna" };
    }

    // Check if game already started
    if (room.hasStarted) {
      // Allow reconnection
      const existingPlayer = room.getPlayer(player.id);
      if (!existingPlayer) {
        return { success: false, error: "Igra je već u toku" };
      }
    }

    // Check if player is already in another room
    const currentRoom = this.playerToRoom.get(player.id);
    if (currentRoom && currentRoom !== roomId) {
      return { success: false, error: "Već si u drugoj sobi" };
    }

    // Add player to room
    const added = room.addPlayer(player);
    if (!added) {
      return { success: false, error: "Pridruživanje sobi nije uspjelo" };
    }

    this.playerToRoom.set(player.id, roomId);

    logger.info(
      {
        roomId,
        playerId: player.id,
        playerName: sanitizeForLog(player.name),
      },
      "Player joined room",
    );

    return { success: true, room };
  }

  rejoinRoom(
    roomId: string,
    player: Player,
  ): { success: boolean; error?: string } {
    const room = this.rooms.get(roomId);
    if (!room) return { success: false, error: "Soba nije pronađena" };

    const existingPlayer = room.getPlayer(player.id);
    if (!existingPlayer) {
      return { success: false, error: "Igrač nije pronađen u ovoj sobi" };
    }

    if (existingPlayer.leftVoluntarily) {
      return { success: false, error: "Igrač je napustio igru" };
    }

    // Cancel pending removal timeout
    const timeout = this.disconnectTimeouts.get(player.id);
    if (timeout) {
      clearTimeout(timeout);
      this.disconnectTimeouts.delete(player.id);
    }

    logger.info(
      {
        roomId,
        playerId: player.id,
        playerName: sanitizeForLog(player.name),
      },
      "Player attempting REJOIN_ROOM",
    );

    // Update socket and reconnect status
    existingPlayer.isConnected = true;
    existingPlayer.name = player.name;
    if (player.avatarUrl) existingPlayer.avatarUrl = player.avatarUrl;
    if (room.hostId === player.id) {
      existingPlayer.isHost = true;
    }
    room.setPlayerReconnected(player.id);

    logger.info(
      { roomId, playerId: player.id },
      "Player rejoined room successfully",
    );

    this.playerToRoom.set(player.id, roomId);

    return { success: true };
  }

  /**
   * Remove a player from their room
   */
  leaveRoom(playerId: string): {
    success: boolean;
    roomId?: string;
    wasHost?: boolean;
  } {
    const roomId = this.playerToRoom.get(playerId);
    if (!roomId) return { success: false };

    const room = this.rooms.get(roomId);
    if (!room) {
      this.playerToRoom.delete(playerId);
      return { success: false };
    }

    const wasHost = room.isHost(playerId);

    // 1. Clear connection/reconnect timeouts immediately
    const existingTimeout = this.disconnectTimeouts.get(playerId);
    if (existingTimeout) {
      clearTimeout(existingTimeout);
      this.disconnectTimeouts.delete(playerId);
    }

    // 2. Handle mid-game AI/Slot preservation BEFORE room clean-up checks
    if (room.hasStarted) {
      room.setPlayerLeftVoluntarily(playerId);
    }

    // 3. Drop the leaver. (For started rooms this only marks them disconnected;
    //    the slot stays so AI can play it for the remaining humans.)
    room.removePlayer(playerId);
    this.playerToRoom.delete(playerId);

    logger.info({ roomId, playerId, wasHost }, "Player left room");

    // 4. Check for Room Deletion (Now that the player is definitively disconnected/removed)
    const activeHumansRemaining = room.getActiveHumanCount();
    if (activeHumansRemaining === 0) {
      logger.info({ roomId }, "Last human left; deleting room");
      this.deleteRoom(roomId);
      return { success: true, roomId, wasHost };
    }

    // 5. Host transfer if needed (Guaranteed to not re-pick the leaver if room.transferHost handles it right)
    if (wasHost && !room.isEmpty()) {
      room.transferHost();
      logger.info({ roomId, newHostId: room.hostId }, "Host transferred");
    }

    return { success: true, roomId, wasHost };
  }

  disconnectPlayer(playerId: string): void {
    const roomId = this.playerToRoom.get(playerId);
    if (!roomId) return;

    const room = this.rooms.get(roomId);
    if (!room) return;

    const player = room.getPlayer(playerId);
    if (!player) return;

    // Mark as disconnected
    player.isConnected = false;
    room.setPlayerDisconnected(playerId);
    logger.info(
      {
        roomId,
        playerId: player.id,
        playerName: sanitizeForLog(player.name),
        reason: "socket_disconnect",
        graceMs: this.RECONNECTION_TIMEOUT_MS,
      },
      "Player disconnected; reconnection grace timer started",
    );
    // Clear any existing timeout for this player
    const existingTimeout = this.disconnectTimeouts.get(playerId);
    if (existingTimeout) clearTimeout(existingTimeout);

    // Schedule permanent removal
    const timeout = setTimeout(() => {
      this.permanentlyRemovePlayer(playerId);
    }, this.RECONNECTION_TIMEOUT_MS);
    this.disconnectTimeouts.set(playerId, timeout);
  }

  /**
   * Actually remove a player after reconnection timeout expires.
   */
  private permanentlyRemovePlayer(playerId: string): void {
    const roomId = this.playerToRoom.get(playerId);
    this.disconnectTimeouts.delete(playerId);

    if (roomId && this.onPlayerPermanentlyRemoved) {
      this.onPlayerPermanentlyRemoved(playerId, roomId);
    }

    const leaveResult = this.leaveRoom(playerId);
    if (leaveResult.success) {
      logger.warn(
        { roomId, playerId },
        "Reconnection grace expired; player permanently removed from room",
      );
    }
  }

  /**
   * Add a bot to an existing room
   */
  addBot(
    roomId: string,
    hostPlayerId: string,
    botName?: string,
    botDifficulty?: string,
  ): { success: boolean; error?: string; bot?: Player } {
    const room = this.rooms.get(roomId);
    if (!room) return { success: false, error: "Soba nije pronađena" };

    // Host-only check
    if (room.hostId !== hostPlayerId) {
      return { success: false, error: "Samo domaćin može dodati botove" };
    }

    if (room.hasStarted) {
      return { success: false, error: "Igra je već u toku" };
    }

    if (room.isFull()) {
      return { success: false, error: "Soba je puna" };
    }

    const botId = `bot_${Date.now()}_${randomBytes(4).toString("hex")}`;
    const name =
      botName || `Bot ${room.players.filter((p) => p.isBot).length + 1}`;

    // Pass configuration details directly to the room's player builder
    const added = room.addPlayer({
      id: botId,
      name,
      isBot: true,
      botDifficulty: botDifficulty || "EXPERT",
    });

    if (!added) {
      return { success: false, error: "Dodavanje bota nije uspjelo" };
    }
    logger.info({ roomId, botId, botName }, "Bot joined room");
    this.playerToRoom.set(botId, roomId);

    // Fetch the instantiated bot from the room array to return it
    const botInstance = room.getPlayer(botId);
    return { success: true, bot: botInstance };
  }

  /**
   * Remove a bot from a room
   */
  removeBot(
    roomId: string,
    hostPlayerId: string,
    botId: string,
  ): { success: boolean; error?: string } {
    const room = this.rooms.get(roomId);
    if (!room) return { success: false, error: "Soba nije pronađena" };
    if (room.hostId !== hostPlayerId)
      return { success: false, error: "Samo domaćin može ukloniti botove" };
    if (room.hasStarted) return { success: false, error: "Igra je već počela" };

    const bot = room.getPlayer(botId);
    if (!bot || !bot.isBot) return { success: false, error: "To nije bot" };

    room.removePlayer(botId);
    this.playerToRoom.delete(botId);
    logger.info({ roomId, botId }, "Bot removed");

    return { success: true };
  }

  /**
   * Get a room by ID
   */
  getRoom(roomId: string): Room | undefined {
    return this.rooms.get(roomId);
  }

  /**
   * Get room ID for a player
   */
  getRoomIdForPlayer(playerId: string): string | undefined {
    return this.playerToRoom.get(playerId);
  }

  /**
   * Every room, unfiltered.
   *
   * `getPublicRooms()` is a lobby listing: it hides private rooms and every
   * started game, which makes it useless for diagnostics. This is the raw view,
   * read-only and only reached through the authenticated admin API.
   */
  getAllRooms(): Room[] {
    return Array.from(this.rooms.values());
  }

  /**
   * Get all public rooms (for room list)
   */
  getPublicRooms(): Array<{
    id: string;
    hostName: string;
    playerCount: number;
    maxPlayers: number;
    hasStarted: boolean;
    createdAt: number;
  }> {
    const publicRooms: Array<{
      // ✅ Properly typed
      id: string;
      hostName: string;
      playerCount: number;
      maxPlayers: number;
      hasStarted: boolean;
      createdAt: number;
    }> = [];

    for (const room of this.rooms.values()) {
      if (
        !room.isPrivate &&
        !room.hasStarted &&
        room.getHumanConnectedPlayerCount() > 0
      ) {
        const host = room.players.find((p) => p.isHost);
        publicRooms.push({
          id: room.id,
          hostName: host?.name || "Nepoznat",
          playerCount: room.players.length,
          maxPlayers: room.maxPlayers,
          hasStarted: room.hasStarted,
          createdAt: room.createdAt,
        });
      }
    }

    return publicRooms;
  }

  /**
   * Delete a room
   */
  deleteRoom(roomId: string): boolean {
    const room = this.rooms.get(roomId);
    if (!room) return false;

    // Remove all players from playerToRoom map and clear any pending
    // reconnection grace timers. Without this, a deleted room can leave up to
    // RECONNECTION_GRACE_MS worth of timers alive per former player.
    for (const player of room.players) {
      this.playerToRoom.delete(player.id);
      const timeout = this.disconnectTimeouts.get(player.id);
      if (timeout) {
        clearTimeout(timeout);
        this.disconnectTimeouts.delete(player.id);
      }
    }

    this.onRoomDeleted?.(roomId, room);

    this.rooms.delete(roomId);

    logger.info({ roomId }, "Room deleted");

    return true;
  }

  /**
   * Get statistics
   */
  getStats(): {
    totalRooms: number;
    activeGames: number;
    totalPlayers: number;
    totalHumanPlayers: number;
    publicRooms: number;
    privateRooms: number;
  } {
    let activeGames = 0;
    let totalPlayers = 0;
    let publicRooms = 0;
    let privateRooms = 0;
    let totalHumanPlayers = 0;

    for (const room of this.rooms.values()) {
      if (room.hasStarted) activeGames++;
      if (room.isPrivate) privateRooms++;
      else publicRooms++;
      totalPlayers += room.getConnectedPlayerCount();
      totalHumanPlayers += room.getHumanConnectedPlayerCount();
    }

    return {
      totalRooms: this.rooms.size,
      activeGames,
      totalPlayers,
      totalHumanPlayers,
      publicRooms,
      privateRooms,
    };
  }

  /**
   * Start periodic cleanup task
   */
  private startCleanupTask(): void {
    // Clean up inactive rooms every 5 minutes
    this.cleanupInterval = setInterval(() => {
      this.cleanupInactiveRooms();
    }, RoomManager.CLEANUP_INTERVAL_MS);
  }

  /**
   * Clean up inactive rooms
   */
  private cleanupInactiveRooms(): void {
    const roomsToDelete: string[] = [];

    for (const [roomId, room] of this.rooms.entries()) {
      if (room.shouldDelete()) {
        roomsToDelete.push(roomId);
      }
    }

    for (const roomId of roomsToDelete) {
      this.deleteRoom(roomId);
    }

    if (roomsToDelete.length > 0) {
      logger.info({ count: roomsToDelete.length }, "Cleaned up inactive rooms");
    }
  }

  /**
   * Cleanup when shutting down
   */
  destroy(): void {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval as unknown as NodeJS.Timeout);
      this.cleanupInterval = null;
    }

    // Cancel all pending disconnect timeouts
    for (const [playerId, timer] of this.disconnectTimeouts) {
      clearTimeout(timer);
    }
    this.disconnectTimeouts.clear();

    // Delete all rooms
    for (const roomId of this.rooms.keys()) {
      this.deleteRoom(roomId);
    }
  }
}
