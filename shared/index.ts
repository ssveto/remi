export type { Suit, CardData } from "./types/card-data.types";
export {
  isJoker,
  getCardPoints,
  pointsForValue,
  cardsToCardData,
} from "./types/card-data.types";

export { GamePhase } from "./types/game-state.types";
export type { MeldValidationResult } from "./types/game-state.types";

export type { PlayerScoreEntry } from "./types/player.types";

export { SocketEvent } from "./types/socket-events";
export type {
  CreateRoomRequest,
  JoinRoomRequest,
  LeaveRoomRequest,
  LeaveRoomResponse,
  DrawCardRequest,
  DrawFromDiscardRequest,
  TakeFinishingCardRequest,
  DiscardCardRequest,
  LayMeldsRequest,
  SkipMeldRequest,
  AddToMeldRequest,
  ReorderHandRequest,
  ChatMessageRequest,
  CreateRoomResponse,
  JoinRoomResponse,
  GameStateUpdate,
  PlayerState,
  GameOverData,
  FinalResults,
  RoundResult,
  PlayerJoinedData,
  PlayerLeftData,
  PlayerReconnectedData,
  RoomListEntry,
  MeldPhaseSkippedData,
  UndoConfirmedData,
  ServerToClientEvents,
  ErrorResponse,
  InfoMessage,
  ChatMessage,
  RoomState,
  VoiceClipBroadcastData,
  VoiceClipRequest,
  MyHandUpdatePayload,
  GameStateDelta,
  ResyncRequest,
  PredictWinRequest,
  PredictionRevealData,
} from "./types/socket-events";

// Scoring
export * from "./scoring/round-scoring";

// Validation
export * from "./validation/meld-validator";
export {
  MoveValidator,
  type MoveValidationResult,
  type ValidatableGameState,
  type ValidatablePlayer,
} from "./validation/move-validator";
export { ValidationBridge } from "./validation/validation-bridge";

// Transport (protocol revision + compact wire encoding)
export {
  PROTOCOL_VERSION,
  PROTOCOL_MISMATCH_PREFIX,
} from "./transport/protocol";
export {
  WIRE_FORMAT,
  encodeGameState,
  encodeGameStateDelta,
  decodeGameState,
  decodeGameStateDelta,
  isEncodedGameState,
  isEncodedGameStateDelta,
  type EncodedGameState,
  type EncodedGameStateDelta,
  type EncodedGameSyncPayload,
  type EncodedServerToClientEvents,
  cardsInState,
  type EncodedPlayer,
  type EncodeOptions,
  type DecodeOptions,
  type DecodedPayload,
} from "./transport/wire";

// Constants
export { GAME_CONFIG, getNumDecks } from "./constants/game-config";
export {
  ErrorCode,
  ERROR_MESSAGES,
  createError,
  type GameError,
} from "./constants/error-codes";
export {
  VOICE_CLIP_MAX_SECONDS,
  VOICE_CLIP_BYTES_PER_SECOND,
  VOICE_CLIP_MAX_BYTES,
  isWithinVoiceClipLimit,
} from "./voice-clip";

// AI exports
export { Card } from "./AI/card";
export { Deck } from "./AI/deck";
export { Remi } from "./AI/remi";
export type { NewGameOptions } from "./AI/remi";
export type { IRemiGame } from "./AI/interfaceRemi";
export {
  AIPlayer,
  AIDifficulty,
  randomnessForDifficulty,
} from "./AI/ai-player";
export { GameEventType, GameEventEmitter } from "./AI/game-event";
export type { AnyGameEvent } from "./AI/game-event";
