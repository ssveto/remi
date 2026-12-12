// client/lib/network-manager.ts
import { io, Socket } from "socket.io-client";
import { Emitter } from "./emitter";
import {
  SocketEvent,
  VoiceClipBroadcastData,
  CreateRoomRequest,
  CreateRoomResponse,
  JoinRoomRequest,
  JoinRoomResponse,
  DrawCardRequest,
  DiscardCardRequest,
  LayMeldsRequest,
  GameStateUpdate,
  MyHandUpdatePayload,
  GameStateDelta,
  ErrorResponse,
  RoomState,
  RoomListEntry,
  PlayerJoinedData,
  PlayerLeftData,
  PlayerReconnectedData,
  MeldPhaseSkippedData,
  UndoConfirmedData,
  GameOverData,
  ChatMessageRequest,
  ChatMessage,
  InfoMessage,
  ServerToClientEvents,
  GAME_CONFIG,
  PROTOCOL_VERSION,
  PROTOCOL_MISMATCH_PREFIX,
  isEncodedGameState,
  isEncodedGameStateDelta,
  type EncodedGameState,
  decodeGameState,
  decodeGameStateDelta,
  cardsInState,
} from "../../shared/";
import {
  ActionAck,
  CardData,
  GameSyncPayload,
  ResyncRequest,
  PredictionRevealData,
  RoundEndedData,
  RoundStartedData,
  TurnDeadlinePayload,
} from "../../shared/types/socket-events";
import { getJwtExpiry, refreshAccessToken } from "./auth";
import { createRequestId } from "./action-state";

const debug = import.meta.env?.DEV
  ? (...args: unknown[]) => console.log(...args)
  : () => {};

// =============================================================================
// NETWORK MANAGER
// =============================================================================

/**
 * Lifecycle state exposed to the UI so it can render an online/offline banner
 * instead of silently freezing or ejecting the player to the menu.
 *
 * - `offline`      the browser reports no network (or the user went offline)
 * - `reconnecting` the socket dropped and is actively retrying
 * - `connected`    the socket handshake completed
 * - `disconnected` not connected and not currently retrying
 */
export type ConnectionStatus =
  "connected" | "disconnected" | "reconnecting" | "offline";

export interface ConnectionState {
  status: ConnectionStatus;
  /** 1-based reconnect attempt number, when known. */
  attempt?: number;
}

/**
 * Argument list delivered per `NetworkManager` event. The forwarded server
 * events come straight from the shared {@link ServerToClientEvents} contract;
 * the local lifecycle events are added on top. Values are tuples (not single
 * payloads) because some events (VOICE_CLIP) carry more than one argument.
 */
export interface NetworkManagerEventMap extends ServerToClientEvents {
  // Local lifecycle events, synthesised by the manager itself.
  connected: [];
  connect_error: [error: Error];
  disconnected: [reason: string];
  reconnected: [];
  reconnecting: [attemptNumber: number];
  reconnect_failed: [];
  connection_state: [state: ConnectionState];
  /**
   * Local, player-facing notice. Never travels over the socket: the server has
   * no INFO event. Used for things like "your move will be sent when the
   * connection returns".
   */
  info: [info: InfoMessage];
  /** The bundle is speaking a protocol revision the server does not accept. */
  protocol_mismatch: [serverProtocol: string];
  /**
   * A wire payload could not be decoded because the card dictionary drifted.
   * The game layer should request a fresh snapshot.
   */
  sync_required: [];
}

type NetworkEventKey = keyof NetworkManagerEventMap;

/**
 * A gameplay action that could not be sent because the socket was down.
 *
 * At most one is held: an offline player should not stack up moves that will all
 * fire at once on reconnect, and the server dedupes a retry by `requestId`.
 */
export interface PendingIntent {
  event: string;
  payload: Record<string, unknown>;
  requestId: string;
  onAck?: (ack: ActionAck) => void;
  queuedAt: number;
}

export type ActionEmitResult = "sent" | "queued" | "rejected";

/** How long a queued intent stays valid. */
export const PENDING_INTENT_TTL_MS = 15_000;

/**
 * Argument tuple for an event key. Known events resolve to their declared
 * tuple; anything else falls back to `unknown[]` so the manager stays
 * compatible with the loosely-typed base `EventEmitter`.
 */
type NetworkEventArgs<K extends string | symbol> = K extends NetworkEventKey
  ? NetworkManagerEventMap[K]
  : unknown[];

export class NetworkManager extends Emitter {
  private socket: Socket | null = null;
  private roomId: string | null = localStorage.getItem("currentRoomId");
  private playerId: string | null = localStorage.getItem("playerId");
  private sessionToken: string | null = localStorage.getItem("sessionToken");
  private playerName: string | null = localStorage.getItem("playerName");
  private isConnected: boolean = false;
  private reconnectAttempts: number = 0;
  // Tracks the OS/browser connectivity flag independently of the socket so a
  // "you are offline" banner can appear before socket.io even notices.
  private browserOnline: boolean =
    typeof navigator === "undefined" || navigator.onLine !== false;
  private windowEventsBound: boolean = false;
  private readonly onBrowserOnline = () => this.handleBrowserOnline();
  private readonly onBrowserOffline = () => this.handleBrowserOffline();
  private pendingIntent: PendingIntent | null = null;
  private lastGameState: GameStateUpdate | null = null;
  private lastMyHand: CardData[] = [];
  private lastDrewFinishingCard: boolean = false;
  private lastHandVersion = 0;
  /**
   * Card definitions received from the server. Meld cards travel as ids into
   * this dictionary, which grows across broadcasts.
   */
  private cardCache = new Map<string, CardData>();
  /** Avatars, sent only when the roster changes. */
  private avatarCache = new Map<string, string>();

  on<K extends string | symbol>(
    event: K,
    fn: (...args: NetworkEventArgs<K>) => void,
    context?: unknown,
  ): this {
    // The generic signature narrows args per event; the base stores untyped
    // listeners, so the cast is at this one boundary only.
    super.on(event, fn as (...args: unknown[]) => void, context);
    return this;
  }

  off<K extends string | symbol>(
    event: K,
    fn?: (...args: NetworkEventArgs<K>) => void,
    context?: unknown,
  ): this {
    super.off(event, fn as ((...args: unknown[]) => void) | undefined, context);
    return this;
  }

  emit<K extends string | symbol>(
    event: K,
    ...args: NetworkEventArgs<K>
  ): boolean {
    const fns = this.listeners(event);
    if (!fns.length) return false;
    for (const fn of fns) {
      try {
        fn(...args);
      } catch (e) {
        console.error(`Error in handler for "${String(event)}":`, e);
      }
    }
    return true;
  }

  once<K extends string | symbol>(
    event: K,
    fn: (...args: NetworkEventArgs<K>) => void,
    context?: unknown,
  ): this {
    const wrapper = (...args: NetworkEventArgs<K>) => {
      this.off(event, wrapper);
      fn.apply(context, args);
    };
    return this.on(event, wrapper, context);
  }

  /**
   * Connect to the game server
   */
  async connect(serverUrl?: string): Promise<void> {
    const url =
      serverUrl || import.meta.env.VITE_SERVER_URL || window.location.origin;
    if (this.socket?.connected) {
      return;
    }
    if (this.socket) {
      this.socket.removeAllListeners();
      this.socket.disconnect();
      this.socket = null;
    }

    // Browser-level connectivity is the fastest signal that we are offline.
    // Bind once per manager; the handlers survive socket re-creation.
    if (typeof window !== "undefined" && !this.windowEventsBound) {
      window.addEventListener("online", this.onBrowserOnline);
      window.addEventListener("offline", this.onBrowserOffline);
      this.windowEventsBound = true;
      this.browserOnline = navigator.onLine !== false;
    }

    const socket = io(url, {
      reconnection: true,
      // Keep trying well past the old 15-attempt cap; a long session should
      // ride out a flaky network. Manual retry is available from the banner.
      reconnectionAttempts: 100,
      reconnectionDelay: 3000,
      reconnectionDelayMax: 3000,
      timeout: 5000,
      rememberUpgrade: true,
      withCredentials: true,
      auth: async (cb) => {
        let tok = localStorage.getItem("accessToken");
        const exp = tok ? getJwtExpiry(tok) : null;
        if (!tok || !exp || exp * 1000 < Date.now() + 30000) {
          tok = await refreshAccessToken();
        }
        cb({ token: tok ?? undefined, protocolVersion: PROTOCOL_VERSION });
      },
    });
    this.socket = socket;
    return new Promise((resolve, reject) => {
      let settled = false;
      const timeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error("Veza je istekla — server nije dostupan"));
        }
      }, 10000);
      // Connection events
      socket.on("connect", () => {
        this.reconnectAttempts = 0;
        this.isConnected = true;
        this.emitConnectionState("connected");
        this.flushPendingIntent();
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          this.emit("connected"); // only on first connect
          resolve();
        } else {
          // subsequent reconnects — let socket.io.on("reconnect") handle it
        }
      });

      socket.on("connect_error", (error) => {
        console.error("❌ Connection error:", error);
        this.isConnected = false;

        // A protocol mismatch means this page's bundle is stale. Stop retrying
        // (it can never succeed) and let the UI ask for a reload.
        const message = String(error?.message ?? "");
        if (message.startsWith(PROTOCOL_MISMATCH_PREFIX)) {
          socket.io.opts.reconnection = false;
          this.emit("protocol_mismatch", message.split(":")[1] ?? "unknown");
          this.emitConnectionState("disconnected");
          if (!settled) {
            settled = true;
            clearTimeout(timeout);
            reject(error);
          }
          return;
        }

        this.emit("connect_error", error);
        // Authentication rejections (expired/rotated token) surface here too;
        // report reconnecting so the banner can offer a manual retry.
        this.emitConnectionState(
          this.browserOnline ? "reconnecting" : "offline",
          this.reconnectAttempts || undefined,
        );
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          reject(error);
        }
      });

      socket.on("disconnect", (reason) => {
        debug("🔌 Disconnected:", reason);
        this.isConnected = false;
        this.emit("disconnected", reason);
        this.emitConnectionState(
          this.browserOnline ? "reconnecting" : "offline",
        );
      });

      socket.io.on("reconnect", (attemptNumber: number) => {
        debug(`🔄 Reconnected after ${attemptNumber} attempts`);
        this.reconnectAttempts = 0;
        this.emit("reconnected");
        this.emitConnectionState("connected");
      });

      socket.io.on("reconnect_attempt", (attemptNumber: number) => {
        this.reconnectAttempts = attemptNumber;
        debug(`🔄 Reconnection attempt ${attemptNumber}`);
        this.emit("reconnecting", attemptNumber);
        this.emitConnectionState("reconnecting", attemptNumber);
      });

      socket.io.on("reconnect_failed", () => {
        console.error("❌ Reconnection failed");
        // Deliberately keep the socket alive: the UI shows a banner with a
        // Retry button rather than ejecting the player to the menu.
        this.emit("reconnect_failed");
        this.emitConnectionState(
          this.browserOnline ? "disconnected" : "offline",
        );
      });

      // Set up all game event listeners
      this.setupEventListeners();
    });
  }

  /**
   * Emit the structured connection state consumed by the UI banner.
   */
  private emitConnectionState(
    status: ConnectionStatus,
    attempt?: number,
  ): void {
    const state: ConnectionState = { status, attempt };
    this.emit("connection_state", state);
  }

  private handleBrowserOnline(): void {
    this.browserOnline = true;
    debug("🌐 Browser online");
    const socket = this.socket;
    if (socket && !socket.connected) {
      this.reconnectAttempts = 0;
      this.emit("reconnecting", 0);
      this.emitConnectionState("reconnecting", 0);
      // Force an immediate attempt instead of waiting out the backoff.
      socket.connect();
    } else if (socket) {
      this.emitConnectionState("connected");
    }
  }

  private handleBrowserOffline(): void {
    this.browserOnline = false;
    debug("📴 Browser offline");
    this.isConnected = false;
    this.emitConnectionState("offline");
  }

  /**
   * Force an immediate reconnection attempt. Safe to call from a Retry button;
   * no-ops when already connected or torn down.
   */
  retryConnection(): void {
    if (!this.socket || this.socket.connected) return;
    this.reconnectAttempts = 0;
    this.browserOnline =
      typeof navigator === "undefined" || navigator.onLine !== false;
    this.emitConnectionState(
      this.browserOnline ? "reconnecting" : "offline",
      0,
    );
    if (this.browserOnline) {
      this.emit("reconnecting", 0);
      this.socket.connect();
    }
  }

  /**
   * Set up all Socket.io event listeners
   */
  private setupEventListeners(): void {
    if (!this.socket) return;

    // Room events
    this.socket.on(SocketEvent.ROOM_CREATED, (data: CreateRoomResponse) => {
      debug("🎮 Room created:", data);
      this.roomId = data.roomId ?? null;
      this.playerId = data.playerId ?? null;
      if (data.roomId) localStorage.setItem("currentRoomId", data.roomId);
      if (data.playerId) localStorage.setItem("playerId", data.playerId);
      if (this.playerName) localStorage.setItem("playerName", this.playerName);
      localStorage.setItem("sessionToken", data.sessionToken || "");
      this.sessionToken = data.sessionToken || "";
      this.emit(SocketEvent.ROOM_CREATED, data);
    });

    this.socket.on(SocketEvent.ROOM_JOINED, (data: JoinRoomResponse) => {
      debug("👥 [ROOM_JOINED] received", {
        roomId: data.roomId,
        playerId: data.playerId,
        hasSessionToken: !!data.sessionToken,
        previousPlayerId: this.playerId,
        previousRoomId: this.roomId,
      });
      this.roomId = data.roomId ?? null;
      this.playerId = data.playerId ?? null;
      localStorage.setItem("sessionToken", data.sessionToken || "");
      if (data.roomId) localStorage.setItem("currentRoomId", data.roomId);
      if (data.playerId) localStorage.setItem("playerId", data.playerId);
      if (this.playerName) localStorage.setItem("playerName", this.playerName);
      this.sessionToken = data.sessionToken || "";
      this.emit(SocketEvent.ROOM_JOINED, data);
      // A reconnect re-establishes the socket mapping via rejoin; this is the
      // first moment a queued intent can be sent without PLAYER_NOT_FOUND.
      this.flushPendingIntent();
    });

    this.socket.on(SocketEvent.ROOM_UPDATED, (roomState: RoomState) => {
      debug("🔄 Room updated:", roomState);
      this.emit(SocketEvent.ROOM_UPDATED, roomState);
    });

    this.socket.on(SocketEvent.PLAYER_JOINED, (data: PlayerJoinedData) => {
      debug("👤 Player joined:", data);
      this.emit(SocketEvent.PLAYER_JOINED, data);
    });

    this.socket.on(SocketEvent.PLAYER_LEFT, (data: PlayerLeftData) => {
      debug("👋 Player left:", data);
      this.emit(SocketEvent.PLAYER_LEFT, data);
    });

    // Player reconnection event
    this.socket.on(
      SocketEvent.PLAYER_RECONNECTED,
      (data: PlayerReconnectedData) => {
        debug("🔄 Player reconnected:", data);
        this.emit(SocketEvent.PLAYER_RECONNECTED, data);
      },
    );

    this.socket.on(SocketEvent.ROOM_LIST, (rooms: RoomListEntry[]) => {
      debug("📋 Public rooms received:", rooms);
      this.emit(SocketEvent.ROOM_LIST, rooms);
    });

    this.socket.on(SocketEvent.GAME_STARTED, () => {
      debug("🎲 Game started!");
      this.emit(SocketEvent.GAME_STARTED);
    });

    this.socket.on(
      SocketEvent.PREDICTION_REVEAL,
      (data: PredictionRevealData) => {
        this.emit(SocketEvent.PREDICTION_REVEAL, data);
      },
    );

    // Game state events.
    //
    // The hand is a separate slice from the public snapshot: it is cached here
    // verbatim rather than patched into `lastGameState`, so what we hand back to
    // the game layer is exactly what the server said.
    this.socket.on(SocketEvent.GAME_STATE_UPDATE, (payload: unknown) => {
      const state = this.decodeState(payload);
      if (!state) return;
      this.lastGameState = state;
      this.emit(SocketEvent.GAME_STATE_UPDATE, state);
    });

    this.socket.on(
      SocketEvent.MY_HAND_UPDATE,
      (payload: MyHandUpdatePayload) => {
        this.rememberHand(payload);
        this.emit(SocketEvent.MY_HAND_UPDATE, payload);
      },
    );

    // Atomic snapshot used on join, reconnect and resync.
    this.socket.on(SocketEvent.GAME_SYNC, (payload: EncodedGameState) => {
      const state = this.decodeState(payload);
      if (!state) return;
      this.lastGameState = state;
      // A sync is authoritative: it carries the private hand inside the same
      // encoded state, and decoding it replaced this client's card dictionary.
      this.rememberHand({
        myHand: state.myHand ?? [],
        drewFinishingCard: state.drewFinishingCard ?? false,
        version: state.version,
      });
      this.emit(SocketEvent.GAME_SYNC, {
        state,
        hand: {
          myHand: state.myHand ?? [],
          drewFinishingCard: state.drewFinishingCard ?? false,
          version: state.version,
        },
      });
    });

    // Lightweight mid-turn patch. Deliberately does not touch lastGameState:
    // that cache holds full snapshots and stays valid for reconnect/resync.
    this.socket.on(SocketEvent.GAME_STATE_DELTA, (payload: unknown) => {
      const delta = this.decodeDelta(payload);
      if (!delta) return;
      this.emit(SocketEvent.GAME_STATE_DELTA, delta);
    });

    // The turn clock was restarted (or cleared) without a state change: the
    // player reordered their hand, sent chat, or had a move rejected.
    this.socket.on(
      SocketEvent.TURN_DEADLINE,
      (payload: TurnDeadlinePayload) => {
        this.emit(SocketEvent.TURN_DEADLINE, payload);
      },
    );

    this.socket.on(SocketEvent.ROUND_STARTED, (data: RoundStartedData) => {
      debug(`🔄 Round ${data.round} started`);
      this.emit(SocketEvent.ROUND_STARTED, data);
    });

    this.socket.on(SocketEvent.ROUND_ENDED, (data: RoundEndedData) => {
      debug(`🎮 Round ${data.round} ended, winner: ${data.winner.name}`);
      this.emit(SocketEvent.ROUND_ENDED, data);
    });

    // Meld phase skipped event
    this.socket.on(
      SocketEvent.MELD_PHASE_SKIPPED,
      (data: MeldPhaseSkippedData) => {
        debug("⏭️ Meld phase skipped");
        this.emit(SocketEvent.MELD_PHASE_SKIPPED, data);
      },
    );

    this.socket.on(SocketEvent.GAME_OVER, (data: GameOverData) => {
      debug("🏆 Game over:", data);
      this.emit(SocketEvent.GAME_OVER, data);
    });

    // Chat events
    this.socket.on(SocketEvent.CHAT_MESSAGE, (message: ChatMessage) => {
      this.emit(SocketEvent.CHAT_MESSAGE, message);
    });

    // Voice clip event
    this.socket.on(
      SocketEvent.VOICE_CLIP,
      (data: VoiceClipBroadcastData, buffer: ArrayBuffer) => {
        this.emit(SocketEvent.VOICE_CLIP, data, buffer);
      },
    );

    // Error and info
    this.socket.on(SocketEvent.ERROR, (error: ErrorResponse) => {
      console.error("⚠️ Server error:", error);
      this.emit(SocketEvent.ERROR, error);
    });

    this.socket.on("info", (info: InfoMessage) => {
      debug("ℹ️ Info:", info);
      this.emit("info", info);
    });
  }

  // =============================================================================
  // WIRE DECODING
  // =============================================================================

  /**
   * Decode a server state payload, keeping the card dictionary up to date.
   *
   * A decode failure means the dictionary drifted (a payload was missed). The
   * right response is a fresh sync, not a half-rendered table, so the failure is
   * swallowed and a `sync_required` event is emitted instead.
   */
  private decodeState(payload: unknown): GameStateUpdate | null {
    if (!isEncodedGameState(payload)) {
      // A plain snapshot (first payload of a game, or a sync) seeds the
      // dictionary so later incremental payloads can reference these ids.
      const state = payload as GameStateUpdate;
      for (const card of cardsInState(state)) this.cardCache.set(card.id, card);
      for (const player of state.players ?? []) {
        if (player.avatarUrl) this.avatarCache.set(player.id, player.avatarUrl);
      }
      return state;
    }
    try {
      const decoded = decodeGameState(payload, {
        cardCache: this.cardCache,
        avatarCache: this.avatarCache,
      });
      if (payload.full) {
        // `full` means "this is the whole dictionary": replace, so a stale or
        // oversized local cache cannot survive a sync. Merging here was one half
        // of the drift that made every later incremental payload undecodable.
        this.cardCache = new Map(
          decoded.newCards.map((card) => [card.id, card]),
        );
      } else {
        for (const card of decoded.newCards) this.cardCache.set(card.id, card);
      }
      for (const player of decoded.value.players) {
        if (player.avatarUrl) this.avatarCache.set(player.id, player.avatarUrl);
      }
      return decoded.value;
    } catch (error) {
      console.error("Failed to decode game state; requesting a resync", error);
      this.emit("sync_required");
      return null;
    }
  }

  private decodeDelta(payload: unknown): GameStateDelta | null {
    if (!isEncodedGameStateDelta(payload)) return payload as GameStateDelta;
    try {
      const decoded = decodeGameStateDelta(payload, {
        cardCache: this.cardCache,
        avatarCache: this.avatarCache,
      });
      for (const card of decoded.newCards) this.cardCache.set(card.id, card);
      return decoded.value;
    } catch (error) {
      console.error("Failed to decode game delta; requesting a resync", error);
      this.emit("sync_required");
      return null;
    }
  }

  private rememberHand(payload: MyHandUpdatePayload): void {
    this.lastMyHand = payload.myHand;
    this.lastDrewFinishingCard = payload.drewFinishingCard;
    this.lastHandVersion = payload.version;
  }

  // =============================================================================
  // ROOM MANAGEMENT
  // =============================================================================

  /**
   * Create a new game room
   */
  createRoom(
    playerName: string,
    maxPlayers: number = GAME_CONFIG.MAX_PLAYERS,
    isPrivate: boolean = false,
  ): void {
    if (!this.socket) {
      console.error("Nisi povezan sa serverom");
      return;
    }

    this.playerName = playerName;
    localStorage.setItem("playerName", playerName);

    const request: CreateRoomRequest = {
      playerName,
      maxPlayers,
      isPrivate,
    };

    this.socket.emit(SocketEvent.CREATE_ROOM, request);
  }

  /**
   * Join an existing room
   */
  joinRoom(roomId: string, playerName: string, password?: string): void {
    if (!this.socket) {
      console.error("Nisi povezan sa serverom");
      return;
    }

    this.playerName = playerName;
    localStorage.setItem("playerName", playerName);

    const request: JoinRoomRequest = {
      roomId,
      playerName,
      password,
    };

    this.socket.emit(SocketEvent.JOIN_ROOM, request);
  }

  /**
   * Ask the server for the authoritative snapshot of the room this client is
   * still in — without leaving it or touching the socket.
   *
   * Used when the lobby is reopened after a match ("Igraj opet"): the socket
   * stayed in the room, but the lobby tore its listener set down for the
   * hand-off and cleared its roster on close, so it has no state of its own.
   * The server answers with ROOM_JOINED plus a ROOM_UPDATED broadcast.
   *
   * The in-memory identity wins over storage here: the game hands this exact
   * manager back, and it already holds the live room/player/token.
   */
  requestRoomState(): void {
    const roomId = this.roomId ?? localStorage.getItem("currentRoomId");
    const playerId = this.playerId ?? localStorage.getItem("playerId");
    const playerName = this.playerName ?? localStorage.getItem("playerName");
    if (!roomId || !playerId || !playerName || !this.socket) return;

    this.socket.emit(SocketEvent.REJOIN_ROOM, {
      roomId,
      playerId,
      playerName,
      sessionToken:
        this.sessionToken ?? localStorage.getItem("sessionToken") ?? undefined,
    });
  }

  rejoinRoom(): void {
    const savedRoomId = localStorage.getItem("currentRoomId");
    const savedPlayerId = localStorage.getItem("playerId");
    const savedPlayerName = localStorage.getItem("playerName");
    const savedSessionToken = localStorage.getItem("sessionToken");

    debug("🔄 [REJOIN] attempt", {
      savedRoomId,
      savedPlayerId,
      savedPlayerName,
      hasSessionToken: !!savedSessionToken,
      instancePlayerId: this.playerId,
      instanceSessionToken: this.sessionToken
        ? this.sessionToken.substring(0, 8) + "..."
        : null,
      instanceRoomId: this.roomId,
      socketConnected: this.socket?.connected,
    });

    if (savedRoomId && savedPlayerId && savedPlayerName && this.socket) {
      debug("🔄 Rejoining previous room:", savedRoomId);
      this.socket.emit(SocketEvent.REJOIN_ROOM, {
        roomId: savedRoomId,
        playerId: savedPlayerId,
        playerName: savedPlayerName,
        sessionToken: this.sessionToken || savedSessionToken,
      });
    }
  }
  /**
   * Leave the current room
   */
  async leaveRoom(): Promise<void> {
    if (!this.roomId) {
      console.warn("leaveRoom called but no roomId set");
      localStorage.removeItem("currentRoomId");
      localStorage.removeItem("playerId");
      localStorage.removeItem("sessionToken");
      return;
    }
    if (!this.socket) return;

    const roomId = this.roomId;

    // Wait for the server to acknowledge LEAVE_ROOM before we let the
    // caller tear down the socket. Falls back after 2s so a dead server
    // doesn't hang the UI.
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      this.socket!.emit(SocketEvent.LEAVE_ROOM, { roomId }, () => finish());
      setTimeout(finish, 2000);
    });

    localStorage.removeItem("currentRoomId");
    localStorage.removeItem("playerId");
    localStorage.removeItem("sessionToken");

    // Clear state
    this.lastGameState = null;
    this.roomId = null;
    this.playerId = null;
    this.sessionToken = null;
  }

  /**
   * Rejoin a room after a temporary disconnection.
   * Uses the persistent player ID from localStorage.
   */

  requestPublicRooms(): void {
    if (!this.socket) {
      console.error("Nisi povezan sa serverom");
      return;
    }

    debug("🔍 Requesting public room list...");
    this.socket.emit(SocketEvent.GET_ROOMS);
  }

  joinLobby(): void {
    this.socket?.emit(SocketEvent.JOIN_LOBBY);
  }

  leaveLobby(): void {
    this.socket?.emit(SocketEvent.LEAVE_LOBBY);
  }

  /**
   * Start the game (host only)
   */
  startGame(totalRounds: number): void {
    if (!this.socket || !this.roomId) return;

    this.socket.emit(SocketEvent.START_GAME, {
      roomId: this.roomId,
      totalRounds,
    });
  }

  startNewRound(): void {
    if (!this.validateGameAction()) return;

    // The server derives the room from this socket.
    this.socket!.emit(SocketEvent.START_NEW_ROUND, {});
  }

  // =============================================================================
  // GAME ACTIONS
  // =============================================================================

  /**
   * Emit a gameplay action and await its acknowledgement.
   *
   * The server answers every action exactly once with an {@link ActionAck}, so
   * the client never has to infer success from a later state broadcast. Returns
   * false when the action could not be sent at all (no socket / no room).
   */
  private emitAction(
    event: string,
    payload: Record<string, unknown>,
    requestId: string,
    onAck?: (ack: ActionAck) => void,
  ): ActionEmitResult {
    if (this.canEmit()) {
      this.emitActionNow({ event, payload, requestId, onAck, queuedAt: 0 });
      return "sent";
    }

    // Not seated at a table: there is nothing to replay into, so fail loudly
    // rather than holding an intent that can never be sent.
    if (!this.roomId) {
      console.error("❌ Action blocked: Network disconnected or not in room");
      this.emit(SocketEvent.ERROR, {
        code: "NETWORK_DISCONNECTED",
        message:
          "Potez nije poslan: veza je prekinuta. Pokušavam ponovno povezivanje...",
      });
      return "rejected";
    }

    // Offline while seated: hold exactly one intent and replay it after the
    // reconnect. The request id travels with it, so the server can recognise
    // the retry.
    if (this.pendingIntent) {
      this.emit(SocketEvent.ERROR, {
        code: "NETWORK_DISCONNECTED",
        message: "Već čekam na vezu — sačekaj da se prethodni potez pošalje.",
      });
      return "rejected";
    }

    this.pendingIntent = {
      event,
      payload,
      requestId,
      onAck,
      queuedAt: Date.now(),
    };
    this.emit("info", {
      type: "info",
      message: "Veza je prekinuta — potez će biti poslan kada se vrati.",
    });
    return "queued";
  }

  private canEmit(): boolean {
    return !!this.socket && this.isConnected && !!this.roomId;
  }

  private emitActionNow(intent: PendingIntent): void {
    const args: unknown[] = [
      { ...intent.payload, requestId: intent.requestId },
    ];
    // Only pass a callback when one was supplied: socket.io treats a trailing
    // function as the acknowledgement handler.
    if (intent.onAck) {
      const onAck = intent.onAck;
      args.push((ack: ActionAck) => {
        // Any answer settles the intent, successful or not: retrying a rejected
        // move would just be rejected again.
        this.pendingIntent = null;
        onAck(ack);
      });
    }
    this.socket!.emit(intent.event, ...args);
  }

  /**
   * Replay the intent held while the connection was down.
   *
   * Called when the socket reconnects (and again on room rejoin, which is the
   * point where the server knows who we are again). An intent older than
   * {@link PENDING_INTENT_TTL_MS} is dropped: firing a stale move minutes later
   * would act on a table that has moved on.
   */
  private flushPendingIntent(): void {
    const intent = this.pendingIntent;
    if (!intent) return;
    if (!this.canEmit()) return;

    if (Date.now() - intent.queuedAt > PENDING_INTENT_TTL_MS) {
      this.pendingIntent = null;
      this.emit(SocketEvent.ERROR, {
        code: "ACK_TIMEOUT",
        message: "Veza je bila prekinuta predugo — potez nije poslan.",
      });
      return;
    }

    this.pendingIntent = null;
    this.emitActionNow(intent);
  }

  /** True while an intent is waiting for the connection. */
  hasPendingIntent(): boolean {
    return this.pendingIntent !== null;
  }

  /** Draw a card from the deck. */
  drawCard(
    requestId: string,
    onAck?: (ack: ActionAck) => void,
  ): ActionEmitResult {
    return this.emitAction(SocketEvent.DRAW_CARD, {}, requestId, onAck);
  }

  /** Draw the top card from the discard pile. */
  drawFromDiscard(
    requestId: string,
    onAck?: (ack: ActionAck) => void,
  ): ActionEmitResult {
    return this.emitAction(SocketEvent.DRAW_FROM_DISCARD, {}, requestId, onAck);
  }

  /** Take the finishing card. */
  takeFinishingCard(
    requestId: string,
    onAck?: (ack: ActionAck) => void,
  ): ActionEmitResult {
    return this.emitAction(
      SocketEvent.TAKE_FINISHING_CARD,
      {},
      requestId,
      onAck,
    );
  }

  /** Discard a card. */
  discardCard(
    requestId: string,
    cardId: string,
    onAck?: (ack: ActionAck) => void,
  ): ActionEmitResult {
    return this.emitAction(
      SocketEvent.DISCARD_CARD,
      { cardId },
      requestId,
      onAck,
    );
  }

  undoSpecialDraw(
    requestId: string,
    onAck?: (ack: ActionAck) => void,
  ): ActionEmitResult {
    return this.emitAction(SocketEvent.UNDO_SPECIAL_DRAW, {}, requestId, onAck);
  }

  /** Lay down melds. */
  layMelds(
    requestId: string,
    melds: string[][],
    onAck?: (ack: ActionAck) => void,
  ): ActionEmitResult {
    return this.emitAction(SocketEvent.LAY_MELDS, { melds }, requestId, onAck);
  }

  /**
   * Skip the meld phase and move to discard.
   * CRITICAL: This notifies the server to transition phases
   */
  skipMeld(
    requestId: string,
    onAck?: (ack: ActionAck) => void,
  ): ActionEmitResult {
    return this.emitAction(SocketEvent.SKIP_MELD, {}, requestId, onAck);
  }

  /**
   * Add a card to an existing meld.
   * @param cardId - ID of the card to add
   * @param meldOwner - Player ID who owns the meld
   * @param meldIndex - Index of the meld (0-indexed)
   */
  addCardToMeld(
    requestId: string,
    cardId: string,
    meldOwner: string,
    meldIndex: number,
    onAck?: (ack: ActionAck) => void,
  ): ActionEmitResult {
    return this.emitAction(
      SocketEvent.ADD_TO_MELD,
      { cardId, meldOwner, meldIndex },
      requestId,
      onAck,
    );
  }

  /**
   * Reorder cards in hand (visual only, no validation).
   *
   * Fire-and-forget: the acknowledgement is not awaited, because a dropped
   * reorder is harmless and the next hand update re-syncs the order.
   */
  reorderHand(fromIndex: number, toIndex: number): ActionEmitResult {
    // A fresh id per reorder: reordering is idempotent, and a shared id would
    // let the server's replay window swallow every reorder after the first.
    return this.emitAction(
      SocketEvent.REORDER_HAND,
      { fromIndex, toIndex },
      createRequestId(),
    );
  }

  predictWin(): void {
    if (!this.validateGameAction()) return;
    this.socket!.emit(SocketEvent.PREDICT_WIN, {});
  }

  // =============================================================================
  // CHAT & SOCIAL
  // =============================================================================

  /**
   * Send a chat message
   */
  sendChatMessage(message: string): void {
    if (!this.socket || !this.roomId) return;

    const request: ChatMessageRequest = { message };

    this.socket.emit(SocketEvent.CHAT_MESSAGE, request);
  }

  // =============================================================================
  // UTILITIES
  // =============================================================================

  /**
   * Validate that we can perform a game action
   */
  private validateGameAction(): boolean {
    if (!this.canEmit()) {
      console.error("❌ Action blocked: Network disconnected or not in room");

      // Emit a local error event so the UI/Handlers know immediately
      this.emit(SocketEvent.ERROR, {
        code: "NETWORK_DISCONNECTED",
        message:
          "Potez nije poslan: veza je prekinuta. Pokušavam ponovno povezivanje...",
      });
      return false;
    }

    return true;
  }

  public emitToServer<T = unknown>(
    event: string,
    data?: unknown,
    callback?: (response: T) => void,
  ): boolean {
    if (this.socket?.connected) {
      this.socket.emit(event, data, callback);
      return true;
    }
    console.error(`Cannot emit ${event}: socket not connected`);
    return false;
  }

  public emitBinaryToServer(
    event: string,
    metadata: unknown,
    buffer: ArrayBuffer,
  ): boolean {
    if (this.socket?.connected) {
      this.socket.emit(event, metadata, buffer);
      return true;
    }
    console.error(`Cannot emit ${event}: socket not connected`);
    return false;
  }
  /**
   * Disconnect from the server
   */
  disconnect(): void {
    if (this.socket) {
      this.socket.disconnect();
      this.socket.removeAllListeners();

      this.socket = null;
    }

    localStorage.removeItem("currentRoomId");
    localStorage.removeItem("playerId");
    localStorage.removeItem("sessionToken");

    this.roomId = null;
    this.playerId = null;
    this.playerName = null;
    this.sessionToken = null;
    this.isConnected = false;
    this.lastGameState = null;
    this.lastMyHand = [];
    this.lastDrewFinishingCard = false;
    this.pendingIntent = null;

    if (typeof window !== "undefined" && this.windowEventsBound) {
      window.removeEventListener("online", this.onBrowserOnline);
      window.removeEventListener("offline", this.onBrowserOffline);
      this.windowEventsBound = false;
    }
  }

  // =============================================================================
  // GETTERS
  // =============================================================================

  getRoomId(): string | null {
    return this.roomId;
  }

  getPlayerId(): string | null | undefined {
    return this.playerId;
  }

  getPlayerName(): string | null {
    return this.playerName;
  }

  /**
   * Ask for a full snapshot. The server derives the room from the socket.
   *
   * `reason` is diagnostic: `/metrics` separates routine reconnects from
   * `decode-drift`, which means the client's card dictionary fell out of step.
   */
  getGameState(reason: ResyncRequest["reason"] = "unknown"): void {
    if (!this.roomId) return;
    this.socket?.emit(SocketEvent.GET_GAME_STATE, { reason });
  }

  isInRoom(): boolean {
    return this.roomId !== null;
  }

  getConnectionStatus(): ConnectionStatus {
    if (!this.browserOnline) return "offline";
    if (this.isConnected) return "connected";
    if (this.reconnectAttempts > 0) return "reconnecting";
    return "disconnected";
  }
  getLastGameState(): GameStateUpdate | null {
    return this.lastGameState;
  }

  /** The private hand that belongs to {@link getLastGameState}. */
  getLastHand(): MyHandUpdatePayload | null {
    if (this.lastMyHand.length === 0 && this.lastHandVersion === 0) return null;
    return {
      myHand: this.lastMyHand,
      drewFinishingCard: this.lastDrewFinishingCard,
      version: this.lastHandVersion,
    };
  }

  clearGameState(): void {
    this.pendingIntent = null;
    this.lastGameState = null;
    this.lastMyHand = [];
    this.lastDrewFinishingCard = false;
    this.pendingIntent = null;
    this.lastHandVersion = 0;
    this.cardCache.clear();
    this.avatarCache.clear();
  }
}
