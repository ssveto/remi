// shared/validation/move-validator.ts
import { GamePhase } from "../types/game-state.types";
import { MeldValidator } from "./meld-validator";
import { isJoker, type CardData } from "../types/card-data.types"; // For validation
import { ErrorCode, ERROR_MESSAGES } from "../constants/error-codes";
import { GAME_CONFIG } from "../constants/game-config";

/**
 * Result of a move validation check
 */
export interface MoveValidationResult {
  valid: boolean;
  error?: string;
  errorCode?: string;
}

/**
 * Common interface for validation - works with both GameState and GameStateUpdate
 * This allows validators to work on both server (GameState) and client (GameStateUpdate)
 */
export interface ValidatableGameState {
  currentPlayerId: string;
  phase: string; // GamePhase as string for compatibility
  players: ValidatablePlayer[];
  drawPileSize: number;
  discardPileTop: CardData | null;
  finishingCard: CardData | null;
  finishingCardDrawn: boolean;
  turnNumber: number;
}

export interface ValidatablePlayer {
  id: string;
  name: string;
  handSize: number;
  hasOpened: boolean;
  melds: CardData[][];
  hand?: CardData[]; // Only available on server or for current player
}

/**
 * Validates game moves (actions) according to Remi rules.
 * All methods are static and pure - no side effects.
 *
 * Works with both:
 * - GameState (server-side)
 * - GameStateUpdate (client-side from socket)
 */
export class MoveValidator {
  /**
   * Validate if a player can draw a card from the deck
   */
  static canDrawFromDeck(
    playerId: string,
    gameState: ValidatableGameState,
  ): MoveValidationResult {
    // Must be player's turn
    if (gameState.currentPlayerId !== playerId) {
      return {
        valid: false,
        error: "Nije tvoj red",
        errorCode: "NOT_YOUR_TURN",
      };
    }

    // Must be in DRAW phase
    if (gameState.phase !== GamePhase.DRAW) {
      return {
        valid: false,
        error: "Pogrešna faza — prvo izvuci kartu",
        errorCode: "WRONG_PHASE",
      };
    }

    // Must have cards in deck
    if (gameState.drawPileSize === 0) {
      return {
        valid: false,
        error: "Špil je prazan",
        errorCode: "EMPTY_DECK",
      };
    }

    const player = this.getPlayer(gameState, playerId);
    if (!player) {
      return {
        valid: false,
        error: "Igrač nije pronađen",
        errorCode: "PLAYER_NOT_FOUND",
      };
    }

    const sizeCheck = this.validateHandSizeForAction(
      "DRAW",
      player.handSize,
      player.hasOpened,
    );
    if (!sizeCheck.valid) return sizeCheck;

    // Add game state integrity check
    const integrityCheck = this.validateGameStateIntegrity(gameState);
    if (!integrityCheck.valid) return integrityCheck;

    return { valid: true };
  }

  /**
   * Validate if a player can draw from discard pile
   */
  static canDrawFromDiscard(
    playerId: string,
    gameState: ValidatableGameState,
  ): MoveValidationResult {
    // Must be player's turn
    if (gameState.currentPlayerId !== playerId) {
      return {
        valid: false,
        error: "Nije tvoj red",
        errorCode: "NOT_YOUR_TURN",
      };
    }

    // Must be in DRAW phase
    if (gameState.phase !== GamePhase.DRAW) {
      return { valid: false, error: "Pogrešna faza", errorCode: "WRONG_PHASE" };
    }

    if (gameState.turnNumber < gameState.players.length) {
      return {
        valid: false,
        error: "Ne možeš vući sa otpada dok svi ne odigraju prvi potez",
        errorCode: "FIRST_CYCLE",
      };
    }

    // Must have cards in discard pile
    if (!gameState.discardPileTop) {
      return {
        valid: false,
        error: "Gomila za otpad je prazna",
        errorCode: "EMPTY_DISCARD",
      };
    }

    const player = this.getPlayer(gameState, playerId);

    if (!player) {
      return {
        valid: false,
        error: "Igrač nije pronađen",
        errorCode: "PLAYER_NOT_FOUND",
      };
    }

    // Hand size check
    if (player.handSize >= 15) {
      return { valid: false, error: "Ruka je puna", errorCode: "HAND_FULL" };
    }

    if (player.handSize <= 1) {
      return {
        valid: false,
        error: "Potrebne su barem 2 karte da bi vukao sa otpada",
        errorCode: "HAND_TOO_SMALL",
      };
    }

    return { valid: true };
  }

  /**
   * Validate if a player can take the finishing card
   */
  static canTakeFinishingCard(
    playerId: string,
    gameState: ValidatableGameState,
  ): MoveValidationResult {
    // Must be player's turn
    if (gameState.currentPlayerId !== playerId) {
      return {
        valid: false,
        error: "Nije tvoj red",
        errorCode: "NOT_YOUR_TURN",
      };
    }

    // Must be in DRAW phase
    if (gameState.phase !== GamePhase.DRAW) {
      return { valid: false, error: "Pogrešna faza", errorCode: "WRONG_PHASE" };
    }

    // Finishing card must exist and not be drawn
    if (!gameState.finishingCard || gameState.finishingCardDrawn) {
      return {
        valid: false,
        error: "Remi karta nije dostupna",
        errorCode: "NO_FINISHING_CARD",
      };
    }

    const player = this.getPlayer(gameState, playerId);
    if (!player) {
      return {
        valid: false,
        error: "Igrač nije pronađen",
        errorCode: "PLAYER_NOT_FOUND",
      };
    }

    // Player must not have opened yet
    if (player.hasOpened) {
      return {
        valid: false,
        error: "Ne možeš uzeti remi kartu nakon otvaranja",
        errorCode: "ALREADY_OPENED",
      };
    }

    const sizeCheck = this.validateHandSizeForAction(
      "TAKE_FINISHING_CARD",
      player.handSize,
      player.hasOpened,
    );
    if (!sizeCheck.valid) return sizeCheck;

    return { valid: true };
  }

  /**
   * Validate if a player can discard a card
   * Note: For client-side validation, pass the player's hand separately
   */
  static canDiscard(
    playerId: string,
    cardId: string,
    gameState: ValidatableGameState,
    playerHand?: CardData[],
  ): MoveValidationResult {
    // Must be player's turn
    if (gameState.currentPlayerId !== playerId) {
      return {
        valid: false,
        error: "Nije tvoj red",
        errorCode: "NOT_YOUR_TURN",
      };
    }

    // Can discard in MELD or DISCARD phase
    const phase = gameState.phase;
    const isMeldPhase = phase === GamePhase.MELD || phase === "MELD";
    const isDiscardPhase = phase === GamePhase.DISCARD || phase === "DISCARD";

    if (!isMeldPhase && !isDiscardPhase) {
      return {
        valid: false,
        error: "Prvo izvuci kartu",
        errorCode: "WRONG_PHASE",
      };
    }

    const player = this.getPlayer(gameState, playerId);
    if (!player) {
      return {
        valid: false,
        error: "Igrač nije pronađen",
        errorCode: "PLAYER_NOT_FOUND",
      };
    }

    // Get hand from player object or from parameter
    const hand = player.hand || playerHand;
    if (!hand || hand.length === 0) {
      return { valid: false, errorCode: ErrorCode.MISSING_HAND_DATA };
    }

    // Must have the card in hand
    if (!hand.some((card) => card.id === cardId)) {
      return {
        valid: false,
        error: "Karta nije u tvojoj ruci",
        errorCode: "CARD_NOT_IN_HAND",
      };
    }

    // Going out happens by discarding, and only an opened player may go out.
    // An unopened player who sheds their last card is left with an empty hand
    // and no way to end the round: every later turn draws one card and must
    // discard it again, so the table spins until the turn timer force-discards
    // forever. They must keep a card until they have opened.
    if (!player.hasOpened && hand.length <= 1) {
      return {
        valid: false,
        error: ERROR_MESSAGES[ErrorCode.MUST_KEEP_CARD],
        errorCode: ErrorCode.MUST_KEEP_CARD,
      };
    }

    // A player may never end up holding a hand of only jokers. Reject any
    // discard of a regular card that would leave no regular cards in hand
    // (the single-card case is the familiar "lone joker").
    if (MoveValidator.wouldLeaveOnlyJokers(hand, cardId)) {
      return {
        valid: false,
        error: ERROR_MESSAGES[ErrorCode.JOKER_LAST_CARD],
        errorCode: ErrorCode.JOKER_LAST_CARD,
      };
    }

    return { valid: true };
  }

  /**
   * True when discarding `cardId` (a regular card) would leave a non-empty hand
   * that contains no regular cards — i.e. only jokers. A player must never end
   * up holding only jokers, because the last one could never be legally shed
   * (see the lone-joker guard). This subsumes the single-card "lone joker" case.
   *
   * Discarding a joker itself is intentionally excluded: the joker-discard bonus
   * handles that path, and this rule guarantees a hand can never become
   * all-jokers in the first place.
   *
   * Works with both CardData and the client's Card class (both expose id/suit).
   */
  static wouldLeaveOnlyJokers(
    hand: Array<{ id: string; suit: string }> | undefined,
    cardId: string,
  ): boolean {
    if (!hand) return false;
    const discarded = hand.find((card) => card.id === cardId);
    if (!discarded || isJoker(discarded as CardData)) return false;
    const remaining = hand.filter((card) => card.id !== cardId);
    return (
      remaining.length > 0 &&
      remaining.every((card) => isJoker(card as CardData))
    );
  }

  /**
   * @deprecated Use {@link wouldLeaveOnlyJokers}; kept as an alias so existing
   * call sites keep compiling while they migrate.
   */
  static wouldLeaveLoneJoker(
    hand: Array<{ id: string; suit: string }> | undefined,
    cardId: string,
  ): boolean {
    return MoveValidator.wouldLeaveOnlyJokers(hand, cardId);
  }

  static validateHandSizeForAction(
    action: string,
    currentHandSize: number,
    hasOpened: boolean,
  ): MoveValidationResult {
    switch (action) {
      case "DRAW":
        if (currentHandSize >= 15) {
          return {
            valid: false,
            error: "Ruka je puna",
            errorCode: "HAND_FULL",
          };
        }
        return { valid: true };

      case "TAKE_FINISHING_CARD":
        if (hasOpened) {
          return {
            valid: false,
            error: "Već si se otvorio",
            errorCode: "ALREADY_OPENED",
          };
        }
        if (currentHandSize !== 14) {
          return {
            valid: false,
            error: "Moraš imati tačno 14 karata",
            errorCode: "WRONG_HAND_SIZE",
          };
        }
        return { valid: true };

      case "DISCARD":
        if (currentHandSize === 0) {
          return {
            valid: false,
            error: "Nema karata za izbacivanje",
            errorCode: "EMPTY_HAND",
          };
        }
        return { valid: true };

      default:
        return { valid: true };
    }
  }

  /**
   * Validate if a player can lay down melds
   * Note: For client-side validation, pass the player's hand separately
   */
  static canLayMelds(
    playerId: string,
    melds: CardData[][],
    gameState: ValidatableGameState,
    openingRequirement: number = GAME_CONFIG.OPENING_REQUIREMENT,
    playerHand?: CardData[],
  ): MoveValidationResult {
    // Must be player's turn
    if (gameState.currentPlayerId !== playerId) {
      return {
        valid: false,
        error: "Nije tvoj red",
        errorCode: "NOT_YOUR_TURN",
      };
    }
    if (gameState.turnNumber < gameState.players.length) {
      return {
        valid: false,
        error: "Ne možeš se otvoriti dok svi ne odigraju prvi potez",
        errorCode: "FIRST_CYCLE",
      };
    }

    // Must be in MELD phase
    if (gameState.phase !== GamePhase.MELD) {
      return { valid: false, error: "Pogrešna faza", errorCode: "WRONG_PHASE" };
    }

    const player = this.getPlayer(gameState, playerId);
    if (!player) {
      return {
        valid: false,
        error: "Igrač nije pronađen",
        errorCode: "PLAYER_NOT_FOUND",
      };
    }

    // Validate each meld
    for (let i = 0; i < melds.length; i++) {
      const meld = melds[i];

      // Check if meld is valid (set or run)
      if (!MeldValidator.isValidSet(meld) && !MeldValidator.isValidRun(meld)) {
        return {
          valid: false,
          error: `Meld ${i + 1} is not a valid set or run`,
          errorCode: "INVALID_MELD",
        };
      }

      // Check if player has all cards in hand (if hand available)
      const hand = player.hand || playerHand;
      if (!hand || hand.length === 0) {
        return { valid: false, errorCode: ErrorCode.MISSING_HAND_DATA };
      }
      for (const card of meld) {
        if (!hand.some((c) => c.id === card.id)) {
          return {
            valid: false,
            error: "Jedna ili više karata nisu u tvojoj ruci",
            errorCode: "CARD_NOT_IN_HAND",
          };
        }
      }
    }

    // Check for duplicate cards across melds
    const allMeldCards = melds.flat();
    const cardIds = allMeldCards.map((c) => c.id);
    const cardsLaid = allMeldCards.length;
    if (cardsLaid >= (player.hand?.length || playerHand?.length || cardsLaid)) {
      return { valid: false, errorCode: ErrorCode.INVALID_MELD };
    }
    if (cardIds.length !== new Set(cardIds).size) {
      return {
        valid: false,
        error: "Ne možeš koristiti istu kartu u više meldova",
        errorCode: "DUPLICATE_CARDS",
      };
    }

    // If player hasn't opened, check opening requirement
    if (!player.hasOpened) {
      const totalScore = melds.reduce(
        (sum, meld) => sum + MeldValidator.calculateMeldScore(meld),
        0,
      );

      if (totalScore < openingRequirement) {
        return {
          valid: false,
          error: `Need ${openingRequirement} points to open (have ${totalScore})`,
          errorCode: "INSUFFICIENT_POINTS",
        };
      }
    }

    // A player must never meld away their last regular card(s) and be left
    // holding only jokers — the same rule that governs discards (see
    // wouldLeaveOnlyJokers). Consider the hand after the melded cards leave it.
    const fullHand = player.hand || playerHand;
    if (fullHand) {
      const meldedIds = new Set(cardIds);
      const remaining = fullHand.filter((c) => !meldedIds.has(c.id));
      if (remaining.length > 0 && remaining.every((c) => isJoker(c))) {
        return {
          valid: false,
          error: ERROR_MESSAGES[ErrorCode.JOKER_LAST_CARD],
          errorCode: ErrorCode.JOKER_LAST_CARD,
        };
      }
    }

    return { valid: true };
  }

  static validateGameStateIntegrity(
    gameState: ValidatableGameState,
  ): MoveValidationResult {
    // Validate current player
    const currentPlayer = gameState.players.find(
      (p) => p.id === gameState.currentPlayerId,
    );
    if (!currentPlayer) {
      return {
        valid: false,
        error: "Trenutni igrač nije pronađen",
        errorCode: "PLAYER_NOT_FOUND",
      };
    }

    // Validate player hand sizes
    for (const player of gameState.players) {
      if (player.handSize < 0 || player.handSize > 15) {
        return {
          valid: false,
          error: `Player ${player.name} has invalid hand size: ${player.handSize}`,
          errorCode: "INVALID_HAND_SIZE",
        };
      }
    }

    // Validate draw pile
    if (gameState.drawPileSize < 0) {
      return {
        valid: false,
        error: "Špil ima negativnu veličinu",
        errorCode: "INVALID_DRAW_PILE",
      };
    }

    // Validate phase
    const validPhases = [
      GamePhase.DRAW,
      GamePhase.MELD,
      GamePhase.DISCARD,
      GamePhase.GAME_OVER,
    ];
    if (
      !validPhases.includes(gameState.phase as GamePhase) &&
      !["DRAW", "MELD", "DISCARD", "GAME_OVER"].includes(gameState.phase)
    ) {
      return {
        valid: false,
        error: `Invalid phase: ${gameState.phase}`,
        errorCode: "INVALID_PHASE",
      };
    }

    return { valid: true };
  }

  static canReorderHand(
    playerId: string,
    fromIndex: number,
    toIndex: number,
    handSize: number,
  ): MoveValidationResult {
    if (!playerId) {
      return {
        valid: false,
        error: "Igrač nije pronađen",
        errorCode: "PLAYER_NOT_FOUND",
      };
    }
    if (fromIndex < 0 || fromIndex >= handSize) {
      return {
        valid: false,
        error: "Nevažeći početni indeks",
        errorCode: "INVALID_INDEX",
      };
    }

    if (toIndex < 0 || toIndex >= handSize) {
      return {
        valid: false,
        error: "Nevažeći završni indeks",
        errorCode: "INVALID_INDEX",
      };
    }

    if (fromIndex === toIndex) {
      return {
        valid: false,
        error: "Karta se ne može premjestiti na istu poziciju",
        errorCode: "SAME_POSITION",
      };
    }

    return { valid: true };
  }

  /**
   * Validate if a player can add a card to an existing meld
   *
   * Supports both single-player (index-based) and multiplayer (ID-based) modes:
   * - Single-player: playerId and meldOwner are numbers (player indices)
   * - Multiplayer: playerId and meldOwner are strings (socket IDs)
   *
   * @param playerId - Player making the move (index for single-player, ID for multiplayer)
   * @param cardId - ID of the card to add
   * @param meldOwner - Player who owns the meld (index for single-player, ID for multiplayer)
   * @param meldIndex - Index of the meld to add to (0-indexed)
   * @param gameState - Current game state
   * @param playerHand - Optional player hand for client-side validation
   */
  static canAddToMeld(
    playerId: string | number,
    cardId: string,
    meldOwner: string | number,
    meldIndex: number,
    gameState: ValidatableGameState,
    playerHand?: CardData[],
  ): MoveValidationResult {
    // Normalize player identification - get the player object
    const player = this.getPlayerByIdOrIndex(gameState, playerId);
    if (!player) {
      return {
        valid: false,
        error: "Igrač nije pronađen",
        errorCode: "PLAYER_NOT_FOUND",
      };
    }

    // Must be player's turn (compare by ID since that's consistent)
    if (gameState.currentPlayerId !== player.id) {
      return {
        valid: false,
        error: "Nije tvoj red",
        errorCode: "NOT_YOUR_TURN",
      };
    }

    // Must be in MELD phase
    if (gameState.phase !== GamePhase.MELD) {
      return { valid: false, error: "Pogrešna faza", errorCode: "WRONG_PHASE" };
    }

    // Get hand from player object or from parameter
    const hand = player.hand || playerHand;
    if (!hand) {
      return {
        valid: false,
        error: "Nije moguće provjeriti vlasništvo karte",
        errorCode: "MISSING_HAND_DATA",
      };
    }

    // Find the card to add
    let card: CardData | undefined;
    if (hand) {
      card = hand.find((c) => c.id === cardId);
      if (!card) {
        return {
          valid: false,
          error: "Karta nije u tvojoj ruci",
          errorCode: "CARD_NOT_IN_HAND",
        };
      }
    }

    // Get the meld owner
    const owner = this.getPlayerByIdOrIndex(gameState, meldOwner);
    if (!owner) {
      return {
        valid: false,
        error: "Vlasnik melda nije pronađen",
        errorCode: "PLAYER_NOT_FOUND",
      };
    }

    // Check if meld exists
    if (meldIndex < 0 || meldIndex >= owner.melds.length) {
      return {
        valid: false,
        error: "Meld ne postoji",
        errorCode: "MELD_NOT_FOUND",
      };
    }

    const meld = owner.melds[meldIndex];

    // Check if card can be added to meld (only if we have the card)
    if (card && !MeldValidator.canAddToMeld(card, meld)) {
      return {
        valid: false,
        error: "Karta se ne može dodati u ovaj meld",
        errorCode: "INVALID_ADDITION",
      };
    }

    // Player must have opened to add to others' melds
    // Compare by player ID for consistency
    if (!player.hasOpened) {
      return { valid: false, errorCode: ErrorCode.NOT_OPENED };
    }

    // Adding this card must not leave the player holding only jokers (same rule
    // as discarding — see wouldLeaveOnlyJokers). A joker replacement returns a
    // joker to hand, so removing the last regular is still stranding.
    const remaining = hand.filter((c) => c.id !== cardId);

    // Going out always happens by discarding, so a player must keep at least one
    // card. Attaching the last card to a meld would otherwise leave an empty
    // hand in MELD phase, where no discard is possible and the turn can never
    // end. A joker replacement is rejected here too when the returned joker
    // would be the only card left (the "lone joker" case).
    if (remaining.length === 0) {
      const addedCard = card;
      const replacesJoker =
        addedCard !== undefined &&
        meld.some(
          (meldCard) =>
            isJoker(meldCard) &&
            MeldValidator.canCardReplaceJoker(addedCard, meldCard, meld),
        );

      return replacesJoker
        ? {
            valid: false,
            error: ERROR_MESSAGES[ErrorCode.JOKER_LAST_CARD],
            errorCode: ErrorCode.JOKER_LAST_CARD,
          }
        : {
            valid: false,
            error: "Moraš zadržati kartu za izbacivanje",
            errorCode: ErrorCode.CARDS_REMAINING,
          };
    }

    if (remaining.every((c) => isJoker(c))) {
      return {
        valid: false,
        error: ERROR_MESSAGES[ErrorCode.JOKER_LAST_CARD],
        errorCode: ErrorCode.JOKER_LAST_CARD,
      };
    }

    return { valid: true };
  }

  /**
   * Validate if a player can skip the meld phase
   */
  static canSkipMeld(
    playerId: string,
    gameState: ValidatableGameState,
  ): MoveValidationResult {
    // Must be player's turn
    if (gameState.currentPlayerId !== playerId) {
      return {
        valid: false,
        error: "Nije tvoj red",
        errorCode: "NOT_YOUR_TURN",
      };
    }

    // Must be in MELD phase
    if (gameState.phase !== GamePhase.MELD) {
      return {
        valid: false,
        error: "Nisi u fazi meldovanja",
        errorCode: "WRONG_PHASE",
      };
    }

    return { valid: true };
  }

  /**
   * Validate if game can end (player going out)
   */
  static canGoOut(
    playerId: string,
    gameState: ValidatableGameState,
  ): MoveValidationResult {
    const player = this.getPlayer(gameState, playerId);
    if (gameState.currentPlayerId !== playerId) {
      return { valid: false, errorCode: ErrorCode.NOT_YOUR_TURN };
    }
    if (gameState.phase !== GamePhase.MELD) {
      return { valid: false, errorCode: ErrorCode.WRONG_PHASE };
    }
    if (!player) {
      return {
        valid: false,
        error: "Igrač nije pronađen",
        errorCode: "PLAYER_NOT_FOUND",
      };
    }

    // Must have opened
    if (!player.hasOpened) {
      return {
        valid: false,
        error: "Moraš se otvoriti prije završetka igre",
        errorCode: "NOT_OPENED",
      };
    }

    // Must have laid all cards (except one to discard)
    if (player.handSize > 1) {
      return {
        valid: false,
        error: "Moraš odložiti sve karte",
        errorCode: "CARDS_REMAINING",
      };
    }

    return { valid: true };
  }

  // ===========================================================================
  // HELPER METHODS
  // ===========================================================================

  /**
   * Get player from game state by ID (string) or index (number)
   * Works with both single-player (index-based) and multiplayer (ID-based) modes
   */
  private static getPlayerByIdOrIndex(
    gameState: ValidatableGameState,
    playerIdOrIndex: string | number,
  ): ValidatablePlayer | undefined {
    if (typeof playerIdOrIndex === "number") {
      // Single-player mode: lookup by index
      if (playerIdOrIndex < 0 || playerIdOrIndex >= gameState.players.length) {
        return undefined;
      }
      return gameState.players[playerIdOrIndex];
    } else {
      // Multiplayer mode: lookup by ID
      return gameState.players.find((p) => p.id === playerIdOrIndex);
    }
  }

  /**
   * Get player from game state by ID
   * Works with both GameState and GameStateUpdate player arrays
   */
  private static getPlayer(
    gameState: ValidatableGameState,
    playerId: string,
  ): ValidatablePlayer | undefined {
    return gameState.players.find((p) => p.id === playerId);
  }
}
