// shared/constants/error-codes.ts

/**
 * Standardized error codes for the game
 * Used by both client and server for consistent error handling
 */

export enum ErrorCode {
  // ========================================================================
  // CONNECTION ERRORS (1xxx)
  // ========================================================================
  CONNECTION_FAILED = "CONNECTION_FAILED",
  CONNECTION_TIMEOUT = "CONNECTION_TIMEOUT",
  ALREADY_CONNECTED = "ALREADY_CONNECTED",
  NOT_CONNECTED = "NOT_CONNECTED",
  RECONNECT_FAILED = "RECONNECT_FAILED",
  /** Client and server were built against different protocol revisions. */
  PROTOCOL_MISMATCH = "PROTOCOL_MISMATCH",
  /** A gameplay action was not acknowledged before its deadline. */
  ACK_TIMEOUT = "ACK_TIMEOUT",

  // ========================================================================
  // AUTHENTICATION ERRORS (2xxx)
  // ========================================================================
  INVALID_SESSION = "INVALID_SESSION",
  SESSION_EXPIRED = "SESSION_EXPIRED",
  UNAUTHORIZED = "UNAUTHORIZED",

  // ========================================================================
  // ROOM ERRORS (3xxx)
  // ========================================================================
  ROOM_NOT_FOUND = "ROOM_NOT_FOUND",
  ROOM_FULL = "ROOM_FULL",
  ROOM_CLOSED = "ROOM_CLOSED",
  ALREADY_IN_ROOM = "ALREADY_IN_ROOM",
  NOT_IN_ROOM = "NOT_IN_ROOM",
  INVALID_ROOM_CODE = "INVALID_ROOM_CODE",
  ROOM_LIMIT_REACHED = "ROOM_LIMIT_REACHED",
  WRONG_PASSWORD = "WRONG_PASSWORD",
  GAME_ALREADY_STARTED = "GAME_ALREADY_STARTED",
  NOT_HOST = "NOT_HOST",
  TOO_FEW_PLAYERS = "TOO_FEW_PLAYERS",
  TOO_MANY_PLAYERS = "TOO_MANY_PLAYERS",

  // ========================================================================
  // PLAYER ERRORS (4xxx)
  // ========================================================================
  PLAYER_NOT_FOUND = "PLAYER_NOT_FOUND",
  PLAYER_DISCONNECTED = "PLAYER_DISCONNECTED",
  PLAYER_TIMEOUT = "PLAYER_TIMEOUT",
  INVALID_PLAYER_NAME = "INVALID_PLAYER_NAME",
  DUPLICATE_PLAYER_NAME = "DUPLICATE_PLAYER_NAME",

  // ========================================================================
  // TURN ERRORS (5xxx)
  // ========================================================================
  NOT_YOUR_TURN = "NOT_YOUR_TURN",
  WRONG_PHASE = "WRONG_PHASE",
  TURN_TIMEOUT = "TURN_TIMEOUT",
  ACTION_NOT_ALLOWED = "ACTION_NOT_ALLOWED",
  INVALID_MOVE = "INVALID_MOVE",

  // ========================================================================
  // CARD ERRORS (6xxx)
  // ========================================================================
  CARD_NOT_FOUND = "CARD_NOT_FOUND",
  CARD_NOT_IN_HAND = "CARD_NOT_IN_HAND",
  CARD_ALREADY_PLAYED = "CARD_ALREADY_PLAYED",
  INVALID_CARD = "INVALID_CARD",
  HAND_FULL = "HAND_FULL",
  HAND_EMPTY = "HAND_EMPTY",
  MISSING_HAND_DATA = "MISSING_HAND_DATA",

  // ========================================================================
  // DECK ERRORS (7xxx)
  // ========================================================================
  EMPTY_DECK = "EMPTY_DECK",
  EMPTY_DISCARD = "EMPTY_DISCARD",
  NO_FINISHING_CARD = "NO_FINISHING_CARD",
  FINISHING_CARD_TAKEN = "FINISHING_CARD_TAKEN",

  // ========================================================================
  // MELD ERRORS (8xxx)
  // ========================================================================
  INVALID_MELD = "INVALID_MELD",
  INSUFFICIENT_POINTS = "INSUFFICIENT_POINTS",
  NOT_OPENED = "NOT_OPENED",
  ALREADY_OPENED = "ALREADY_OPENED",
  DUPLICATE_CARDS = "DUPLICATE_CARDS",
  MELD_NOT_FOUND = "MELD_NOT_FOUND",
  INVALID_ADDITION = "INVALID_ADDITION",
  CARDS_REMAINING = "CARDS_REMAINING",
  MELD_TOO_SMALL = "MELD_TOO_SMALL",
  MELD_TOO_LARGE = "MELD_TOO_LARGE",
  CANNOT_DISCARD_DRAWN_CARD = "CANNOT_DISCARD_DRAWN_CARD",
  JOKER_LAST_CARD = "JOKER_LAST_CARD",
  /** An unopened player tried to shed their last card. */
  MUST_KEEP_CARD = "MUST_KEEP_CARD",

  // ========================================================================
  // VALIDATION ERRORS (9xxx)
  // ========================================================================
  VALIDATION_FAILED = "VALIDATION_FAILED",
  INVALID_INPUT = "INVALID_INPUT",
  MISSING_REQUIRED_FIELD = "MISSING_REQUIRED_FIELD",
  INVALID_FORMAT = "INVALID_FORMAT",

  // ========================================================================
  // GAME STATE ERRORS (10xxx)
  // ========================================================================
  GAME_NOT_STARTED = "GAME_NOT_STARTED",
  GAME_ALREADY_ENDED = "GAME_ALREADY_ENDED",
  INVALID_GAME_STATE = "INVALID_GAME_STATE",
  STATE_SYNC_FAILED = "STATE_SYNC_FAILED",

  // ========================================================================
  // SERVER ERRORS (11xxx)
  // ========================================================================
  INTERNAL_SERVER_ERROR = "INTERNAL_SERVER_ERROR",
  SERVICE_UNAVAILABLE = "SERVICE_UNAVAILABLE",
  RATE_LIMIT_EXCEEDED = "RATE_LIMIT_EXCEEDED",
  MAINTENANCE_MODE = "MAINTENANCE_MODE",

  // ========================================================================
  // UNKNOWN/OTHER (99xxx)
  // ========================================================================
  UNKNOWN_ERROR = "UNKNOWN_ERROR",
}

/**
 * Human-readable error messages
 */
export const ERROR_MESSAGES: Record<ErrorCode, string> = {
  // Connection
  [ErrorCode.CONNECTION_FAILED]: "Failed to connect to server",
  [ErrorCode.CONNECTION_TIMEOUT]: "Connection timed out",
  [ErrorCode.ALREADY_CONNECTED]: "Already connected to server",
  [ErrorCode.NOT_CONNECTED]: "Not connected to server",
  [ErrorCode.RECONNECT_FAILED]: "Failed to reconnect",
  [ErrorCode.PROTOCOL_MISMATCH]:
    "This page is out of date. Reload to continue.",
  [ErrorCode.ACK_TIMEOUT]: "The server did not confirm the move. Retrying…",

  // Authentication
  [ErrorCode.INVALID_SESSION]: "Invalid session",
  [ErrorCode.SESSION_EXPIRED]: "Session expired",
  [ErrorCode.UNAUTHORIZED]: "Unauthorized",

  // Room
  [ErrorCode.ROOM_NOT_FOUND]: "Room not found",
  [ErrorCode.ROOM_FULL]: "Room is full",
  [ErrorCode.ROOM_CLOSED]: "Room has been closed",
  [ErrorCode.ALREADY_IN_ROOM]: "Already in a room",
  [ErrorCode.NOT_IN_ROOM]: "Not in a room",
  [ErrorCode.INVALID_ROOM_CODE]: "Invalid room code",
  [ErrorCode.ROOM_LIMIT_REACHED]: "Server is full — try again later",
  [ErrorCode.WRONG_PASSWORD]: "Incorrect password",
  [ErrorCode.GAME_ALREADY_STARTED]: "Game has already started",
  [ErrorCode.NOT_HOST]: "Only the host can perform this action",
  [ErrorCode.TOO_FEW_PLAYERS]: "Not enough players to start",
  [ErrorCode.TOO_MANY_PLAYERS]: "Too many players",

  // Player
  [ErrorCode.PLAYER_NOT_FOUND]: "Player not found",
  [ErrorCode.PLAYER_DISCONNECTED]: "Player disconnected",
  [ErrorCode.PLAYER_TIMEOUT]: "Player timed out",
  [ErrorCode.INVALID_PLAYER_NAME]: "Invalid player name",
  [ErrorCode.DUPLICATE_PLAYER_NAME]: "Player name already taken",

  // Turn
  [ErrorCode.NOT_YOUR_TURN]: "It's not your turn",
  [ErrorCode.WRONG_PHASE]: "Cannot perform this action in current phase",
  [ErrorCode.TURN_TIMEOUT]: "Turn timed out",
  [ErrorCode.ACTION_NOT_ALLOWED]: "Action not allowed",
  [ErrorCode.INVALID_MOVE]: "Move not allowed",

  // Cards
  [ErrorCode.CARD_NOT_FOUND]: "Card not found",
  [ErrorCode.CARD_NOT_IN_HAND]: "Card is not in your hand",
  [ErrorCode.CARD_ALREADY_PLAYED]: "Card has already been played",
  [ErrorCode.INVALID_CARD]: "Invalid card",
  [ErrorCode.HAND_FULL]: "Hand is full",
  [ErrorCode.HAND_EMPTY]: "Hand is empty",
  [ErrorCode.MISSING_HAND_DATA]: "No hand",

  // Deck
  [ErrorCode.EMPTY_DECK]: "Draw pile is empty",
  [ErrorCode.EMPTY_DISCARD]: "Discard pile is empty",
  [ErrorCode.NO_FINISHING_CARD]: "Finishing card not available",
  [ErrorCode.FINISHING_CARD_TAKEN]: "Finishing card has already been taken",
  [ErrorCode.CANNOT_DISCARD_DRAWN_CARD]:
    "Cannot discard the card just drawn from the discard pile",

  // Melds
  [ErrorCode.INVALID_MELD]: "Invalid meld - must be a valid set or run",
  [ErrorCode.INSUFFICIENT_POINTS]: "Insufficient points to open",
  [ErrorCode.NOT_OPENED]: "Must open before performing this action",
  [ErrorCode.ALREADY_OPENED]: "Cannot perform this action after opening",
  [ErrorCode.DUPLICATE_CARDS]: "Cannot use the same card in multiple melds",
  [ErrorCode.MELD_NOT_FOUND]: "Meld not found",
  [ErrorCode.INVALID_ADDITION]: "Card cannot be added to this meld",
  [ErrorCode.CARDS_REMAINING]: "Must lay down all cards to go out",
  [ErrorCode.MELD_TOO_SMALL]: "Meld must have at least 3 cards",
  [ErrorCode.MELD_TOO_LARGE]: "Invalid meld size",
  [ErrorCode.JOKER_LAST_CARD]: "A joker can't be your last card.",
  [ErrorCode.MUST_KEEP_CARD]:
    "You must keep a card to discard — open before you can go out.",

  // Validation
  [ErrorCode.VALIDATION_FAILED]: "Validation failed",
  [ErrorCode.INVALID_INPUT]: "Invalid input",
  [ErrorCode.MISSING_REQUIRED_FIELD]: "Missing required field",
  [ErrorCode.INVALID_FORMAT]: "Invalid format",

  // Game state
  [ErrorCode.GAME_NOT_STARTED]: "Game has not started",
  [ErrorCode.GAME_ALREADY_ENDED]: "Game has already ended",
  [ErrorCode.INVALID_GAME_STATE]: "Invalid game state",
  [ErrorCode.STATE_SYNC_FAILED]: "Failed to sync game state",

  // Server
  [ErrorCode.INTERNAL_SERVER_ERROR]: "Internal server error",
  [ErrorCode.SERVICE_UNAVAILABLE]: "Service temporarily unavailable",
  [ErrorCode.RATE_LIMIT_EXCEEDED]: "Too many requests - please slow down",
  [ErrorCode.MAINTENANCE_MODE]: "Server is under maintenance",

  // Other
  [ErrorCode.UNKNOWN_ERROR]: "An unknown error occurred",
};

/**
 * Helper to create a standardized error object
 */
export interface GameError {
  code: ErrorCode;
  message: string;
  details?: unknown;
  timestamp: number;
}

export function createError(
  code: ErrorCode,
  customMessage?: string,
  details?: unknown,
): GameError {
  return {
    code,
    message: customMessage || ERROR_MESSAGES[code],
    details,
    timestamp: Date.now(),
  };
}
