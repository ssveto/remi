// shared/types/socket-events.ts
/**
 * Socket.io event definitions and payload types.
 *
 * IMPORTANT: This file imports types from other files.
 */

import type { CardData } from "./card-data.types";
import type { GamePhase } from "./game-state.types";
import { PlayerScoreEntry } from "./player.types";

// Re-export for convenience
export type { CardData, Suit } from "./card-data.types";
export { GamePhase, type MeldValidationResult } from "./game-state.types";

// =============================================================================
// SOCKET EVENTS
// =============================================================================

export const SocketEvent = {
  // Connection
  CONNECT: "connect",
  DISCONNECT: "disconnect",

  // Room Management
  CREATE_ROOM: "createRoom",
  JOIN_ROOM: "joinRoom",
  REJOIN_ROOM: "rejoinRoom",
  LEAVE_ROOM: "leaveRoom",
  START_GAME: "startGame",

  // Round management
  ROUND_STARTED: "roundStarted",
  ROUND_ENDED: "roundEnded",
  START_NEW_ROUND: "startNewRound",

  // Room Events (server -> clients)
  ROOM_CREATED: "roomCreated",
  ROOM_JOINED: "roomJoined",
  ROOM_UPDATED: "roomUpdated",
  PLAYER_JOINED: "playerJoined",
  PLAYER_LEFT: "playerLeft",
  PLAYER_RECONNECTED: "playerReconnected",
  GAME_STARTED: "gameStarted",
  ROOM_LIST: "roomList",
  GET_ROOMS: "getRooms",
  JOIN_LOBBY: "joinLobby",
  LEAVE_LOBBY: "leaveLobby",
  ADD_BOT: "addBot",
  REMOVE_BOT: "removeBot",

  // Game Actions (client -> server)
  DRAW_CARD: "drawCard",
  DRAW_FROM_DISCARD: "drawFromDiscard",
  TAKE_FINISHING_CARD: "takeFinishingCard",
  DISCARD_CARD: "discardCard",
  LAY_MELDS: "layMelds",
  SKIP_MELD: "skipMeld",
  ADD_TO_MELD: "addToMeld",
  REORDER_HAND: "reorderHand",
  UNDO_SPECIAL_DRAW: "undoSpecialDraw",
  UNDO_CONFIRMED: "undoConfirmed",

  // Game Events (server -> clients)
  GAME_STATE_UPDATE: "gameStateUpdate",
  MY_HAND_UPDATE: "myHandUpdate",
  // Lightweight per-action patch used during AI turns in place of a full
  // GAME_STATE_UPDATE. Carries only the acting player's public state plus the
  // shared scalars that can change mid-turn.
  GAME_STATE_DELTA: "gameStateDelta",
  // One atomic snapshot: public state plus the caller's private hand. Used on
  // join/reconnect/resync instead of a state broadcast followed by a hand
  // broadcast (and the extra client-side request that used to follow).
  GAME_SYNC: "gameSync",
  GET_GAME_STATE: "getGameState",
  MELD_PHASE_SKIPPED: "meldPhaseSkipped",
  // The current player did something, so the turn clock was restarted. Only the
  // deadline is sent: re-broadcasting the whole state for a hand reorder or a
  // chat line would be all cost and no information.
  TURN_DEADLINE: "turnDeadline",
  GAME_OVER: "gameOver",

  PREDICT_WIN: "predictWin",
  PREDICTION_REVEAL: "predictionReveal",

  // Chat & Social
  CHAT_MESSAGE: "chatMessage",

  // Voice clips
  VOICE_CLIP: "voiceClip",

  // Errors
  ERROR: "error",
} as const;

export type SocketEvent = (typeof SocketEvent)[keyof typeof SocketEvent];

// =============================================================================
// REQUEST PAYLOADS (Client -> Server)
// =============================================================================

export interface CreateRoomRequest {
  playerName: string;
  maxPlayers: number;
  isPrivate: boolean;
  password?: string;
}

export interface JoinRoomRequest {
  roomId: string;
  playerName: string;
  password?: string;
  playerId?: string;
}
export interface RejoinRoomRequest {
  roomId: string;
  playerId: string;
  playerName: string;
  sessionToken?: string;
}

export interface LeaveRoomRequest {
  roomId: string;
}

export interface LeaveRoomResponse {
  success: boolean;
  roomId?: string;
  error?: string;
}

export interface RoundStartedData {
  round: number;
  totalRounds: number;
}

export interface RoundEndedData {
  round: number;
  winner: {
    id: string;
    name: string;
  };
  roundScores: Array<{
    playerId: string;
    playerName: string;
    score: number;
  }>;
  cumulativeScores: Array<{
    playerId: string;
    playerName: string;
    score: number;
  }>;
}

/**
 * Common fields for every client -> server gameplay request.
 *
 * The room and the player are derived from the authenticated socket: trusting a
 * client-declared `roomId`/`playerId` only created a way for stale localStorage
 * to point an action at the wrong table. `requestId` correlates the request with
 * its {@link ActionAck}.
 */
export interface ActionRequest {
  requestId?: string;
}

/** A request that carries no arguments beyond its correlation id. */
export type EmptyRequest = ActionRequest;

export type DrawCardRequest = ActionRequest;
export type DrawFromDiscardRequest = ActionRequest;
export type TakeFinishingCardRequest = ActionRequest;
export type SkipMeldRequest = ActionRequest;
export type StartNewRoundRequest = ActionRequest;
export type PredictWinRequest = ActionRequest;

export interface DiscardCardRequest extends ActionRequest {
  cardId: string;
}

export interface LayMeldsRequest extends ActionRequest {
  melds: string[][]; // Array of arrays of card IDs
}

export interface AddToMeldRequest extends ActionRequest {
  cardId: string;
  meldOwner: string; // Player ID who owns the meld (multiplayer uses IDs)
  meldIndex: number; // Which meld of that player (0-indexed)
}

export interface ReorderHandRequest extends ActionRequest {
  fromIndex: number;
  toIndex: number;
}

export interface ChatMessageRequest extends ActionRequest {
  message: string;
}

/**
 * A request for a full snapshot.
 *
 * `reason` is diagnostic only — it never changes behaviour, but it lets
 * `/metrics` separate a routine post-reconnect sync from a client whose card
 * dictionary drifted (`decode-drift`), which is the canary for a wire-encoding
 * bug.
 */
export interface ResyncRequest {
  reason?: "reconnect" | "decode-drift" | "timeout" | "unknown";
}

/**
 * Acknowledgement for a gameplay action.
 *
 * Every gameplay emit carries a `requestId` and expects exactly one of these
 * back. The client no longer infers success from a state-version comparison, so
 * a rejection can roll back the optimistic UI precisely.
 */
export interface ActionAck {
  requestId: string;
  ok: boolean;
  /** State version produced by the action, when it succeeded. */
  version?: number;
  /** Present when `ok` is false. */
  code?: string;
  message?: string;
}

// =============================================================================
// RESPONSE PAYLOADS (Server -> Client)
// =============================================================================

export interface CreateRoomResponse {
  success: boolean;
  roomId?: string;
  playerId?: string;
  error?: string;
  sessionToken?: string;
}

export interface JoinRoomResponse {
  success: boolean;
  roomId?: string;
  playerId?: string;
  error?: string;
  sessionToken?: string;
}

/**
 * Main game state update sent to clients
 */
export interface GameStateUpdate {
  // Current turn info
  currentPlayerId: string;
  currentPlayerName: string;
  phase: GamePhase;
  cumulativeScores: PlayerScoreEntry[];
  /** Monotonic state version. Every mutation increments it. */
  version: number;

  currentRound: number;
  totalRounds: number;

  // Players
  players: PlayerState[];

  // Shared game elements
  drawPileSize: number;
  discardPileTop: CardData | null;
  finishingCard: CardData | null;
  finishingCardDrawn: boolean;
  drewFinishingCard?: boolean;
  jokerDiscardPending?: boolean;
  // My hand (only sent to the specific player)
  myHand?: CardData[];

  discardCardDrawnId?: string | null;

  predictionRevealed: boolean;
  playerPredictions?: Array<{ playerId: string; predictedWin: boolean }>;

  // Game metadata
  turnNumber: number;
  gameStartTime: number;
  /**
   * Epoch ms at which the server will force this turn to end, or absent when the
   * current player is AI-controlled (no countdown applies).
   */
  turnDeadline?: number;
  /** Server clock at send time, so the client can correct its own skew. */
  serverTime?: number;
}

export interface MyHandUpdatePayload {
  myHand: CardData[];
  drewFinishingCard: boolean;
  version: number;
}

/**
 * The turn clock was restarted (or cleared).
 *
 * Sent whenever the current player takes any action that does not itself
 * broadcast state — reordering the hand, sending chat, a rejected move — so the
 * countdown a player sees matches the deadline the server will enforce.
 */
export interface TurnDeadlinePayload {
  /** Epoch ms, or null when the current turn has no timer. */
  turnDeadline: number | null;
  /** Server clock at send time, so the client can correct its own skew. */
  serverTime: number;
}

/**
 * Atomic snapshot for a player: the public state and their own private hand,
 * built from the same server tick so they can never disagree.
 *
 * Replaces the previous "broadcast full state, then broadcast the hand, then
 * have the client ask again on rejoin" sequence.
 */
export interface GameSyncPayload {
  state: GameStateUpdate;
  hand: MyHandUpdatePayload;
}

/**
 * Partial public-state patch emitted for intermediate steps of a turn (draw,
 * lay melds, add to meld, AI sub-steps). It is applied on top of the client's
 * last full GAME_STATE_UPDATE; a full update is always emitted when the turn
 * ends.
 */
export interface GameStateDelta {
  version: number;
  currentPlayerId: string;
  phase: GamePhase;
  drawPileSize: number;
  discardPileTop: CardData | null;
  discardCardDrawnId: string | null;
  jokerDiscardPending: boolean;
  /**
   * Public state of every player this patch changed, the actor first.
   *
   * An add-to-meld changes two entries: the actor (its hand size) and the meld
   * owner (its melds). Omitting the owner left the client validating the next
   * add against a meld without the card that was just attached.
   */
  changedPlayers: PlayerState[];
  /** See {@link GameStateUpdate.turnDeadline}. */
  turnDeadline?: number;
  /** See {@link GameStateUpdate.serverTime}. */
  serverTime?: number;
}

/**
 * Player state as seen by other players (no hand details)
 */
export interface PlayerState {
  id: string;
  name: string;
  handSize: number;
  hasOpened: boolean;
  melds: CardData[][];
  isCurrentPlayer: boolean;
  isConnected: boolean;
  score: number;
  predictionStreak: number; // 0–3+ (always visible)
  avatarUrl?: string;
}

export interface RoomState {
  id: string;
  hostId: string;
  maxPlayers: number;
  isPrivate: boolean;
  hasStarted: boolean;
  createdAt: number;
  players: Array<{
    id: string;
    name: string;
    isHost: boolean;
    isConnected: boolean;
    isBot: boolean;
    botDifficulty?: string;
    avatarUrl?: string;
  }>;
}

/** Broadcast when a player joins an existing room. */
export interface PlayerJoinedData {
  playerId: string;
  playerName: string;
}

/**
 * Broadcast when a player leaves a room. `disconnected` distinguishes a
 * temporary drop (seat held for reconnect) from a permanent departure.
 */
export interface PlayerLeftData {
  playerId: string;
  playerName?: string;
  disconnected?: boolean;
}

/** Broadcast when a disconnected player's seat is reattached. */
export interface PlayerReconnectedData {
  playerId: string;
  playerName?: string;
}

/** A room as listed by the public-rooms browser (RoomManager.getPublicRooms). */
export interface RoomListEntry {
  id: string;
  hostName: string;
  playerCount: number;
  maxPlayers: number;
  hasStarted: boolean;
  createdAt: number;
}

/** Payload of MELD_PHASE_SKIPPED: the player who skipped the meld phase. */
export interface MeldPhaseSkippedData {
  playerId: string;
}

/** Payload of UNDO_CONFIRMED: which special draw was rolled back. */
export interface UndoConfirmedData {
  type: "FINISHING_CARD" | "DRAW_FROM_DISCARD";
}

/** One completed round's standings, as kept in the server's game stats. */
export interface RoundResult {
  round: number;
  winnerId: string;
  winnerName: string;
  scores: Array<{
    playerId: string;
    playerName: string;
    score: number;
  }>;
}

export interface GameOverData {
  winner: {
    id: string;
    name: string;
    score: number;
  };
  finalScores: Array<{
    playerId: string;
    playerName: string;
    /** Cumulative score (lower is better in Remi). */
    finalScore: number;
    deadwood: number;
  }>;
  roundResults: RoundResult[];
  totalRounds: number;
  gameLength: number; // in seconds
  totalTurns: number;
}

/**
 * End-of-game payload handed to the game scene's `showFinalResults`. Multiplayer
 * carries a server-computed score array; single-player carries a local Map.
 */
export type FinalResults =
  | {
      winner: number;
      totalScores: Map<number | string, number>;
      roundResults?: RoundResult[];
    }
  | {
      winner: { id: string; name: string; score: number };
      totalScores: GameOverData["finalScores"];
      roundResults?: RoundResult[];
    };

export interface ErrorResponse {
  code: string;
  message: string;
  details?: unknown;
}

export interface InfoMessage {
  type: "info" | "warning" | "success";
  message: string;
  duration?: number; // milliseconds to display
}

// =============================================================================
// CHAT & SOCIAL
// =============================================================================

export interface ChatMessage {
  playerId: string;
  playerName: string;
  message: string;
  timestamp: number;
}

export interface PredictionRevealData {
  predictors: Array<{ playerId: string; playerName: string }>;
}

export interface VoiceClipRequest {
  clipId: string;
  durationMs: number;
}

export interface VoiceClipBroadcastData {
  from: string;
  clipId: string;
  durationMs: number;
}

// =============================================================================
// EVENT -> ARGUMENT MAP
// =============================================================================

/**
 * Server -> client socket events and the argument tuple each carries. This is
 * the single contract both the server's emitters and the client's listeners
 * are typed against; events with no payload map to the empty tuple.
 */
export interface ServerToClientEvents {
  [SocketEvent.ROOM_CREATED]: [data: CreateRoomResponse];
  [SocketEvent.ROOM_JOINED]: [data: JoinRoomResponse];
  [SocketEvent.ROOM_UPDATED]: [state: RoomState];
  [SocketEvent.PLAYER_JOINED]: [data: PlayerJoinedData];
  [SocketEvent.PLAYER_LEFT]: [data: PlayerLeftData];
  [SocketEvent.PLAYER_RECONNECTED]: [data: PlayerReconnectedData];
  [SocketEvent.GAME_STARTED]: [];
  [SocketEvent.ROOM_LIST]: [rooms: RoomListEntry[]];
  [SocketEvent.PREDICTION_REVEAL]: [data: PredictionRevealData];
  [SocketEvent.GAME_STATE_UPDATE]: [state: GameStateUpdate];
  [SocketEvent.MY_HAND_UPDATE]: [payload: MyHandUpdatePayload];
  [SocketEvent.GAME_STATE_DELTA]: [delta: GameStateDelta];
  [SocketEvent.GAME_SYNC]: [payload: GameSyncPayload];
  [SocketEvent.TURN_DEADLINE]: [payload: TurnDeadlinePayload];
  [SocketEvent.ROUND_STARTED]: [data: RoundStartedData];
  [SocketEvent.ROUND_ENDED]: [data: RoundEndedData];
  [SocketEvent.MELD_PHASE_SKIPPED]: [data: MeldPhaseSkippedData];
  [SocketEvent.UNDO_CONFIRMED]: [data: UndoConfirmedData];
  [SocketEvent.GAME_OVER]: [data: GameOverData];
  [SocketEvent.CHAT_MESSAGE]: [message: ChatMessage];
  [SocketEvent.VOICE_CLIP]: [data: VoiceClipBroadcastData, buffer: ArrayBuffer];
  [SocketEvent.ERROR]: [error: ErrorResponse];
}
