// shared/transport/wire.ts
//
// Compact wire form for game state.
//
// The public snapshot used to repeat every meld card as a full
// `{ id, suit, value, isFaceUp }` object. Card definitions are immutable for the
// life of a game, so after the first time a client sees a card it never needs
// its definition again — only its id.
//
// The encoder therefore emits melds (and the private hand) as ids into a card
// dictionary, and the dictionary is **cumulative**: a normal broadcast carries
// only card definitions the room has not been sent yet. A `full` payload (sync)
// carries the whole dictionary, which is what a client that just joined or
// reconnected needs.
//
// Decode is strict: an unknown card id means the client's dictionary drifted
// from the server's, and the right response is a resync, not a blank card.

import type {
  CardData,
  GameStateDelta,
  GameStateUpdate,
  MyHandUpdatePayload,
  PlayerState,
} from "../types/socket-events";
import { SocketEvent } from "../types/socket-events";

/** Wire format tag: bump if the encoded shape changes. */
export const WIRE_FORMAT = "d1";

export interface EncodedPlayer {
  id: string;
  name: string;
  handSize: number;
  hasOpened: boolean;
  isCurrentPlayer: boolean;
  isConnected: boolean;
  score: number;
  predictionStreak: number;
  /** Meld cards as ids into the card dictionary. */
  melds: string[][];
  /** Omitted when the client is known to have already received it. */
  avatarUrl?: string;
}

export type EncodedStateFields = Omit<
  GameStateUpdate,
  "players" | "discardPileTop" | "finishingCard" | "myHand"
>;

export interface EncodedGameState {
  format: typeof WIRE_FORMAT;
  /**
   * `true`: `cards` is the complete dictionary and replaces the client's cache.
   * `false`/absent: `cards` holds only newly-seen definitions to merge in.
   */
  full?: boolean;
  state: EncodedStateFields;
  players: EncodedPlayer[];
  /** Card definitions not already in the receiver's dictionary. */
  cards: CardData[];
  discardPileTopId: string | null;
  finishingCardId: string | null;
  /** The owner's private hand, as ids into `cards`. */
  myHandIds?: string[];
}

export interface EncodedGameStateDelta {
  format: typeof WIRE_FORMAT;
  delta: Omit<GameStateDelta, "changedPlayers" | "discardPileTop">;
  changedPlayers: EncodedPlayer[];
  cards: CardData[];
  discardPileTopId: string | null;
}

/** Atomic snapshot in wire form: encoded public state plus the plain hand. */
export interface EncodedGameSyncPayload {
  state: EncodedGameState;
  hand: MyHandUpdatePayload;
}

/**
 * The subset of server -> client events whose payload is encoded on the wire.
 * Emission sites use this so a drifted field name is still a compile error.
 *
 * `GAME_SYNC` is encoded with `full: true`: it is the one message allowed to
 * rebuild a receiver's dictionary, so it must be produced by the same encoder
 * as the incremental payloads that will later reference it.
 */
export interface EncodedServerToClientEvents {
  [SocketEvent.GAME_STATE_UPDATE]: [state: EncodedGameState];
  [SocketEvent.GAME_STATE_DELTA]: [delta: EncodedGameStateDelta];
  [SocketEvent.GAME_SYNC]: [payload: EncodedGameState];
}

export interface EncodeOptions {
  /**
   * Include player avatars. Callers set this only when the roster changed (or
   * on a full sync), since the URL is static for the life of a room.
   */
  includeAvatars?: boolean;
  /** Emit the complete card dictionary instead of only new entries. */
  full?: boolean;
  /** Card ids the receiver already knows; their definitions are skipped. */
  knownCards?: ReadonlySet<string>;
  /** Private hand to add to the dictionary and reference by id. */
  myHand?: CardData[];
}

class CardIndex {
  private readonly byId = new Map<string, CardData>();
  readonly emitted: CardData[] = [];

  constructor(private readonly known: ReadonlySet<string>) {}

  /** Register a card, returning its id (or null for a missing card). */
  id(card: CardData | null | undefined): string | null {
    if (!card) return null;
    if (!this.byId.has(card.id)) {
      this.byId.set(card.id, card);
      if (!this.known.has(card.id)) {
        // Copy so the payload owns its data; these objects are shared with live
        // server state.
        this.emitted.push({
          id: card.id,
          suit: card.suit,
          value: card.value,
          isFaceUp: card.isFaceUp,
        });
      }
    }
    return card.id;
  }
}

function encodePlayer(
  player: PlayerState,
  index: CardIndex,
  includeAvatars: boolean,
): EncodedPlayer {
  const encoded: EncodedPlayer = {
    id: player.id,
    name: player.name,
    handSize: player.handSize,
    hasOpened: player.hasOpened,
    isCurrentPlayer: player.isCurrentPlayer,
    isConnected: player.isConnected,
    score: player.score,
    predictionStreak: player.predictionStreak,
    melds: player.melds.map((meld) =>
      meld.map((card) => index.id(card)).filter((id): id is string => !!id),
    ),
  };
  if (includeAvatars && player.avatarUrl) {
    encoded.avatarUrl = player.avatarUrl;
  }
  return encoded;
}

export function encodeGameState(
  state: GameStateUpdate,
  options: EncodeOptions = {},
): EncodedGameState {
  const includeAvatars = options.includeAvatars ?? true;
  const index = new CardIndex(
    options.full ? new Set() : (options.knownCards ?? new Set()),
  );
  const { players, discardPileTop, finishingCard, myHand, ...rest } = state;

  const encodedPlayers = players.map((player) =>
    encodePlayer(player, index, includeAvatars),
  );
  const discardPileTopId = index.id(discardPileTop);
  const finishingCardId = index.id(finishingCard);
  const hand = options.myHand ?? myHand;
  const myHandIds = hand
    ? hand.map((card) => index.id(card)!).filter(Boolean)
    : undefined;

  const encoded: EncodedGameState = {
    format: WIRE_FORMAT,
    state: rest as EncodedStateFields,
    players: encodedPlayers,
    cards: index.emitted,
    discardPileTopId,
    finishingCardId,
  };
  if (options.full) encoded.full = true;
  if (myHandIds) encoded.myHandIds = myHandIds;
  return encoded;
}

export function encodeGameStateDelta(
  delta: GameStateDelta,
  options: Omit<EncodeOptions, "myHand" | "full"> = {},
): EncodedGameStateDelta {
  const index = new CardIndex(options.knownCards ?? new Set());
  const { changedPlayers, discardPileTop, ...rest } = delta;

  return {
    format: WIRE_FORMAT,
    delta: rest,
    changedPlayers: changedPlayers.map((player) =>
      encodePlayer(player, index, options.includeAvatars ?? true),
    ),
    cards: index.emitted,
    discardPileTopId: index.id(discardPileTop),
  };
}

export interface DecodeOptions {
  /** Previously seen card definitions, merged with the payload's entries. */
  cardCache?: ReadonlyMap<string, CardData>;
  /** Previously seen avatar urls, used when the payload omits them. */
  avatarCache?: ReadonlyMap<string, string>;
}

export interface DecodedPayload<T> {
  value: T;
  /** Card definitions this payload introduced; callers merge them into their cache. */
  newCards: CardData[];
}

/**
 * Every card definition reachable from a decoded snapshot.
 *
 * A receiver that gets a plain (unencoded) snapshot uses this to seed its
 * dictionary, so later incremental payloads can reference those ids.
 */
export function cardsInState(state: {
  players?: Array<{ melds?: CardData[][] }>;
  discardPileTop?: CardData | null;
  finishingCard?: CardData | null;
  myHand?: CardData[];
}): CardData[] {
  const seen = new Map<string, CardData>();
  const add = (card: CardData | null | undefined): void => {
    if (card) seen.set(card.id, card);
  };

  for (const player of state.players ?? []) {
    for (const meld of player.melds ?? []) {
      for (const card of meld) add(card);
    }
  }
  add(state.discardPileTop);
  add(state.finishingCard);
  for (const card of state.myHand ?? []) add(card);

  return [...seen.values()];
}

function buildCardTable(
  cards: readonly CardData[],
  cache: ReadonlyMap<string, CardData> | undefined,
  full: boolean,
): Map<string, CardData> {
  const table = new Map<string, CardData>();
  // A full payload replaces the dictionary; an incremental one builds on it.
  if (!full && cache) {
    for (const [id, card] of cache) table.set(id, card);
  }
  for (const card of cards) table.set(card.id, card);
  return table;
}

function decodePlayer(
  player: EncodedPlayer,
  table: ReadonlyMap<string, CardData>,
  avatars: DecodeOptions["avatarCache"],
): PlayerState {
  const decoded: PlayerState = {
    id: player.id,
    name: player.name,
    handSize: player.handSize,
    hasOpened: player.hasOpened,
    isCurrentPlayer: player.isCurrentPlayer,
    isConnected: player.isConnected,
    score: player.score,
    predictionStreak: player.predictionStreak,
    melds: player.melds.map((meld) => meld.map((id) => lookup(table, id))),
  };
  const avatar = player.avatarUrl ?? avatars?.get(player.id);
  if (avatar) decoded.avatarUrl = avatar;
  return decoded;
}

function lookup(table: ReadonlyMap<string, CardData>, id: string): CardData {
  const card = table.get(id);
  if (!card) {
    // The client's dictionary is behind the server's. Callers treat this as a
    // signal to resync rather than rendering an empty card.
    throw new Error(`decode: unknown card id "${id}"`);
  }
  return card;
}

/** True when `payload` is in the encoded wire form. */
export function isEncodedGameState(
  payload: unknown,
): payload is EncodedGameState {
  return (
    !!payload &&
    typeof payload === "object" &&
    (payload as { format?: string }).format === WIRE_FORMAT &&
    "players" in payload &&
    "cards" in payload
  );
}

export function isEncodedGameStateDelta(
  payload: unknown,
): payload is EncodedGameStateDelta {
  return (
    !!payload &&
    typeof payload === "object" &&
    (payload as { format?: string }).format === WIRE_FORMAT &&
    "changedPlayers" in payload
  );
}

export function decodeGameState(
  encoded: EncodedGameState,
  options: DecodeOptions = {},
): DecodedPayload<GameStateUpdate> {
  const table = buildCardTable(
    encoded.cards,
    options.cardCache,
    encoded.full === true,
  );

  const decoded: GameStateUpdate = {
    ...encoded.state,
    players: encoded.players.map((player) =>
      decodePlayer(player, table, options.avatarCache),
    ),
    discardPileTop: encoded.discardPileTopId
      ? lookup(table, encoded.discardPileTopId)
      : null,
    finishingCard: encoded.finishingCardId
      ? lookup(table, encoded.finishingCardId)
      : null,
  };

  if (encoded.myHandIds) {
    decoded.myHand = encoded.myHandIds.map((id) => lookup(table, id));
  }

  return { value: decoded, newCards: encoded.cards };
}

export function decodeGameStateDelta(
  encoded: EncodedGameStateDelta,
  options: DecodeOptions = {},
): DecodedPayload<GameStateDelta> {
  const table = buildCardTable(encoded.cards, options.cardCache, false);
  return {
    value: {
      ...encoded.delta,
      changedPlayers: encoded.changedPlayers.map((player) =>
        decodePlayer(player, table, options.avatarCache),
      ),
      discardPileTop: encoded.discardPileTopId
        ? lookup(table, encoded.discardPileTopId)
        : null,
    },
    newCards: encoded.cards,
  };
}
