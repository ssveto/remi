// server/src/models/Room.ts
import { randomInt } from "crypto";

import { ENV } from "../config/env";

export interface Player {
  id: string;
  name: string;
  isHost: boolean;
  isConnected: boolean;
  joinedAt: number;
  isBot: boolean;
  botDifficulty?: string;
  accountId?: string;
  avatarUrl?: string;
  leftVoluntarily?: boolean;
}

export class Room {
  public id: string;
  public hostId: string;
  public readonly maxPlayers: number;
  public readonly isPrivate: boolean;
  public readonly createdAt: number;

  public players: Player[] = [];
  public hasStarted: boolean = false;
  public gameStartedAt: number | null = null;
  public lastActivityAt: number;
  private readonly passwordHash?: string;
  private disconnectedPlayers: Set<string> = new Set();

  private disconnectedAt: Map<string, number> = new Map(); // playerId -> timestamp ms
  private readonly AI_TAKEOVER_GRACE_MS = 30_000; // 30 seconds

  constructor(
    hostPlayer: Player,
    maxPlayers: number = 10,
    isPrivate: boolean = false,
    passwordHash?: string,
  ) {
    this.id = this.generateRoomId();
    this.hostId = hostPlayer.id;
    this.maxPlayers = maxPlayers;
    this.isPrivate = isPrivate;
    this.passwordHash = passwordHash;
    this.createdAt = Date.now();
    this.lastActivityAt = Date.now();

    // Add host as first player
    this.players.push({ ...hostPlayer, isHost: true });
  }

  /**
   * Add a player to the room
   */
  addPlayer(
    player: Omit<Player, "isHost" | "isBot" | "isConnected" | "joinedAt"> & {
      isBot?: boolean;
      botDifficulty?: string;
    },
  ): boolean {
    if (this.isFull()) {
      return false;
    }

    if (this.hasStarted) {
      return false;
    }

    // Check if player already exists (reconnection case)
    const existingPlayer = this.players.find((p) => p.id === player.id);
    if (existingPlayer) {
      existingPlayer.isConnected = true;
      this.updateActivity();
      return true;
    }

    // Add new player
    this.players.push({
      ...player,
      isHost: false,
      isBot: player.isBot || false,
      botDifficulty: player.botDifficulty,
      // A player is connected at the moment they join (reconnects are handled
      // by the existingPlayer branch above).
      isConnected: true,
      joinedAt: Date.now(),
    });

    this.updateActivity();
    return true;
  }

  // Mark a player as disconnected (socket lost)
  setPlayerDisconnected(playerId: string): void {
    const player = this.getPlayer(playerId);
    if (player) {
      player.isConnected = false;
      this.disconnectedPlayers.add(playerId);
      this.disconnectedAt.set(playerId, Date.now());
    }
  }

  // Mark a player as reconnected
  setPlayerReconnected(playerId: string): void {
    const player = this.getPlayer(playerId);
    if (player) {
      player.isConnected = true;
      this.disconnectedPlayers.delete(playerId);
      this.disconnectedAt.delete(playerId);
      this.updateActivity();
    }
  }

  // Check if a player is currently disconnected (awaiting reconnection)
  isPlayerDisconnected(playerId: string): boolean {
    return this.disconnectedAt.has(playerId);
  }

  // For turn logic: should AI take over?
  shouldAIControlPlayer(playerId: string): boolean {
    const player = this.getPlayer(playerId);
    if (player?.isBot) return true;
    if (player?.leftVoluntarily) return true; // Bots always AI-controlled

    const disconnectedTime = this.disconnectedAt.get(playerId);
    if (!disconnectedTime) return false;

    // AI takes over only after grace period has elapsed
    return Date.now() - disconnectedTime >= this.AI_TAKEOVER_GRACE_MS;
  }

  /**
   * Remove a player from the room
   */
  removePlayer(playerId: string): boolean {
    const index = this.players.findIndex((p) => p.id === playerId);

    if (index === -1) {
      return false;
    }

    // If game has started, mark as disconnected instead of removing
    if (this.hasStarted) {
      this.players[index].isConnected = false;
      this.updateActivity();
      return true;
    }

    // Remove player if game hasn't started
    this.players.splice(index, 1);
    this.updateActivity();

    return true;
  }

  /**
   * Get a player by ID
   */
  getPlayer(playerId: string): Player | undefined {
    return this.players.find((p) => p.id === playerId);
  }

  /**
   * Check if room is full
   */
  isFull(): boolean {
    return this.players.length >= this.maxPlayers;
  }

  /**
   * Check if room is empty
   */
  isEmpty(): boolean {
    return this.players.length === 0;
  }

  /**
   * Get the number of connected players
   */
  getConnectedPlayerCount(): number {
    return this.players.filter((p) => p.isConnected).length;
  }

  getHumanConnectedPlayerCount(): number {
    return this.players.filter((p) => p.isConnected && !p.isBot).length;
  }

  getActiveHumanCount(): number {
    return this.players.filter((p) => !p.isBot && !p.leftVoluntarily).length;
  }

  /**
   * Check if a player is the host
   */
  isHost(playerId: string): boolean {
    return this.hostId === playerId;
  }

  /**
   * Transfer host to another player (if host leaves)
   */
  transferHost(): boolean {
    if (this.isEmpty()) {
      return false;
    }

    // Find first connected human that is not the current (outgoing) host.
    // Excluding the current host makes the method safe to call directly: a
    // still-connected host is never "promoted to itself".
    const newHost = this.players.find(
      (p) => p.isConnected && !p.isBot && p.id !== this.hostId,
    );
    if (!newHost) {
      return false;
    }

    // Remove old host status
    this.players.forEach((p) => (p.isHost = false));

    // Set new host
    newHost.isHost = true;
    this.hostId = newHost.id;

    return true;
  }

  setPlayerLeftVoluntarily(playerId: string): void {
    const player = this.getPlayer(playerId);
    if (player) {
      player.isConnected = false;
      player.leftVoluntarily = true;
      this.disconnectedPlayers.add(playerId);
      this.disconnectedAt.set(playerId, Date.now());
    }
  }

  /**
   * Start the game
   */
  startGame(): boolean {
    if (this.hasStarted) {
      return false;
    }

    if (this.players.length < 2) {
      return false;
    }

    this.hasStarted = true;
    this.gameStartedAt = Date.now();
    this.updateActivity();

    return true;
  }

  /**
   * Check if password is correct
   */
  async checkPassword(password: string): Promise<boolean> {
    if (!this.isPrivate || !this.passwordHash) return true;
    const { verifyPassword } = await import("../utils/password-hash");
    return verifyPassword(this.passwordHash, password);
  }

  /**
   * Get room state for clients
   */
  toJSON() {
    return {
      id: this.id,
      hostId: this.hostId,
      maxPlayers: this.maxPlayers,
      isPrivate: this.isPrivate,
      hasStarted: this.hasStarted,
      createdAt: this.createdAt,
      players: this.players.map((p) => ({
        id: p.id,
        name: p.name,
        isHost: p.isHost,
        isConnected: p.isConnected,
        isBot: p.isBot,
        botDifficulty: p.botDifficulty,
        avatarUrl: p.avatarUrl,
      })),
    };
  }

  shouldDelete(inactiveTimeoutMs = ENV.INACTIVE_ROOM_TIMEOUT): boolean {
    if (this.getActiveHumanCount() === 0) return true;
    if (this.hasStarted) return false;
    return Date.now() - this.lastActivityAt > inactiveTimeoutMs;
  }

  /**
   * Update last activity timestamp
   */
  public updateActivity(): void {
    this.lastActivityAt = Date.now();
  }

  /**
   * Generate a unique room ID
   */
  private generateRoomId(): string {
    const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    let result = "";

    for (let i = 0; i < 6; i++) {
      result += chars.charAt(randomInt(0, chars.length));
    }

    return result;
  }
  public regenerateId(): void {
    this.id = this.generateRoomId();
  }
}
