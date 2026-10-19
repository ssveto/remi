import type { Server, Socket } from "socket.io";
import { MyHandUpdatePayload, SocketEvent } from "../../../../shared";
import type { ServerToClientEvents } from "../../../../shared/types/socket-events";
import type { ServerGameState } from "../../models/ServerGameState";
import type { RoomManager } from "../../room-manager";
import logger from "../../utils/logger";
import type { SocketRegistry } from "../socket/socket-registry";

// Lobby room-list refreshes are bursty (create + join + addBot can fire in the
// same tick). Coalesce them into a single emit per window.
const PUBLIC_ROOMS_DEBOUNCE_MS = 100;

interface PrivateHandState {
  myHand?: Array<{ id: string }>;
  drewFinishingCard?: boolean;
}

/**
 * Identity of a player's private hand for change detection.
 *
 * Deliberately excludes `version` (changes every broadcast) and any card field
 * other than `id`. Order matters: a reorder is a real change the client needs.
 */
function handSignature(priv: PrivateHandState): string {
  const ids = (priv.myHand ?? []).map((card) => card.id).join(",");
  return `${ids}|${priv.drewFinishingCard ? 1 : 0}`;
}

export interface BroadcasterDeps {
  io: Server;
  roomManager: RoomManager;
  gameStates: Map<string, ServerGameState>;
  sockets: SocketRegistry;
  /** Arms the turn timer after a full state broadcast. */
  onStateBroadcast: (roomId: string) => void;
}

/**
 * Owns every server -> client emit and the lobby refresh debounce.
 */
export class GameBroadcaster {
  private publicRoomsTimer?: NodeJS.Timeout;
  /**
   * Last hand payload sent per `roomId|playerId`.
   *
   * A full state broadcast used to push `MY_HAND_UPDATE` to every player even
   * when only one hand had changed — N-1 redundant payloads per action, each
   * ~1 KB and each deflated per socket. The signature is the hand's card ids
   * plus the finishing-card flag: both exclude `version`, which changes on
   * every broadcast and would defeat the check.
   */
  private handSignatures = new Map<string, string>();

  constructor(private readonly deps: BroadcasterDeps) {}

  broadcastGameState(roomId: string): void {
    const { gameStates, roomManager, sockets } = this.deps;
    const gameState = gameStates.get(roomId);
    if (!gameState) return;

    const room = roomManager.getRoom(roomId);
    if (!room) return;

    const publicState = gameState.getPublicState();

    // Opt-in (LOG_LEVEL=debug): one compact line per state broadcast, so bot
    // turns and turn transitions are visible without any prod-level noise.
    if (logger.isLevelEnabled("debug")) {
      logger.debug(
        {
          roomId,
          playerCount: room.players.length,
          currentPlayerId: publicState.currentPlayerId,
          phase: publicState.phase,
          round: publicState.currentRound,
          turn: publicState.turnNumber,
          version: publicState.version,
          drawPileSize: publicState.drawPileSize,
          handSizes: gameState.getHandSizes(),
        },
        "Turn state broadcast",
      );
    }

    this.emitToRoom(roomId, SocketEvent.GAME_STATE_UPDATE, publicState);
    // Send personalized state to each player, but only when their own hand
    // actually changed. Every other player's hand is unchanged mid-turn, so
    // this removes N-1 payloads from every broadcast.
    for (const player of room.players) {
      const playerSocketId = sockets.getSocketId(player.id);
      if (!playerSocketId) continue;
      const socket = sockets.getSocket(player.id);
      if (!socket) continue;

      const priv = gameState.getPrivateState(player.id);
      const key = `${roomId}|${player.id}`;
      const signature = handSignature(priv);
      if (this.handSignatures.get(key) === signature) continue;
      this.handSignatures.set(key, signature);

      this.emitToSocket(socket, SocketEvent.MY_HAND_UPDATE, {
        myHand: priv.myHand,
        drewFinishingCard: priv.drewFinishingCard,
        version: publicState.version ?? 0,
      } satisfies MyHandUpdatePayload);
    }

    this.deps.onStateBroadcast(roomId);
  }

  /**
   * Emit a lightweight mid-turn patch for the acting player. Used for the
   * intermediate steps of an AI turn; a full broadcastGameState is still sent
   * when the turn ends. Sends one room event and no per-player hand updates
   * (human hands do not change during another player's turn).
   */
  broadcastGameDelta(roomId: string, actorPlayerId: string): void {
    const gameState = this.deps.gameStates.get(roomId);
    if (!gameState) return;
    const room = this.deps.roomManager.getRoom(roomId);
    if (!room) return;

    this.emitToRoom(
      roomId,
      SocketEvent.GAME_STATE_DELTA,
      gameState.getPublicDeltaFor(actorPlayerId),
    );
  }

  broadcastRoomUpdate(roomId: string): void {
    const room = this.deps.roomManager.getRoom(roomId);
    if (!room) return;
    this.emitToRoom(roomId, SocketEvent.ROOM_UPDATED, room.toJSON());
  }

  broadcastPublicRooms(): void {
    // Coalesce bursts: if a refresh is already scheduled, let it cover this
    // change too instead of recomputing and emitting again.
    if (this.publicRoomsTimer) return;
    this.publicRoomsTimer = setTimeout(() => {
      this.publicRoomsTimer = undefined;
      this.emitToRoom(
        "lobby",
        SocketEvent.ROOM_LIST,
        this.deps.roomManager.getPublicRooms(),
      );
    }, PUBLIC_ROOMS_DEBOUNCE_MS);
    // Never keep the event loop alive just for a lobby refresh.
    this.publicRoomsTimer.unref?.();
  }

  /**
   * Broadcast an event to all players inside a room.
   *
   * The generic ties every broadcast payload to the shared
   * {@link ServerToClientEvents} contract, so a drifted field name is a
   * compile error rather than a silent runtime no-op.
   */
  emitToRoom<K extends keyof ServerToClientEvents>(
    roomId: string,
    event: K,
    ...args: ServerToClientEvents[K]
  ): void {
    logger.debug({ roomId, event, args }, `BROADCAST TO ROOM ${event}`);
    this.deps.io.to(roomId).emit(event, ...args);
  }

  /**
   * Broadcast an event to all players in a room EXCEPT the sender.
   */
  emitToRoomExceptSender<K extends keyof ServerToClientEvents>(
    socket: Socket,
    roomId: string,
    event: K,
    ...args: ServerToClientEvents[K]
  ): void {
    logger.debug(
      { roomId, event, args, senderSocketId: socket.id },
      `BROADCAST EXCEPT SENDER ${event}`,
    );
    socket.to(roomId).emit(event, ...args);
  }

  /**
   * Emit an event to a single socket, checked against the shared contract.
   */
  emitToSocket<K extends keyof ServerToClientEvents>(
    socket: Socket,
    event: K,
    ...args: ServerToClientEvents[K]
  ): void {
    socket.emit(event, ...args);
  }

  /** Drop cached hand signatures for a room that no longer exists. */
  clearRoom(roomId: string): void {
    const prefix = `${roomId}|`;
    for (const key of this.handSignatures.keys()) {
      if (key.startsWith(prefix)) this.handSignatures.delete(key);
    }
  }

  dispose(): void {
    if (this.publicRoomsTimer) {
      clearTimeout(this.publicRoomsTimer);
      this.publicRoomsTimer = undefined;
    }
    this.handSignatures.clear();
  }
}
