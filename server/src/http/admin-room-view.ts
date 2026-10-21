// server/src/http/admin-room-view.ts
//
// The read-only projection rendered by the admin panel's room inspector.
//
// Deliberately built on `ServerGameState.getPublicState()` rather than reaching
// into the state's fields: that method is the same sanitized, per-client
// projection the socket protocol already sends (and is what the bench measured
// at 0.0032 ms/call for a 10-player table). Re-implementing it here would give
// the admin panel a second definition of "public state" that could quietly leak
// something the game never sends.
//
// The one thing this module must never do is expose a hand. `handSize` comes
// from the public projection; `myHand`, `getPrivateState` and
// `getPlayerHandCopy` are all off limits.
import type {
  CardData,
  GameStateUpdate,
} from "../../../shared/types/socket-events";
import type { Room } from "../models/Room";

/**
 * The narrow slice of `ServerGameState` this projection needs.
 *
 * Structural rather than the concrete class so tests can pass a stub instead of
 * constructing a full game. Same convention as the `deps` objects the handlers
 * take.
 */
export interface AdminGameStateLike {
  getPublicState(): GameStateUpdate;
  get playerOrderIds(): string[];
  get currentPlayerIndexValue(): number;
}

export interface AdminRoomPlayerView {
  id: string;
  name: string;
  isHost: boolean;
  isConnected: boolean;
  isBot: boolean;
  botDifficulty?: string;
  /** Seat from the game's player order; the roster index in a lobby room. */
  seat: number;
  hasOpened: boolean;
  handSize: number;
  score: number;
  predictionStreak: number;
  /** Melds are public by the rules of the game. Card identities only. */
  melds: CardData[][];
  meldCardCount: number;
}

export interface AdminRoomGameView {
  round: number;
  totalRounds: number;
  phase: string;
  turnNumber: number;
  version: number;
  currentPlayerId: string;
  currentPlayerName: string;
  currentSeat: number;
  /** Absent when the current player is AI-controlled: no countdown applies. */
  turnDeadline: number | null;
  /** Negative means the deadline has passed. Null when there is no deadline. */
  msRemaining: number | null;
  drawPileSize: number;
  discardTop: CardData | null;
  finishingCard: CardData | null;
  finishingCardDrawn: boolean;
  gameStartTime: number;
}

export interface AdminRoomView {
  id: string;
  hostId: string;
  isPrivate: boolean;
  hasStarted: boolean;
  maxPlayers: number;
  createdAt: number;
  gameStartedAt: number | null;
  lastActivityAt: number;
  /** Whole seconds since the last recorded activity. */
  idleSeconds: number;
  connectedPlayers: number;
  humanPlayers: number;
  /** Seat index of the host, for cross-checking the roster against the game. */
  hostSeat: number | null;
  players: AdminRoomPlayerView[];
  /** Null for a lobby room that has not started. Not an error. */
  game: AdminRoomGameView | null;
}

/**
 * Project one room for the admin panel.
 *
 * `now` is passed in rather than read from the clock so `msRemaining` and
 * `idleSeconds` are deterministic under test.
 */
export function toAdminRoomView(
  room: Room,
  gameState: AdminGameStateLike | null,
  now: number,
): AdminRoomView {
  const state = gameState ? gameState.getPublicState() : null;
  const order = gameState ? gameState.playerOrderIds : [];
  const currentSeat = gameState ? gameState.currentPlayerIndexValue : -1;

  const stateById = new Map<string, GameStateUpdate["players"][number]>();
  for (const playerState of state?.players ?? []) {
    stateById.set(playerState.id, playerState);
  }

  const players: AdminRoomPlayerView[] = room.players.map((player, index) => {
    const fromGame = stateById.get(player.id);
    // Seat comes from the game's own ordering, which can differ from roster
    // order after a mid-game join; fall back to the roster index in a lobby.
    const seat = order.indexOf(player.id);

    return {
      id: player.id,
      name: player.name,
      isHost: player.isHost,
      isConnected: player.isConnected,
      isBot: player.isBot,
      botDifficulty: player.botDifficulty,
      seat: seat >= 0 ? seat : index,
      // A lobby room has no game state, so nothing has opened yet.
      hasOpened: fromGame?.hasOpened ?? false,
      handSize: fromGame?.handSize ?? 0,
      score: fromGame?.score ?? 0,
      predictionStreak: fromGame?.predictionStreak ?? 0,
      melds: fromGame?.melds ?? [],
      meldCardCount: (fromGame?.melds ?? []).reduce(
        (total, meld) => total + meld.length,
        0,
      ),
    };
  });

  const turnDeadline = state?.turnDeadline ?? null;

  return {
    id: room.id,
    hostId: room.hostId,
    isPrivate: room.isPrivate,
    hasStarted: room.hasStarted,
    maxPlayers: room.maxPlayers,
    createdAt: room.createdAt,
    gameStartedAt: room.gameStartedAt,
    lastActivityAt: room.lastActivityAt,
    idleSeconds: Math.max(0, Math.round((now - room.lastActivityAt) / 1000)),
    connectedPlayers: room.getConnectedPlayerCount(),
    humanPlayers: room.getHumanConnectedPlayerCount(),
    hostSeat:
      order.length > 0 && order.indexOf(room.hostId) >= 0
        ? order.indexOf(room.hostId)
        : null,
    players,
    game: state
      ? {
          round: state.currentRound,
          totalRounds: state.totalRounds,
          phase: state.phase,
          turnNumber: state.turnNumber,
          version: state.version,
          currentPlayerId: state.currentPlayerId,
          currentPlayerName: state.currentPlayerName,
          currentSeat,
          turnDeadline,
          msRemaining: turnDeadline === null ? null : turnDeadline - now,
          drawPileSize: state.drawPileSize,
          discardTop: state.discardPileTop,
          finishingCard: state.finishingCard,
          finishingCardDrawn: state.finishingCardDrawn,
          gameStartTime: state.gameStartTime,
        }
      : null,
  };
}
