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
  RECONNECT: "reconnect",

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
  PUBLIC_ROOMS: "publicRooms",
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
  GET_GAME_STATE: "getGameState",
  MELD_PHASE_SKIPPED: "meldPhaseSkipped",
  CARD_ADDED_TO_MELD: "cardAddedToMeld",
  GAME_OVER: "gameOver",

  PREDICT_WIN: "predictWin",
  PREDICTION_REVEAL: "predictionReveal",

  // Chat & Social
  CHAT_MESSAGE: "chatMessage",
  EMOTE: "emote",

  // Voice clips
  VOICE_CLIP: "voiceClip",

  // Errors & Info
  ERROR: "error",
  INFO: "info",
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

export interface StartNewRoundRequest {
  roomId: string;
}

export interface DrawCardRequest {
  roomId: string;
}

export interface DrawFromDiscardRequest {
  roomId: string;
}

export interface TakeFinishingCardRequest {
  roomId: string;
  playerId: string;
}

export interface DiscardCardRequest {
  roomId: string;
  cardId: string;
}

export interface LayMeldsRequest {
  roomId: string;
  melds: string[][]; // Array of arrays of card IDs
}

export interface SkipMeldRequest {
  roomId: string;
  playerId: string;
}

export interface AddToMeldRequest {
  roomId: string;
  playerId: string;
  cardId: string;
  meldOwner: string; // Player ID who owns the meld (multiplayer uses IDs)
  meldIndex: number; // Which meld of that player (0-indexed)
}

export interface ReorderHandRequest {
  roomId: string;
  fromIndex: number;
  toIndex: number;
}

export interface ChatMessageRequest {
  roomId: string;
  message: string;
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
  version?: number;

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
}

export interface MyHandUpdatePayload {
  myHand: CardData[];
  drewFinishingCard: boolean;
  version: number;
}

/**
 * Partial public-state patch emitted for intermediate steps of a single player's
 * turn (currently only AI turns). It is applied on top of the client's last full
 * GAME_STATE_UPDATE; a full update is always emitted when the turn ends.
 */
export interface GameStateDelta {
  version: number;
  currentPlayerId: string;
  phase: GamePhase;
  drawPileSize: number;
  discardPileTop: CardData | null;
  discardCardDrawnId: string | null;
  jokerDiscardPending: boolean;
  /** Public state of the player whose action produced this delta. */
  changedPlayer: PlayerState;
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

/** Payload of CARD_ADDED_TO_MELD: a single card added to an existing meld. */
export interface CardAddedToMeldData {
  playerId: string;
  cardId: string;
  meldOwner: string;
  meldIndex: number;
  replacedJoker?: CardData;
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

export const EmoteType = {
  NICE: "nice",
  OOPS: "oops",
  THINKING: "thinking",
  GG: "gg",
} as const;

export type EmoteType = (typeof EmoteType)[keyof typeof EmoteType];

export interface Emote {
  playerId: string;
  playerName: string;
  emoteType: EmoteType;
  timestamp: number;
}

export interface PredictWinRequest {
  roomId: string;
}

export interface PredictionRevealData {
  predictors: Array<{ playerId: string; playerName: string }>;
}

export interface VoiceClipRequest {
  roomId: string;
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
  [SocketEvent.ROUND_STARTED]: [data: RoundStartedData];
  [SocketEvent.ROUND_ENDED]: [data: RoundEndedData];
  [SocketEvent.MELD_PHASE_SKIPPED]: [data: MeldPhaseSkippedData];
  [SocketEvent.CARD_ADDED_TO_MELD]: [data: CardAddedToMeldData];
  [SocketEvent.UNDO_CONFIRMED]: [data: UndoConfirmedData];
  [SocketEvent.GAME_OVER]: [data: GameOverData];
  [SocketEvent.CHAT_MESSAGE]: [message: ChatMessage];
  [SocketEvent.VOICE_CLIP]: [data: VoiceClipBroadcastData, buffer: ArrayBuffer];
  [SocketEvent.ERROR]: [error: ErrorResponse];
  [SocketEvent.INFO]: [info: InfoMessage];
}
