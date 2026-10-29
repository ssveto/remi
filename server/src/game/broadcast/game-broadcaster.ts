import type { Server, Socket } from "socket.io";
import {
  MyHandUpdatePayload,
  SocketEvent,
  encodeGameState,
  encodeGameStateDelta,
  cardsInState,
} from "../../../../shared";
import type { EncodedServerToClientEvents } from "../../../../shared";
import type {
  GameStateUpdate,
  ServerToClientEvents,
  TurnDeadlinePayload,
} from "../../../../shared/types/socket-events";
import type { ServerGameState } from "../../models/ServerGameState";
import type { RoomManager } from "../../room-manager";
import logger from "../../utils/logger";
import type { SocketRegistry } from "../socket/socket-registry";
import type { ProtocolMetrics } from "../protocol-metrics";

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
  /** Optional protocol counters (broadcast volume by event). */
  metrics?: ProtocolMetrics;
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

  /**
   * Card definitions already sent to each room.
   *
   * Card definitions are immutable for the life of a game, so a broadcast only
   * needs to introduce cards the room has not seen. Keyed per room (not per
   * player) because `GAME_STATE_UPDATE` is a single room-wide payload; a
   * reconnecting player gets a `full` sync that rebuilds their dictionary.
   */
  private sentCards = new Map<string, Set<string>>();

  /** Sorted player ids last broadcast with avatars, per room. */
  private avatarRoster = new Map<string, string>();

  constructor(private readonly deps: BroadcasterDeps) {}

  // ===========================================================================
  // GAME STATE
  // ===========================================================================

  broadcastGameState(roomId: string): void {
    if (process.env.DBG_WIRE)
      console.log(
        "[wire] broadcastGameState",
        roomId,
        "dict=",
        this.sentCards.get(roomId)?.size,
      );
    const { gameStates, roomManager } = this.deps;
    const gameState = gameStates.get(roomId);
    if (!gameState) return;

    const room = roomManager.getRoom(roomId);
    if (!room) return;

    // Arm the turn timer first: it also publishes `turnDeadline`, which the
    // snapshot below carries to the client for its countdown.
    this.deps.onStateBroadcast(roomId);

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

    this.sendStateToRoom(roomId, publicState);

    // Send personalized state to each player, but only when their own hand
    // actually changed. Every other player's hand is unchanged mid-turn, so
    // this removes N-1 payloads from every broadcast.
    for (const player of room.players) {
      this.sendHandUpdate(roomId, player.id);
    }
  }

  /**
   * Emit a public snapshot to the room, in whichever form is smaller.
   *
   * The dictionary only pays for itself once it is reused: an encoded payload
   * must carry every definition the receiver lacks, and on the first payload of
   * a game that means the whole table — measurably *larger* than plain JSON. So
   * the first payload is plain, and it seeds the dictionary that every later
   * payload references by id.
   */
  private sendStateToRoom(roomId: string, state: GameStateUpdate): void {
    if (!this.hasDictionary(roomId)) {
      this.emitToRoom(roomId, SocketEvent.GAME_STATE_UPDATE, state);
      this.rememberSentCards(
        roomId,
        cardsInState(state).map((card) => card.id),
      );
      this.rememberRoster(roomId);
      return;
    }

    const encoded = encodeGameState(state, {
      knownCards: this.sentCards.get(roomId),
      includeAvatars: this.rosterChanged(roomId),
    });
    this.rememberRoster(roomId);
    this.emitEncodedToRoom(SocketEvent.GAME_STATE_UPDATE, roomId, encoded);
    this.rememberSentCards(
      roomId,
      encoded.cards.map((card) => card.id),
    );
  }

  /**
   * Push one player's private hand if it changed since the last payload.
   *
   * Also used directly after a delta-tracked action (draw, lay melds, add to
   * meld), which intentionally skips the full public-state broadcast.
   */
  sendHandUpdate(roomId: string, playerId: string): void {
    const gameState = this.deps.gameStates.get(roomId);
    if (!gameState) return;
    const socket = this.deps.sockets.getSocket(playerId);
    if (!socket) return;

    const priv = gameState.getPrivateState(playerId);
    const key = `${roomId}|${playerId}`;
    const signature = handSignature(priv);
    if (this.handSignatures.get(key) === signature) return;
    this.handSignatures.set(key, signature);

    this.emitToSocket(socket, SocketEvent.MY_HAND_UPDATE, {
      myHand: priv.myHand,
      drewFinishingCard: priv.drewFinishingCard,
      version: gameState.getVersion(),
    } satisfies MyHandUpdatePayload);
  }

  /**
   * Emit a lightweight mid-turn patch for the acting player.
   *
   * Used for intermediate steps of a turn (AI sub-steps and human meld actions)
   * where the turn itself does not change; a full broadcast is still sent at
   * turn boundaries and when the round ends. Sends one room event and no
   * per-player hand updates (hands are pushed separately).
   */
  broadcastGameDelta(
    roomId: string,
    actorPlayerId: string,
    extraChangedPlayerIds: string[] = [],
  ): void {
    const gameState = this.deps.gameStates.get(roomId);
    if (!gameState) return;
    const room = this.deps.roomManager.getRoom(roomId);
    if (!room) return;

    const delta = gameState.getPublicDeltaFor(
      actorPlayerId,
      extraChangedPlayerIds,
    );

    if (!this.hasDictionary(roomId)) {
      // Same rule as a full broadcast: with no dictionary yet, encoding costs
      // more than it saves. Seed from what this payload actually carried.
      this.emitToRoom(roomId, SocketEvent.GAME_STATE_DELTA, delta);
      this.rememberSentCards(
        roomId,
        cardsInState({
          players: delta.changedPlayers,
          discardPileTop: delta.discardPileTop,
        }).map((card) => card.id),
      );
      return;
    }

    const encoded = encodeGameStateDelta(delta, {
      knownCards: this.sentCards.get(roomId),
      includeAvatars: false,
    });
    this.emitEncodedToRoom(SocketEvent.GAME_STATE_DELTA, roomId, encoded);
    this.rememberSentCards(
      roomId,
      encoded.cards.map((card) => card.id),
    );
  }

  /**
   * Send one player an atomic snapshot (public state + their own hand).
   *
   * A `full` payload rebuilds that player's card dictionary, so it is safe for
   * a fresh page load or a reconnect where earlier broadcasts were missed.
   */
  sendGameSync(roomId: string, playerId: string): void {
    const gameState = this.deps.gameStates.get(roomId);
    if (!gameState) return;
    const socket = this.deps.sockets.getSocket(playerId);
    if (!socket) return;

    const state = gameState.getPublicState();
    const priv = gameState.getPrivateState(playerId);

    // A sync is the one place the dictionary is rebuilt, so it must be
    // authoritative in both directions: `full` makes the encoder emit every
    // definition the state references, and the receiver replaces its cache with
    // exactly those. Anything else lets the two sides' dictionaries drift, and a
    // drifted dictionary makes every later incremental payload undecodable —
    // which the client reports as `sync_required`, triggering another sync that
    // cannot fix it. That loop is what made turns take seconds.
    const encoded = encodeGameState(state, {
      full: true,
      includeAvatars: true,
      myHand: priv.myHand,
    });

    this.emitEncodedToSocket(socket, SocketEvent.GAME_SYNC, encoded);

    // Mirror the replacement on the server: this player's dictionary is now
    // exactly what the sync carried. Replacing (rather than unioning) is what
    // keeps the server's notion of "already sent" equal to the client's.
    this.sentCards.set(roomId, new Set(encoded.cards.map((card) => card.id)));

    // The hand rides along in the same payload, so its deduplication restarts
    // from here and the hand is sent once more only if it changes.
    this.handSignatures.set(`${roomId}|${playerId}`, handSignature(priv));
  }

  /**
   * Push the current turn deadline on its own.
   *
   * Used when the clock was restarted by an action that carries no state
   * change (hand reorder, chat, a rejected move). Sending the whole snapshot for
   * that would be a full re-encode per keystroke in the chat box.
   */
  publishTurnDeadline(roomId: string): void {
    const gameState = this.deps.gameStates.get(roomId);
    if (!gameState) return;
    this.emitToRoom(roomId, SocketEvent.TURN_DEADLINE, {
      turnDeadline: gameState.getTurnDeadline(),
      serverTime: Date.now(),
    } satisfies TurnDeadlinePayload);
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

  // ===========================================================================
  // EMISSION
  // ===========================================================================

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
    this.deps.metrics?.recordBroadcast(event, args);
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
    this.deps.metrics?.recordBroadcast(event, args);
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
    this.deps.metrics?.recordBroadcast(event, args);
    socket.emit(event, ...args);
  }

  /**
   * Emit a wire-encoded game-state event to a room. These payloads do not match
   * the decoded `ServerToClientEvents` shape, so they are typed separately.
   */
  private emitEncodedToRoom<K extends keyof EncodedServerToClientEvents>(
    event: K,
    roomId: string,
    ...args: EncodedServerToClientEvents[K]
  ): void {
    logger.debug({ roomId, event }, `BROADCAST ENCODED ${event}`);
    this.deps.metrics?.recordBroadcast(event, args);
    this.deps.io.to(roomId).emit(event, ...args);
  }

  /**
   * Emit a wire-encoded game-state event to a single socket.
   *
   * A sync goes through the same encoder as a room broadcast, so the server and
   * the receiving client derive the dictionary from identical input.
   */
  private emitEncodedToSocket<K extends keyof EncodedServerToClientEvents>(
    socket: Socket,
    event: K,
    ...args: EncodedServerToClientEvents[K]
  ): void {
    logger.debug({ targetSocketId: socket.id, event }, `EMIT ENCODED ${event}`);
    this.deps.metrics?.recordBroadcast(event, args);
    socket.emit(event, ...args);
  }

  /**
   * Do avatars need to be resent? Only when the roster changed, since a url is
   * static for the life of a room.
   */
  private rosterChanged(roomId: string): boolean {
    const roster = this.rosterFor(roomId);
    return !roster || this.avatarRoster.get(roomId) !== roster;
  }

  /**
   * True once the room has received at least one card definition.
   *
   * While it is false, payloads are sent plainly: an encoded payload must carry
   * the whole dictionary, which is larger than the plain state it replaces.
   */
  private hasDictionary(roomId: string): boolean {
    const known = this.sentCards.get(roomId);
    return !!known && known.size > 0;
  }

  private rosterFor(roomId: string): string | undefined {
    return this.deps.roomManager
      .getRoom(roomId)
      ?.players.map((player) => player.id)
      .sort()
      .join(",");
  }

  private rememberRoster(roomId: string): void {
    const roster = this.rosterFor(roomId);
    if (roster) this.avatarRoster.set(roomId, roster);
  }

  private rememberSentCards(roomId: string, ids: string[]): void {
    if (ids.length === 0) return;
    let known = this.sentCards.get(roomId);
    if (!known) {
      known = new Set();
      this.sentCards.set(roomId, known);
    }
    for (const id of ids) known.add(id);
  }

  /** Drop cached hand signatures and card dictionaries for a room. */
  clearRoom(roomId: string): void {
    const prefix = `${roomId}|`;
    for (const key of this.handSignatures.keys()) {
      if (key.startsWith(prefix)) this.handSignatures.delete(key);
    }
    this.sentCards.delete(roomId);
    this.avatarRoster.delete(roomId);
  }

  dispose(): void {
    if (this.publicRoomsTimer) {
      clearTimeout(this.publicRoomsTimer);
      this.publicRoomsTimer = undefined;
    }
    this.handSignatures.clear();
    this.sentCards.clear();
    this.avatarRoster.clear();
  }
}
