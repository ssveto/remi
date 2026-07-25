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
export {
  GamePhase,
  type MeldValidationResult,
} from "./game-state.types";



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
  GET_GAME_STATE: "getGameState",
  MELD_PHASE_SKIPPED: "meldPhaseSkipped",
  CARD_ADDED_TO_MELD: "cardAddedToMeld",
  GAME_OVER: "gameOver",

  PREDICT_WIN: "predictWin",
  PREDICTION_REVEAL: "predictionReveal",

  // Chat & Social
  CHAT_MESSAGE: "chatMessage",
  EMOTE: "emote",

  // Voice / Push-to-Talk
    VOICE_JOIN: "voiceJoin",
    VOICE_LEAVE: "voiceLeave",
    VOICE_OFFER: "voiceOffer",
    VOICE_ANSWER: "voiceAnswer",
    VOICE_ICE_CANDIDATE: "voiceIceCandidate",
    VOICE_PEER_JOINED: "voicePeerJoined",
    VOICE_PEER_LEFT: "voicePeerLeft",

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

export interface GameOverData {
  winner: {
    id: string;
    name: string;
    score: number;
  };
  finalScores: Array<{
    playerId: string;
    playerName: string;
    score: number;
    deadwood: number;
  }>;
  gameLength: number; // in seconds
  totalTurns: number;
}

export interface ErrorResponse {
  code: string;
  message: string;
  details?: any;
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

// =============================================================================
// VOICE / WEBRTC SIGNALING
// =============================================================================

export interface VoiceJoinRequest {
  roomId: string;
}

export interface VoiceLeaveRequest {
  roomId: string;
}

export interface VoiceOfferRequest {
  to: string;
  sdp: string;
  roomId: string;
}

export interface VoiceAnswerRequest {
  to: string;
  sdp: string;
  roomId: string;
}

export interface VoiceIceCandidateRequest {
  to: string;
  candidate: any;
  roomId: string;
}

export interface VoicePeerJoinedData {
  peerId: string;
}

export interface VoicePeerLeftData {
  peerId: string;
}

export interface VoiceOfferData {
  from: string;
  sdp: string;
}

export interface VoiceAnswerData {
  from: string;
  sdp: string;
}

export interface VoiceIceCandidateData {
  from: string;
  candidate: any;
}
