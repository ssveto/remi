// shared/constants/game-config.ts

/**
 * Core game configuration constants
 * These define the rules of Remi
 */

export const GAME_CONFIG = {
  // Player limits
  MIN_PLAYERS: 2,
  MAX_PLAYERS: 10,
  MAX_ROUNDS: 15,

  // Hand configuration
  INITIAL_HAND_SIZE: 14,
  STARTING_PLAYER_HAND_SIZE: 15,
  MAX_HAND_SIZE: 15,

  // Deck configuration
  NUM_DECKS: 4,
  CARDS_PER_DECK: 54, // Including 2 jokers

  // Meld requirements
  OPENING_REQUIREMENT: 51, // Points needed to open
  MIN_MELD_SIZE: 3, // Minimum cards in a meld
  MAX_SET_SIZE: 4, // Maximum cards in a set (4 suits)

  // Scoring
  ACE_VALUE: 10,
  FACE_CARD_VALUE: 10, // J, Q, K
  JOKER_VALUE: 25,

  // Game timing
  TURN_TIMEOUT: 60000, // 60 seconds per turn
  GAME_TIMEOUT: 3600000, // 1 hour max game length
  INACTIVITY_TIMEOUT: 300000, // 5 minutes of inactivity

  // Room settings
  ROOM_CODE_LENGTH: 6,
  ROOM_CLEANUP_INTERVAL: 60000, // Clean up old rooms every minute
  INACTIVE_ROOM_TIMEOUT: 1800000, // 30 minutes

  // Player names & chat
  PLAYER_NAME_MIN_LENGTH: 2,
  PLAYER_NAME_MAX_LENGTH: 30,
  CHAT_MESSAGE_MAX_LENGTH: 500,

  // Reconnection
  RECONNECT_TIMEOUT: 30000, // 30 seconds to reconnect
  MAX_RECONNECT_ATTEMPTS: 5,
} as const;

export function getNumDecks(playerCount: number): number {
  if (playerCount < 5) return 2;
  if (playerCount <= 8) return 3;
  return 4;
}

export const QUALIFIED_MATCH_MIN_HUMANS = 2; // player + at least 1 other human
export const ELO = {
  STARTING: 1000,
  K_BASE: 32,
  REFERENCE_ROUNDS: 8,
  MAX_ROUNDS_CAP: 15,
  BOT_RATING: 1000,
  UNRATED_RATING: 1000,
} as const;
