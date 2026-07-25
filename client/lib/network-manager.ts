// client/lib/network-manager.ts
import { io, Socket } from "socket.io-client";
import { EventEmitter } from "eventemitter3";
import {
  SocketEvent,
  VoiceOfferData,
    VoiceAnswerData,
    VoiceIceCandidateData,
    VoicePeerJoinedData,
    VoicePeerLeftData,
  CreateRoomRequest,
  JoinRoomRequest,
  DrawCardRequest,
  DiscardCardRequest,
  LayMeldsRequest,
  GameStateUpdate,
  MyHandUpdatePayload,
  ErrorResponse,
  RoomState,
  GameOverData,
  ChatMessageRequest,
  ChatMessage,
  InfoMessage,
  GAME_CONFIG,
} from "../../shared/";
import {
  CardData,
  PredictionRevealData,
  RoundEndedData,
  RoundStartedData,
} from "../../shared/types/socket-events";

const debug = (import.meta as any).env?.DEV
  ? (...args: unknown[]) => console.log(...args)
  : () => {};

// =============================================================================
// NETWORK MANAGER
// =============================================================================

export class NetworkManager extends EventEmitter {
  private socket: Socket | null = null;
  private roomId: string | null = localStorage.getItem("currentRoomId");
  private playerId: string | null = localStorage.getItem("playerId");
  private sessionToken: string | null = localStorage.getItem("sessionToken");
  private playerName: string | null = localStorage.getItem("playerName");
  private isConnected: boolean = false;
  private reconnectAttempts: number = 0;
  private lastGameState: GameStateUpdate | null = null;
  private lastMyHand: CardData[] = [];
  private lastDrewFinishingCard: boolean = false;

  emit(event: string | symbol, ...args: any[]): boolean {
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

  once(
    event: string | symbol,
    fn: (...args: any[]) => void,
    context?: any,
  ): this {
    const wrapper = (...args: any[]) => {
      this.off(event, wrapper as any);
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

    const savedToken = localStorage.getItem("accessToken");
    let accessToken: string | undefined = savedToken ?? undefined;
      if (!accessToken) {
        try {
          const res = await fetch(`${url}/api/auth/refresh`, { credentials: "include" });
          if (res.ok) {
            const data = await res.json() as { accessToken: string };
            accessToken = data.accessToken;
            localStorage.setItem("accessToken", accessToken) ;
          }
        } catch { /* not logged in */ }
      }

    const socket = io(url, {
      reconnection: true,
      reconnectionAttempts: 15,
      reconnectionDelay: 3000,
      reconnectionDelayMax: 3000,
      timeout: 5000,
      rememberUpgrade: true,
      withCredentials: true,
      auth: { token: accessToken },
    });
    this.socket = socket;
    return new Promise((resolve, reject) => {
      let settled = false;
      const timeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error("Connection timeout — server unreachable"));
        }
      }, 10000);
      // Connection events
      socket.on("connect", () => {
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          this.isConnected = true;
          this.reconnectAttempts = 0;
          this.emit("connected"); // only on first connect
          resolve();
        } else {
          // subsequent reconnects — let socket.io.on("reconnect") handle it
          this.isConnected = true;
          this.reconnectAttempts = 0;
        }
      });

      socket.on("connect_error", (error) => {
        console.error("❌ Connection error:", error);
        this.isConnected = false;
        this.emit("connect_error", error);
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
      });

      socket.io.on("reconnect", (attemptNumber: number) => {
        debug(`🔄 Reconnected after ${attemptNumber} attempts`);
        this.emit("reconnected");
      });

      socket.io.on("reconnect_attempt", (attemptNumber: number) => {
        this.reconnectAttempts = attemptNumber;
        debug(`🔄 Reconnection attempt ${attemptNumber}`);
        this.emit("reconnecting", attemptNumber);
      });

      socket.io.on("reconnect_failed", () => {
        console.error("❌ Reconnection failed");

        this.emit("reconnect_failed");
      });

      // Set up all game event listeners
      this.setupEventListeners();
    });
  }

  /**
   * Set up all Socket.io event listeners
   */
  private setupEventListeners(): void {
    if (!this.socket) return;

    // Room events
    this.socket.on(SocketEvent.ROOM_CREATED, (data) => {
      debug("🎮 Room created:", data);
      this.roomId = data.roomId;
      this.playerId = data.playerId;
      localStorage.setItem("currentRoomId", data.roomId);
      localStorage.setItem("playerId", data.playerId);
      if (this.playerName) localStorage.setItem("playerName", this.playerName);
      localStorage.setItem("sessionToken", data.sessionToken || "");
      this.sessionToken = data.sessionToken || "";
      this.emit(SocketEvent.ROOM_CREATED, data);
    });

    this.socket.on(SocketEvent.ROOM_JOINED, (data) => {
      debug("👥 [ROOM_JOINED] received", {
        roomId: data.roomId,
        playerId: data.playerId,
        hasSessionToken: !!data.sessionToken,
        previousPlayerId: this.playerId,
        previousRoomId: this.roomId,
      });
      this.roomId = data.roomId;
      this.playerId = data.playerId;
      localStorage.setItem("sessionToken", data.sessionToken || "");
      localStorage.setItem("currentRoomId", data.roomId);
      localStorage.setItem("playerId", data.playerId);
      if (this.playerName) localStorage.setItem("playerName", this.playerName);
      this.sessionToken = data.sessionToken || "";
      this.emit(SocketEvent.ROOM_JOINED, data);
    });

    this.socket.on(SocketEvent.ROOM_UPDATED, (roomState: RoomState) => {
      debug("🔄 Room updated:", roomState);
      this.emit(SocketEvent.ROOM_UPDATED, roomState);
    });

    this.socket.on(SocketEvent.PLAYER_JOINED, (data) => {
      debug("👤 Player joined:", data);
      this.emit(SocketEvent.PLAYER_JOINED, data);
    });

    this.socket.on(SocketEvent.PLAYER_LEFT, (data) => {
      debug("👋 Player left:", data);
      this.emit(SocketEvent.PLAYER_LEFT, data);
    });

    // Player reconnection event
    this.socket.on(SocketEvent.PLAYER_RECONNECTED, (data) => {
      debug("🔄 Player reconnected:", data);
      this.emit(SocketEvent.PLAYER_RECONNECTED, data);
    });

    this.socket.on(SocketEvent.ROOM_LIST, (rooms: any[]) => {
      debug("📋 Public rooms received:", rooms);
      this.emit(SocketEvent.ROOM_LIST, rooms);
    });

    this.socket.on(SocketEvent.GAME_STARTED, () => {
      debug("🎲 Game started!");
      this.emit(SocketEvent.GAME_STARTED);
    });

    this.socket.on(SocketEvent.PREDICTION_REVEAL, (data: PredictionRevealData) => {
      this.emit(SocketEvent.PREDICTION_REVEAL, data);
    });

    // Game state events
    this.socket.on(SocketEvent.GAME_STATE_UPDATE, (state: GameStateUpdate) => {
      if (state.myHand === undefined && this.lastMyHand.length > 0) {
          state.myHand = this.lastMyHand;
          state.drewFinishingCard = state.drewFinishingCard ?? this.lastDrewFinishingCard;
        }
        this.lastGameState = state;
        this.emit(SocketEvent.GAME_STATE_UPDATE, state);
    });

    this.socket.on(SocketEvent.MY_HAND_UPDATE, (payload: MyHandUpdatePayload) => {
      this.lastMyHand = payload.myHand;
      this.lastDrewFinishingCard = payload.drewFinishingCard;
      if (this.lastGameState) {
        this.lastGameState.myHand = payload.myHand;
        this.lastGameState.drewFinishingCard = payload.drewFinishingCard;
      }
      this.emit(SocketEvent.MY_HAND_UPDATE, payload);
    });

    this.socket.on(SocketEvent.ROUND_STARTED, (data: RoundStartedData) => {
      debug(`🔄 Round ${data.round} started`);
      this.emit(SocketEvent.ROUND_STARTED, data);
    });

    this.socket.on(SocketEvent.ROUND_ENDED, (data: RoundEndedData) => {
      debug(`🎮 Round ${data.round} ended, winner: ${data.winner.name}`);
      this.emit(SocketEvent.ROUND_ENDED, data);
    });

    // Meld phase skipped event
    this.socket.on(SocketEvent.MELD_PHASE_SKIPPED, (data) => {
      debug("⏭️ Meld phase skipped");
      this.emit(SocketEvent.MELD_PHASE_SKIPPED, data);
    });

    // Card added to meld event
    this.socket.on(SocketEvent.CARD_ADDED_TO_MELD, (data) => {
      debug("➕ Card added to meld");
      this.emit(SocketEvent.CARD_ADDED_TO_MELD, data);
    });

    this.socket.on(SocketEvent.GAME_OVER, (data: GameOverData) => {
      debug("🏆 Game over:", data);
      this.emit(SocketEvent.GAME_OVER, data);
    });

    // Chat events
    this.socket.on(SocketEvent.CHAT_MESSAGE, (message: ChatMessage) => {
      this.emit(SocketEvent.CHAT_MESSAGE, message);
    });

    // Voice signaling events
    this.socket.on(SocketEvent.VOICE_OFFER, (data: VoiceOfferData) => {
      this.emit(SocketEvent.VOICE_OFFER, data);
    });
    this.socket.on(SocketEvent.VOICE_ANSWER, (data: VoiceAnswerData) => {
      this.emit(SocketEvent.VOICE_ANSWER, data);
    });
    this.socket.on(SocketEvent.VOICE_ICE_CANDIDATE, (data: VoiceIceCandidateData) => {
      this.emit(SocketEvent.VOICE_ICE_CANDIDATE, data);
    });
    this.socket.on(SocketEvent.VOICE_PEER_JOINED, (data: VoicePeerJoinedData) => {
      this.emit(SocketEvent.VOICE_PEER_JOINED, data);
    });
    this.socket.on(SocketEvent.VOICE_PEER_LEFT, (data: VoicePeerLeftData) => {
      this.emit(SocketEvent.VOICE_PEER_LEFT, data);
    });

    // Error and info
    this.socket.on(SocketEvent.ERROR, (error: ErrorResponse) => {
      console.error("⚠️ Server error:", error);
      this.emit(SocketEvent.ERROR, error);
    });

    this.socket.on(SocketEvent.INFO, (info: InfoMessage) => {
      debug("ℹ️ Info:", info);
      this.emit(SocketEvent.INFO, info);
    });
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
      console.error("Not connected to server");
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
      console.error("Not connected to server");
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
      console.error("Not connected to server");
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

    this.socket!.emit(SocketEvent.START_NEW_ROUND, {
      roomId: this.roomId!,
    });
  }

  // =============================================================================
  // GAME ACTIONS
  // =============================================================================

  /**
   * Draw a card from the deck
   */
  drawCard(): void {
    if (!this.validateGameAction()) return;

    const request: DrawCardRequest = {
      roomId: this.roomId!,
    };

    this.socket!.emit(SocketEvent.DRAW_CARD, request);
  }

  /**
   * Draw the top card from the discard pile
   */
  drawFromDiscard(): void {
    if (!this.validateGameAction()) return;

    this.socket!.emit(SocketEvent.DRAW_FROM_DISCARD, {
      roomId: this.roomId!,
    });
  }

  /**
   * Take the finishing card
   */
  takeFinishingCard(): void {
    if (!this.validateGameAction()) return;

    this.socket!.emit(SocketEvent.TAKE_FINISHING_CARD, {
      roomId: this.roomId!,
      playerId: this.playerId,
    });
  }

  /**
   * Discard a card
   */
  discardCard(cardId: string): void {
    if (!this.validateGameAction()) return;

    const request: DiscardCardRequest = {
      roomId: this.roomId!,
      cardId,
    };

    this.socket!.emit(SocketEvent.DISCARD_CARD, request);
  }

  undoSpecialDraw(): void {
    this.socket!.emit(SocketEvent.UNDO_SPECIAL_DRAW, {
      roomId: this.roomId!,
    });
  }

  /**
   * Lay down melds
   */
  layMelds(melds: string[][]): void {
    if (!this.validateGameAction()) return;

    const request: LayMeldsRequest = {
      roomId: this.roomId!,
      melds,
    };

    this.socket!.emit(SocketEvent.LAY_MELDS, request);
  }

  /**
   * Skip the meld phase and move to discard
   * CRITICAL: This notifies the server to transition phases
   */
  skipMeld(): void {
    if (!this.validateGameAction()) return;

    this.socket!.emit(SocketEvent.SKIP_MELD, {
      roomId: this.roomId!,
      playerId: this.playerId,
    });
  }

  /**
   * Add a card to an existing meld
   */
  /**
   * Add a card to an existing meld
   * @param cardId - ID of the card to add
   * @param meldOwner - Player ID who owns the meld
   * @param meldIndex - Index of the meld (0-indexed)
   */
  addCardToMeld(cardId: string, meldOwner: string, meldIndex: number): void {
    if (!this.validateGameAction()) return;

    this.socket!.emit(SocketEvent.ADD_TO_MELD, {
      roomId: this.roomId!,
      playerId: this.playerId,
      cardId,
      meldOwner,
      meldIndex,
    });
  }

  /**
   * Reorder cards in hand (visual only, no validation)
   */
  reorderHand(fromIndex: number, toIndex: number): void {
    if (!this.validateGameAction()) return;

    this.socket!.emit(SocketEvent.REORDER_HAND, {
      roomId: this.roomId!,
      fromIndex,
      toIndex,
    });
  }

  predictWin(): void {
    if (!this.validateGameAction()) return;
    this.socket!.emit(SocketEvent.PREDICT_WIN, { roomId: this.roomId! });
  }

  setAccessToken(token: string): void {
    localStorage.setItem("accessToken", token);
    if (this.socket) {
      this.socket.auth = { token };
    }
  }

  // =============================================================================
  // CHAT & SOCIAL
  // =============================================================================

  /**
   * Send a chat message
   */
  sendChatMessage(message: string): void {
    if (!this.socket || !this.roomId) return;

    const request: ChatMessageRequest = {
      roomId: this.roomId,
      message,
    };

    this.socket.emit(SocketEvent.CHAT_MESSAGE, request);
  }

  /**
   * Send an emote
   */
  sendEmote(emoteType: "nice" | "oops" | "thinking" | "gg"): void {
    if (!this.socket || !this.roomId) return;

    this.socket.emit(SocketEvent.EMOTE, {
      roomId: this.roomId,
      emoteType,
    });
  }

  // =============================================================================
  // UTILITIES
  // =============================================================================

  /**
   * Validate that we can perform a game action
   */
  private validateGameAction(): boolean {
    if (!this.socket || !this.isConnected || !this.roomId) {
      console.error("❌ Action blocked: Network disconnected or not in room");

      // Emit a local error event so the UI/Handlers know immediately
      this.emit(SocketEvent.ERROR, {
        code: "NETWORK_DISCONNECTED",
        message: "Action failed: Connection lost. Trying to reconnect...",
      });
      return false;
    }

    return true;
  }

  public emitToServer(
    event: string,
    data?: any,
    callback?: (response: any) => void,
  ): boolean {
    if (this.socket?.connected) {
      this.socket.emit(event, data, callback);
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

  getGameState(): void {
    if (!this.roomId) return;
    this.socket?.emit(SocketEvent.GET_GAME_STATE, { roomId: this.roomId });
  }

  isInRoom(): boolean {
    return this.roomId !== null;
  }

  getConnectionStatus(): "connected" | "disconnected" | "reconnecting" {
    if (this.isConnected) return "connected";
    if (this.reconnectAttempts > 0) return "reconnecting";
    return "disconnected";
  }
  getLastGameState(): GameStateUpdate | null {
    return this.lastGameState;
  }
  clearGameState(): void {
    this.lastGameState = null;
  }
}
