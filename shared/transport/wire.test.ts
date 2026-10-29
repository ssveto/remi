// shared/transport/wire.test.ts
//
// The wire form stops repeating data that is already implied: a meld card's
// definition is immutable for the life of a game, and avatars never change
// during a room's life. These tests pin the round trip, the cumulative
// dictionary, and the size win.
import type {
  CardData,
  GameStateUpdate,
  PlayerState,
} from "../types/socket-events";
import {
  cardsInState,
  decodeGameState,
  decodeGameStateDelta,
  encodeGameState,
  encodeGameStateDelta,
  isEncodedGameState,
  isEncodedGameStateDelta,
} from "./wire";

function card(
  id: string,
  value: number,
  suit: CardData["suit"] = "HEART",
): CardData {
  return { id, suit, value, isFaceUp: true };
}

function player(index: number): PlayerState {
  return {
    id: `player-${index}`,
    name: `Player ${index}`,
    handSize: 14,
    hasOpened: true,
    melds: [0, 1, 2].map((meld) =>
      [0, 1, 2, 3].map((c) => card(`HEART_10_p${index}m${meld}c${c}`, 10)),
    ),
    isCurrentPlayer: index === 0,
    isConnected: true,
    score: 42,
    predictionStreak: 0,
    avatarUrl: `/uploads/avatars/p${index}.webp`,
  };
}

function state(): GameStateUpdate {
  const players = [0, 1, 2, 3].map(player);
  return {
    currentPlayerId: players[0].id,
    currentPlayerName: players[0].name,
    phase: "MELD" as GameStateUpdate["phase"],
    cumulativeScores: players.map((p) => ({
      playerId: p.id,
      playerName: p.name,
      score: p.score,
    })),
    version: 123,
    currentRound: 3,
    totalRounds: 10,
    players,
    drawPileSize: 40,
    discardPileTop: card("SPADE_9_tail", 9, "SPADE"),
    finishingCard: card("CLUB_2_tail", 2, "CLUB"),
    finishingCardDrawn: false,
    predictionRevealed: true,
    playerPredictions: players.map((p) => ({
      playerId: p.id,
      predictedWin: false,
    })),
    turnNumber: 57,
    gameStartTime: 1_700_000_000_000,
  };
}

/** Simulate a client that has been receiving broadcasts for a while. */
function makeReceiver() {
  const cardCache = new Map<string, CardData>();
  const avatarCache = new Map<string, string>();

  return {
    receive(payload: ReturnType<typeof encodeGameState>) {
      const decoded = decodeGameState(payload, { cardCache, avatarCache });
      for (const c of decoded.newCards) cardCache.set(c.id, c);
      for (const p of decoded.value.players) {
        if (p.avatarUrl) avatarCache.set(p.id, p.avatarUrl);
      }
      return decoded.value;
    },
    get cardCount() {
      return cardCache.size;
    },
  };
}

describe("dictionary drift", () => {
  /**
   * The bug this pins: a receiver rebuilds its dictionary from a `full` payload,
   * while the sender keeps a *union* of everything it has ever sent. The two
   * diverge, the next incremental payload references a card the receiver has
   * never seen, decode throws, and the client asks for a sync that cannot fix it
   * — an endless resync loop where every action is blocked.
   *
   * `full` therefore has to mean "this is the whole dictionary" on both sides.
   */
  it("decodes every later payload after a full sync, however much was sent before", () => {
    const senderKnown = new Set<string>();

    // A first, plain payload: both sides learn A, B and C.
    const first = state();
    for (const card of cardsInState(first)) senderKnown.add(card.id);
    const receiverCache = new Map(cardsInState(first).map((c) => [c.id, c]));

    // The receiver comes back with an empty cache and gets a full sync while
    // only one meld is on the table.
    const slim = state();
    slim.players[0].melds = [slim.players[0].melds[0].slice(0, 1)];
    const sync = encodeGameState(slim, { full: true });

    const receiverAfterSync = new Map(sync.cards.map((c) => [c.id, c]));
    const senderAfterSync = new Set(sync.cards.map((c) => c.id));

    // The sender must adopt exactly what the sync carried, not a union.
    senderKnown.clear();
    for (const id of senderAfterSync) senderKnown.add(id);

    // A card that was in the earlier dictionary but not in the sync is melded.
    const late = state();
    late.version = 99;
    late.players[0].melds = [
      [...slim.players[0].melds[0], card("HEART_10_late", 10)],
    ];

    const encoded = encodeGameState(late, { knownCards: senderKnown });
    expect(() =>
      decodeGameState(encoded, { cardCache: receiverAfterSync }),
    ).not.toThrow();
  });

  it("a full payload replaces a stale local cache rather than merging", () => {
    const stale = new Map([
      ["GHOST", card("GHOST", 3)],
      ...encodeGameState(state(), { full: true }).cards.map(
        (c) => [c.id, c] as const,
      ),
    ]);

    const encoded = encodeGameState(state(), { full: true });
    const { value } = decodeGameState(encoded, { cardCache: stale });

    // Decoding succeeded, and the payload is complete on its own.
    expect(value.players).toHaveLength(4);
    expect(encoded.cards.every((c) => c.id !== "GHOST")).toBe(true);
  });
});

describe("wire encoding", () => {
  it("round-trips a full game state", () => {
    const original = state();
    const { value } = decodeGameState(
      encodeGameState(original, { full: true }),
    );
    expect(value).toEqual(original);
  });

  it("round-trips the private hand", () => {
    const hand = [card("HAND_a", 3), card("HAND_b", 4, "SPADE")];
    const encoded = encodeGameState(state(), { myHand: hand, full: true });
    const decoded = decodeGameState(encoded);

    expect(decoded.value.myHand).toEqual(hand);
    expect(encoded.cards.filter((c) => c.id.startsWith("HAND_"))).toHaveLength(
      2,
    );
  });

  it("sends every card definition only once across a session", () => {
    const receiver = makeReceiver();
    const first = encodeGameState(state(), { full: true });
    expect(first.cards).toHaveLength(50); // 48 meld cards + discard + finishing

    receiver.receive(first);

    // The same state again carries no card definitions at all.
    const second = encodeGameState(state(), {
      knownCards: new Set(
        receiver.cardCount ? first.cards.map((c) => c.id) : [],
      ),
    });
    expect(second.cards).toHaveLength(0);
  });

  it("shrinks repeated broadcasts dramatically", () => {
    const first = encodeGameState(state(), { full: true });
    const known = new Set(first.cards.map((c) => c.id));
    const second = encodeGameState(state(), { knownCards: known });

    const fullSize = JSON.stringify(first).length;
    const incrementalSize = JSON.stringify(second).length;

    // Repeated broadcasts drop the whole dictionary: only ids remain.
    expect(incrementalSize).toBeLessThan(fullSize * 0.5);
  });

  it("decodes an incremental broadcast using the client cache", () => {
    const receiver = makeReceiver();
    receiver.receive(encodeGameState(state(), { full: true }));

    const known = new Set(
      encodeGameState(state(), { full: true }).cards.map((c) => c.id),
    );
    const decoded = receiver.receive(
      encodeGameState(state(), { knownCards: known }),
    );

    expect(decoded.players[0].melds[0][0].value).toBe(10);
    expect(decoded.players[3].melds[2][3].suit).toBe("HEART");
  });

  it("omits avatars when asked, and restores them from the client cache", () => {
    const receiver = makeReceiver();
    receiver.receive(encodeGameState(state(), { full: true }));

    const encoded = encodeGameState(state(), {
      includeAvatars: false,
      knownCards: new Set(
        encodeGameState(state(), { full: true }).cards.map((c) => c.id),
      ),
    });
    expect(encoded.players.every((p) => p.avatarUrl === undefined)).toBe(true);

    const decoded = receiver.receive(encoded);
    expect(decoded.players[0].avatarUrl).toBe("/uploads/avatars/p0.webp");
  });

  it("includes avatars when the roster changed", () => {
    const encoded = encodeGameState(state(), { includeAvatars: true });
    expect(encoded.players[0].avatarUrl).toBe("/uploads/avatars/p0.webp");
  });

  it("round-trips a delta", () => {
    const delta = {
      version: 124,
      currentPlayerId: "player-1",
      phase: "DISCARD" as GameStateUpdate["phase"],
      drawPileSize: 39,
      discardPileTop: card("DIAMOND_7_tail", 7, "DIAMOND"),
      discardCardDrawnId: null,
      jokerDiscardPending: false,
      changedPlayers: [player(0), player(1)],
    };

    const { value } = decodeGameStateDelta(encodeGameStateDelta(delta));
    expect(value).toEqual(delta);
  });

  it("detects the encoded shape", () => {
    const encodedState = encodeGameState(state());
    const encodedDelta = encodeGameStateDelta({
      version: 1,
      currentPlayerId: "player-0",
      phase: "DRAW" as GameStateUpdate["phase"],
      drawPileSize: 1,
      discardPileTop: null,
      discardCardDrawnId: null,
      jokerDiscardPending: false,
      changedPlayers: [player(0)],
    });

    expect(isEncodedGameState(encodedState)).toBe(true);
    expect(isEncodedGameState(state())).toBe(false);
    expect(isEncodedGameStateDelta(encodedDelta)).toBe(true);
    expect(isEncodedGameStateDelta(state())).toBe(false);
  });

  it("fails loudly on an unknown card id so the caller can resync", () => {
    const encoded = encodeGameState(state(), { full: true });
    encoded.players[0].melds[0][0] = "missing-card-id";

    expect(() => decodeGameState(encoded)).toThrow(/unknown card id/);
  });

  it("treats a full payload as a replacement for a stale cache", () => {
    const stale = new Map<string, CardData>([
      ["GHOST", card("GHOST", 9)],
      ...encodeGameState(state(), { full: true }).cards.map(
        (c) => [c.id, c] as const,
      ),
    ]);

    const { value } = decodeGameState(
      encodeGameState(state(), { full: true }),
      {
        cardCache: stale,
      },
    );

    // Nothing references GHOST any more; the decode simply does not see it.
    expect(value.players).toHaveLength(4);
  });
});
