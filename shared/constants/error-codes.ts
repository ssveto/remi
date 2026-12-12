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
  [ErrorCode.CONNECTION_FAILED]: "Nije uspjelo povezivanje sa serverom",
  [ErrorCode.CONNECTION_TIMEOUT]: "Veza je istekla",
  [ErrorCode.ALREADY_CONNECTED]: "Već si povezan sa serverom",
  [ErrorCode.NOT_CONNECTED]: "Nisi povezan sa serverom",
  [ErrorCode.RECONNECT_FAILED]: "Ponovno povezivanje nije uspjelo",
  [ErrorCode.PROTOCOL_MISMATCH]:
    "Stranica je zastarjela. Osvježi je da nastaviš.",
  [ErrorCode.ACK_TIMEOUT]: "Server nije potvrdio potez. Pokušavam ponovo…",

  // Authentication
  [ErrorCode.INVALID_SESSION]: "Nevažeća sesija",
  [ErrorCode.SESSION_EXPIRED]: "Sesija je istekla",
  [ErrorCode.UNAUTHORIZED]: "Nemaš pristup",

  // Room
  [ErrorCode.ROOM_NOT_FOUND]: "Soba nije pronađena",
  [ErrorCode.ROOM_FULL]: "Soba je puna",
  [ErrorCode.ROOM_CLOSED]: "Soba je zatvorena",
  [ErrorCode.ALREADY_IN_ROOM]: "Već si u sobi",
  [ErrorCode.NOT_IN_ROOM]: "Nisi u sobi",
  [ErrorCode.INVALID_ROOM_CODE]: "Nevažeći kod sobe",
  [ErrorCode.ROOM_LIMIT_REACHED]: "Server je pun — pokušaj kasnije",
  [ErrorCode.WRONG_PASSWORD]: "Pogrešna lozinka",
  [ErrorCode.GAME_ALREADY_STARTED]: "Igra je već počela",
  [ErrorCode.NOT_HOST]: "Samo domaćin može ovo uraditi",
  [ErrorCode.TOO_FEW_PLAYERS]: "Nema dovoljno igrača za početak",
  [ErrorCode.TOO_MANY_PLAYERS]: "Previše igrača",

  // Player
  [ErrorCode.PLAYER_NOT_FOUND]: "Igrač nije pronađen",
  [ErrorCode.PLAYER_DISCONNECTED]: "Igrač je prekinuo vezu",
  [ErrorCode.PLAYER_TIMEOUT]: "Igraču je istekao potez",
  [ErrorCode.INVALID_PLAYER_NAME]: "Nevažeće ime igrača",
  [ErrorCode.DUPLICATE_PLAYER_NAME]: "Ime igrača je već zauzeto",

  // Turn
  [ErrorCode.NOT_YOUR_TURN]: "Nije tvoj red",
  [ErrorCode.WRONG_PHASE]: "Ova radnja nije dozvoljena u ovoj fazi",
  [ErrorCode.TURN_TIMEOUT]: "Potez je istekao",
  [ErrorCode.ACTION_NOT_ALLOWED]: "Radnja nije dozvoljena",
  [ErrorCode.INVALID_MOVE]: "Potez nije dozvoljen",

  // Cards
  [ErrorCode.CARD_NOT_FOUND]: "Karta nije pronađena",
  [ErrorCode.CARD_NOT_IN_HAND]: "Karta nije u tvojoj ruci",
  [ErrorCode.CARD_ALREADY_PLAYED]: "Karta je već odigrana",
  [ErrorCode.INVALID_CARD]: "Nevažeća karta",
  [ErrorCode.HAND_FULL]: "Ruka je puna",
  [ErrorCode.HAND_EMPTY]: "Ruka je prazna",
  [ErrorCode.MISSING_HAND_DATA]: "Nema ruke",

  // Deck
  [ErrorCode.EMPTY_DECK]: "Špil je prazan",
  [ErrorCode.EMPTY_DISCARD]: "Gomila za otpad je prazna",
  [ErrorCode.NO_FINISHING_CARD]: "Remi karta nije dostupna",
  [ErrorCode.FINISHING_CARD_TAKEN]: "Remi karta je već uzeta",
  [ErrorCode.CANNOT_DISCARD_DRAWN_CARD]:
    "Ne možeš izbaciti kartu koju si upravo uzeo sa otpada",

  // Melds
  [ErrorCode.INVALID_MELD]: "Nevažeći meld — mora biti ispravan set ili niz",
  [ErrorCode.INSUFFICIENT_POINTS]: "Nedovoljno poena za otvaranje",
  [ErrorCode.NOT_OPENED]: "Moraš se otvoriti prije ove radnje",
  [ErrorCode.ALREADY_OPENED]: "Ova radnja nije dozvoljena nakon otvaranja",
  [ErrorCode.DUPLICATE_CARDS]: "Ne možeš koristiti istu kartu u više meldova",
  [ErrorCode.MELD_NOT_FOUND]: "Meld nije pronađen",
  [ErrorCode.INVALID_ADDITION]: "Karta se ne može dodati u ovaj meld",
  [ErrorCode.CARDS_REMAINING]: "Moraš odložiti sve karte da završiš igru",
  [ErrorCode.MELD_TOO_SMALL]: "Meld mora imati barem 3 karte",
  [ErrorCode.MELD_TOO_LARGE]: "Nevažeća veličina melda",
  [ErrorCode.JOKER_LAST_CARD]: "Džoker ne može biti tvoja posljednja karta.",
  [ErrorCode.MUST_KEEP_CARD]:
    "Moraš zadržati kartu za izbacivanje — otvori se prije nego završiš igru.",

  // Validation
  [ErrorCode.VALIDATION_FAILED]: "Provjera nije uspjela",
  [ErrorCode.INVALID_INPUT]: "Nevažeći unos",
  [ErrorCode.MISSING_REQUIRED_FIELD]: "Nedostaje obavezno polje",
  [ErrorCode.INVALID_FORMAT]: "Nevažeći format",

  // Game state
  [ErrorCode.GAME_NOT_STARTED]: "Igra nije počela",
  [ErrorCode.GAME_ALREADY_ENDED]: "Igra je već završena",
  [ErrorCode.INVALID_GAME_STATE]: "Nevažeće stanje igre",
  [ErrorCode.STATE_SYNC_FAILED]: "Sinhronizacija stanja igre nije uspjela",

  // Server
  [ErrorCode.INTERNAL_SERVER_ERROR]: "Interna greška servera",
  [ErrorCode.SERVICE_UNAVAILABLE]: "Usluga privremeno nije dostupna",
  [ErrorCode.RATE_LIMIT_EXCEEDED]: "Previše zahtjeva — uspori malo",
  [ErrorCode.MAINTENANCE_MODE]: "Server je u održavanju",

  // Other
  [ErrorCode.UNKNOWN_ERROR]: "Došlo je do nepoznate greške",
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
