// shared/AI/remi.engine.test.ts
//
// Deeper coverage of the single-player Remi engine: turn flow, draw/discard
// rules, opening, melds, joker-discard bonus, undo, win detection, and the
// event stream. Deterministic hands are installed through the public
// restoreTurnState() API (which is also used by the client's undo feature).
import { Remi } from "./remi";
import { Card } from "./card";
import { AIDifficulty, randomnessForDifficulty } from "./ai-player";
import { GameEventType } from "./game-event";
import { GamePhase } from "../types/game-state.types";
import type { Suit } from "../types/card-data.types";

function card(suit: Suit, value: number, id?: string): Card {
  return new Card(suit, value, true, id);
}

/**
 * Two-player game advanced to the current player's second cycle (so
 * turnNumber >= numPlayers and opening is permitted), with player 0's hand,
 * melds, phase, and opened flags installed deterministically.
 */
function remiInTurn(
  hand: Card[],
  opts: {
    melds?: Card[][];
    opened?: boolean[];
    phase?: GamePhase;
  } = {},
): Remi {
  const remi = new Remi();
  remi.newGame(2);
  remi.endTurn(); // -> player 1, turnNumber 1
  remi.endTurn(); // -> player 0, turnNumber 2
  remi.restoreTurnState({
    hand,
    melds: opts.melds ?? [],
    phase: opts.phase ?? GamePhase.MELD,
    finishingCard: null,
    discardCard: null,
    playersHaveOpened: opts.opened ?? [false, false],
  });
  return remi;
}

/** Find a card in a player's *restored* hand by suit+value (ids are regenerated). */
function find(
  remi: Remi,
  playerIndex: number,
  suit: Suit,
  value: number,
): Card {
  const match = remi
    .getPlayerHand(playerIndex)
    .find((c) => c.suit === suit && c.value === value);
  if (!match) throw new Error(`Card ${value}-${suit} not in hand`);
  return match;
}

describe("randomnessForDifficulty", () => {
  it("makes weaker tiers play less predictably", () => {
    const easy = randomnessForDifficulty(AIDifficulty.EASY);
    const medium = randomnessForDifficulty(AIDifficulty.MEDIUM);
    const hard = randomnessForDifficulty(AIDifficulty.HARD);
    const expert = randomnessForDifficulty(AIDifficulty.EXPERT);

    expect(easy).toBeGreaterThan(medium);
    expect(medium).toBeGreaterThan(hard);
    expect(hard).toBeGreaterThan(expert);
    expect(expert).toBeGreaterThan(0);
  });

  it("is stable per tier, so both managers agree", () => {
    expect(randomnessForDifficulty(AIDifficulty.HARD)).toBe(
      randomnessForDifficulty(AIDifficulty.HARD),
    );
  });
});

describe("Remi.newGame", () => {
  it("deals, sets the finishing card, and emits start/turn events", () => {
    const remi = new Remi();
    const started: any[] = [];
    const turns: any[] = [];
    remi.on(GameEventType.GAME_STARTED, (e) => started.push(e));
    remi.on(GameEventType.PLAYER_TURN_STARTED, (e) => turns.push(e));

    remi.newGame(3);

    const state = remi.getState();
    expect(state.handSizes).toEqual([15, 14, 14]);
    expect(state.numPlayers).toBe(3);
    expect(state.currentPlayer).toBe(0);
    expect(state.phase).toBe(GamePhase.MELD);
    expect(state.discardPileSize).toBe(0);
    expect(state.topDiscardCard).toBeNull();
    expect(state.playersHaveOpened).toEqual([false, false, false]);
    expect(remi.getFinishingCard()).not.toBeNull();
    expect(remi.hasDrawnFinishingCard()).toBe(false);

    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ numPlayers: 3, startingPlayer: 0 });
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({ playerIndex: 0 });
  });

  it("gives the extra first card to the chosen starting player", () => {
    const remi = new Remi();
    remi.newGame(2, 1);
    expect(remi.getState().handSizes).toEqual([14, 15]);
    expect(remi.getCurrentPlayer()).toBe(1);
  });
});

describe("Remi draw phase", () => {
  it("rejects drawing out of phase and out of turn, then allows it", () => {
    const remi = new Remi();
    remi.newGame(2);

    // Starting player is in MELD (already drew).
    expect(remi.drawCard(0)).toBe(false);
    expect(remi.drawCard(1)).toBe(false); // not their turn

    remi.endTurn(); // player 1, DRAW phase
    const before = remi.getPlayerHand(1).length;
    expect(remi.drawCard(1)).toBe(true);
    expect(remi.getPlayerHand(1).length).toBe(before + 1);
    expect(remi.getPhase()).toBe(GamePhase.MELD);
  });

  it("emits CARD_DRAWN_FROM_DECK", () => {
    const remi = new Remi();
    remi.newGame(2);
    remi.endTurn();
    const events: any[] = [];
    remi.on(GameEventType.CARD_DRAWN_FROM_DECK, (e) => events.push(e));

    remi.drawCard(1);

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ playerIndex: 1, handSize: 15 });
  });

  it("draws from the discard only after the first cycle, and blocks discarding that card", () => {
    const remi = new Remi();
    remi.newGame(2);

    // First-cycle guard.
    expect(remi.drawFromDiscard(0)).toBe(false);

    // Play a full cycle so a discard exists and turnNumber >= players.
    remi.discardCard(0, remi.getPlayerHand(0)[0]);
    remi.drawCard(1);
    remi.discardCard(1, remi.getPlayerHand(1)[0]);
    expect(remi.getState().turnNumber).toBe(2);

    const top = remi.getState().topDiscardCard!;
    expect(remi.drawFromDiscard(0)).toBe(true);
    expect(remi.getPhase()).toBe(GamePhase.MELD);

    // The freshly drawn discard card cannot be discarded again.
    expect(remi.discardCard(0, remi.getPlayerHand(0)[0])).toBe(false);

    // Undo returns the card to the discard pile and unblocks discarding.
    expect(remi.undoLastDrawFromDiscard(0)).toBe(true);
    expect(remi.getState().topDiscardCard!.id).toBe(top.id);
    expect(remi.discardCard(0, remi.getPlayerHand(0)[0])).toBe(true);
  });

  it("emits CARD_DRAWN_FROM_DISCARD", () => {
    const remi = new Remi();
    remi.newGame(2);
    remi.discardCard(0, remi.getPlayerHand(0)[0]);
    remi.drawCard(1);
    remi.discardCard(1, remi.getPlayerHand(1)[0]);
    const events: any[] = [];
    remi.on(GameEventType.CARD_DRAWN_FROM_DISCARD, (e) => events.push(e));

    remi.drawFromDiscard(0);
    expect(events).toHaveLength(1);
    expect(events[0].playerIndex).toBe(0);
  });

  it("reverse after draw-from-discard restores the pile, then draws from the deck", () => {
    const remi = new Remi();
    remi.newGame(2);
    remi.discardCard(0, remi.getPlayerHand(0)[0]);
    remi.drawCard(1);
    remi.discardCard(1, remi.getPlayerHand(1)[0]);

    const drawPileBefore = remi.getState().drawPileSize;
    const handSizeBefore = remi.getPlayerHand(0).length;
    const top = remi.getState().topDiscardCard!;

    // Draw from discard; any discard is blocked while the card is unused.
    expect(remi.drawFromDiscard(0)).toBe(true);
    expect(remi.discardCard(0, remi.getPlayerHand(0)[0])).toBe(false);

    // Reverse: the same card returns to the top of the discard pile.
    expect(remi.undoLastDrawFromDiscard(0)).toBe(true);
    expect(remi.getState().topDiscardCard!.id).toBe(top.id);
    expect(remi.getPlayerHand(0)).toHaveLength(handSizeBefore);

    // The player is back at the draw step and draws from the deck instead.
    remi.setPhase(GamePhase.DRAW);
    expect(remi.drawCard(0)).toBe(true);
    expect(remi.getState().drawPileSize).toBe(drawPileBefore - 1);
    expect(remi.getPlayerHand(0)).toHaveLength(handSizeBefore + 1);
    expect(remi.getPhase()).toBe(GamePhase.MELD);
  });
});

describe("Remi.takeFinishingCard", () => {
  it("takes the finishing card on a fresh 14-card hand, then refuses a second time", () => {
    const remi = new Remi();
    remi.newGame(2);
    remi.discardCard(0, remi.getPlayerHand(0)[0]); // player 1 now in DRAW with 14

    const events: any[] = [];
    remi.on(GameEventType.FINISHING_CARD, (e) => events.push(e));

    expect(remi.takeFinishingCard(1)).toBe(true);
    expect(remi.getPlayerHand(1)).toHaveLength(15);
    expect(remi.getFinishingCard()).toBeNull();
    expect(remi.hasDrawnFinishingCard()).toBe(true);
    expect(remi.getPhase()).toBe(GamePhase.MELD);
    expect(events).toHaveLength(1);

    expect(remi.takeFinishingCard(1)).toBe(false);
  });

  it("cannot take the finishing card outside the draw phase", () => {
    const remi = new Remi();
    remi.newGame(2);
    // Player 0 is in MELD phase.
    expect(remi.takeFinishingCard(0)).toBe(false);
  });
});

describe("Remi.reorderHand", () => {
  it("moves a card and rejects invalid indices", () => {
    const remi = remiInTurn([
      card("HEART", 2, "h2"),
      card("HEART", 3, "h3"),
      card("HEART", 4, "h4"),
      card("HEART", 5, "h5"),
      card("HEART", 6, "h6"),
      card("HEART", 7, "h7"),
    ]);
    const before = remi.getPlayerHand(0).map((c) => c.value);
    expect(remi.reorderHand(0, 0, 3)).toBe(true);
    const after = remi.getPlayerHand(0).map((c) => c.value);
    expect(after[3]).toBe(before[0]);

    expect(remi.reorderHand(0, -1, 0)).toBe(false);
    expect(remi.reorderHand(0, 0, 0)).toBe(false);
  });
});

describe("Remi.layDownMelds", () => {
  function openingHand(): Remi {
    // 10-set (4 suits) + J/Q/K hearts + a spare.
    return remiInTurn([
      card("HEART", 10, "h10"),
      card("DIAMOND", 10, "d10"),
      card("SPADE", 10, "s10"),
      card("CLUB", 10, "c10"),
      card("HEART", 11, "h11"),
      card("HEART", 12, "h12"),
      card("HEART", 13, "h13"),
      card("CLUB", 2, "spare"),
    ]);
  }

  it("opens with 51+ points, removes the cards, and emits MELDS_LAID_DOWN", () => {
    const remi = openingHand();
    const events: any[] = [];
    remi.on(GameEventType.MELDS_LAID_DOWN, (e) => events.push(e));

    const set10 = [
      find(remi, 0, "HEART", 10),
      find(remi, 0, "DIAMOND", 10),
      find(remi, 0, "SPADE", 10),
      find(remi, 0, "CLUB", 10),
    ];
    const run = [
      find(remi, 0, "HEART", 11),
      find(remi, 0, "HEART", 12),
      find(remi, 0, "HEART", 13),
    ];

    expect(remi.layDownMelds(0, [set10, run])).toBe(true);
    expect(remi.hasPlayerOpened(0)).toBe(true);
    expect(remi.getPlayerHand(0)).toHaveLength(1);
    expect(remi.getPlayerMelds(0)).toHaveLength(2);
    expect(events).toHaveLength(1);
    expect(events[0].meldScore).toBe(70);
    expect(events[0].playerHasOpened).toBe(true);
  });

  it("refuses to open below 51 points", () => {
    const remi = remiInTurn([
      card("HEART", 2, "h2"),
      card("HEART", 3, "h3"),
      card("HEART", 4, "h4"),
      card("CLUB", 9, "spare"),
    ]);
    const run = [
      find(remi, 0, "HEART", 2),
      find(remi, 0, "HEART", 3),
      find(remi, 0, "HEART", 4),
    ];
    expect(remi.layDownMelds(0, [run])).toBe(false);
    expect(remi.hasPlayerOpened(0)).toBe(false);
  });

  it("lets an already-opened player lay a small meld", () => {
    const remi = remiInTurn(
      [
        card("HEART", 2, "h2"),
        card("HEART", 3, "h3"),
        card("HEART", 4, "h4"),
        card("CLUB", 9, "spare"),
      ],
      { opened: [true, false] },
    );
    const run = [
      find(remi, 0, "HEART", 2),
      find(remi, 0, "HEART", 3),
      find(remi, 0, "HEART", 4),
    ];
    expect(remi.layDownMelds(0, [run])).toBe(true);
    expect(remi.getPlayerMelds(0)).toHaveLength(1);
  });

  it("refuses to meld away the last regular card while jokers remain", () => {
    const remi = remiInTurn(
      [
        card("HEART", 5, "h5"),
        card("HEART", 6, "h6"),
        card("HEART", 7, "h7"),
        card("JOKER_RED", 14, "joker"),
      ],
      { opened: [true, false] },
    );
    const run = [
      find(remi, 0, "HEART", 5),
      find(remi, 0, "HEART", 6),
      find(remi, 0, "HEART", 7),
    ];
    expect(remi.layDownMelds(0, [run])).toBe(false);
    expect(remi.getPlayerHand(0)).toHaveLength(4);
  });
});

describe("Remi.addCardToMeld", () => {
  it("extends a run at the high end", () => {
    const remi = remiInTurn(
      [card("HEART", 8, "h8"), card("CLUB", 9, "spare")],
      {
        opened: [true, false],
        melds: [
          [
            card("HEART", 5, "h5"),
            card("HEART", 6, "h6"),
            card("HEART", 7, "h7"),
          ],
        ],
      },
    );

    const h8 = find(remi, 0, "HEART", 8);
    expect(remi.addCardToMeld(0, h8, 0, 0)).toBe(true);
    const meld = remi.getPlayerMelds(0)[0];
    expect(meld).toHaveLength(4);
    expect(meld[meld.length - 1].value).toBe(8);
    expect(remi.getPlayerHand(0).some((c) => c.value === 8)).toBe(false);
  });

  it("refuses to add the last regular card to a meld", () => {
    const remi = remiInTurn(
      [
        card("HEART", 10, "h10"),
        card("DIAMOND", 10, "d10"),
        card("SPADE", 10, "s10"),
        card("CLUB", 10, "c10"),
        card("JOKER_RED", 14, "joker"),
      ],
      { opened: [true, false] },
    );
    const set10 = [
      find(remi, 0, "HEART", 10),
      find(remi, 0, "DIAMOND", 10),
      find(remi, 0, "SPADE", 10),
    ];
    expect(remi.layDownMelds(0, [set10])).toBe(true);

    // Hand is now [CLUB 10, joker]; adding CLUB 10 would leave only the joker.
    expect(remi.addCardToMeld(0, find(remi, 0, "CLUB", 10), 0, 0)).toBe(false);
    expect(remi.getPlayerHand(0)).toHaveLength(2);
  });

  it("refuses to add the only card left in hand (must keep one to discard)", () => {
    const remi = remiInTurn([card("SPADE", 10, "s10")], {
      opened: [true, false],
      melds: [
        [
          card("HEART", 10, "h10"),
          card("DIAMOND", 10, "d10"),
          card("CLUB", 10, "c10"),
        ],
      ],
    });

    const s10 = find(remi, 0, "SPADE", 10);
    // Attaching it would leave an empty hand in MELD phase: no discard, no
    // turn end. Going out must always happen through a discard.
    expect(remi.addCardToMeld(0, s10, 0, 0)).toBe(false);
    expect(remi.getPlayerHand(0)).toHaveLength(1);
    expect(remi.getState().phase).toBe(GamePhase.MELD);
  });

  it("replaces a joker with the card it stands for and returns the joker", () => {
    const remi = remiInTurn(
      [card("HEART", 8, "h8"), card("CLUB", 9, "spare")],
      {
        opened: [true, false],
        melds: [
          [
            card("HEART", 6, "h6"),
            card("HEART", 7, "h7"),
            card("JOKER_RED", 14, "joker"),
          ],
        ],
      },
    );

    const h8 = find(remi, 0, "HEART", 8);
    expect(remi.addCardToMeld(0, h8, 0, 0)).toBe(true);

    const meld = remi.getPlayerMelds(0)[0];
    expect(meld.some((c) => c.suit === "HEART" && c.value === 8)).toBe(true);
    expect(meld.some((c) => c.suit === "JOKER_RED")).toBe(false);
    // The replaced joker is now back in hand.
    expect(remi.getPlayerHand(0).some((c) => c.suit === "JOKER_RED")).toBe(
      true,
    );
  });

  it("rejects a card that does not fit the meld", () => {
    const remi = remiInTurn(
      [card("CLUB", 3, "bad"), card("CLUB", 9, "spare")],
      {
        opened: [true, false],
        melds: [
          [
            card("HEART", 5, "h5"),
            card("HEART", 6, "h6"),
            card("HEART", 7, "h7"),
          ],
        ],
      },
    );
    const bad = find(remi, 0, "CLUB", 3);
    expect(remi.addCardToMeld(0, bad, 0, 0)).toBe(false);
  });

  it("does not let an unopened player add to a meld", () => {
    const remi = remiInTurn(
      [card("HEART", 8, "h8"), card("CLUB", 9, "spare")],
      {
        opened: [false, false],
        melds: [
          [
            card("HEART", 5, "h5"),
            card("HEART", 6, "h6"),
            card("HEART", 7, "h7"),
          ],
        ],
      },
    );
    const h8 = find(remi, 0, "HEART", 8);
    expect(remi.addCardToMeld(0, h8, 0, 0)).toBe(false);
  });
});

describe("Remi.discardCard & win condition", () => {
  it("emits CARD_DISCARDED and passes the turn", () => {
    const remi = remiInTurn([
      card("HEART", 5, "h5"),
      card("HEART", 6, "h6"),
      card("HEART", 7, "h7"),
    ]);
    const events: any[] = [];
    remi.on(GameEventType.CARD_DISCARDED, (e) => events.push(e));
    const turnEnded: any[] = [];
    remi.on(GameEventType.TURN_ENDED, (e) => turnEnded.push(e));

    const five = find(remi, 0, "HEART", 5);
    expect(remi.discardCard(0, five)).toBe(true);

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ playerIndex: 0, handSize: 2 });
    expect(remi.getCurrentPlayer()).toBe(1);
    expect(remi.getPhase()).toBe(GamePhase.DRAW);
    expect(remi.getState().turnNumber).toBe(3);
    expect(turnEnded[0]).toMatchObject({ previousPlayer: 0, nextPlayer: 1 });
  });

  it("ends the game when an opened player discards their last card", () => {
    const remi = remiInTurn([card("HEART", 5, "last")], {
      opened: [true, false],
    });
    const over: any[] = [];
    remi.on(GameEventType.GAME_OVER, (e) => over.push(e));

    expect(remi.discardCard(0, find(remi, 0, "HEART", 5))).toBe(true);
    expect(remi.getPhase()).toBe(GamePhase.GAME_OVER);
    expect(over).toHaveLength(1);
    expect(over[0].winner).toBe(0);
  });

  it("forces a bonus discard after an opened player discards a joker", () => {
    const remi = remiInTurn(
      [
        card("JOKER_RED", 14, "joker"),
        card("HEART", 5, "h5"),
        card("HEART", 6, "h6"),
      ],
      { opened: [true, false] },
    );

    expect(remi.discardCard(0, find(remi, 0, "JOKER_RED", 14))).toBe(true);
    expect(remi.jokerDiscardPending).toBe(true);
    expect(remi.getCurrentPlayer()).toBe(0); // turn not over yet

    expect(remi.discardCard(0, find(remi, 0, "HEART", 5))).toBe(true);
    expect(remi.jokerDiscardPending).toBe(false);
    expect(remi.getCurrentPlayer()).toBe(1);
  });

  it("treats a joker discard as ordinary when the player has not opened", () => {
    const remi = remiInTurn([
      card("JOKER_RED", 14, "joker"),
      card("HEART", 5, "h5"),
    ]);
    expect(remi.discardCard(0, find(remi, 0, "JOKER_RED", 14))).toBe(true);
    expect(remi.jokerDiscardPending).toBe(false);
    expect(remi.getCurrentPlayer()).toBe(1);
  });

  it("rejects discarding a joker when it is the only card left", () => {
    const remi = remiInTurn([card("JOKER_RED", 14, "joker")], {
      opened: [true, false],
    });
    expect(remi.discardCard(0, find(remi, 0, "JOKER_RED", 14))).toBe(false);
    expect(remi.getPlayerHand(0)).toHaveLength(1);
  });

  it("rejects discarding a regular card that would leave a lone joker", () => {
    const remi = remiInTurn(
      [card("HEART", 5, "h5"), card("JOKER_RED", 14, "joker")],
      { opened: [true, false] },
    );
    expect(remi.discardCard(0, find(remi, 0, "HEART", 5))).toBe(false);
    expect(remi.getPlayerHand(0)).toHaveLength(2);
    expect(remi.getCurrentPlayer()).toBe(0);
  });

  it("forces a bonus discard with only two cards and can go out", () => {
    const remi = remiInTurn(
      [card("HEART", 5, "h5"), card("JOKER_RED", 14, "joker")],
      { opened: [true, false] },
    );

    expect(remi.discardCard(0, find(remi, 0, "JOKER_RED", 14))).toBe(true);
    expect(remi.jokerDiscardPending).toBe(true);
    expect(remi.getCurrentPlayer()).toBe(0);
    expect(remi.getPlayerHand(0)).toHaveLength(1);

    // The bonus discard sheds the last card and wins the round.
    expect(remi.discardCard(0, find(remi, 0, "HEART", 5))).toBe(true);
    expect(remi.jokerDiscardPending).toBe(false);
    expect(remi.getPhase()).toBe(GamePhase.GAME_OVER);
    expect(remi.getPlayerHand(0)).toHaveLength(0);
  });

  it("allows discarding a regular when the hand keeps two cards", () => {
    const remi = remiInTurn(
      [
        card("HEART", 5, "h5"),
        card("HEART", 6, "h6"),
        card("JOKER_RED", 14, "joker"),
      ],
      { opened: [true, false] },
    );

    expect(remi.discardCard(0, find(remi, 0, "HEART", 5))).toBe(true);
    expect(remi.getPlayerHand(0)).toHaveLength(2);
    expect(remi.getCurrentPlayer()).toBe(1);
  });

  it("rejects discarding the last regular card while jokers remain", () => {
    const remi = remiInTurn(
      [
        card("HEART", 5, "h5"),
        card("JOKER_RED", 14, "j1"),
        card("JOKER_BLACK", 14, "j2"),
      ],
      { opened: [true, false] },
    );

    expect(remi.discardCard(0, find(remi, 0, "HEART", 5))).toBe(false);
    expect(remi.getPlayerHand(0)).toHaveLength(3);
  });
});

describe("Remi.checkGameOver", () => {
  it("wins when the current player is opened and out of cards", () => {
    const remi = remiInTurn([], { opened: [true, false] });
    expect(remi.checkGameOver()).toBe(true);
    expect(remi.getPhase()).toBe(GamePhase.GAME_OVER);
  });

  it("does not win with cards still in hand", () => {
    const remi = remiInTurn([card("HEART", 5, "h5")], {
      opened: [true, false],
    });
    expect(remi.checkGameOver()).toBe(false);
  });
});

describe("Remi accessors & undo snapshot", () => {
  it("getPlayerHand / getPlayerMelds return copies, not internal references", () => {
    const remi = remiInTurn([card("HEART", 5, "h5"), card("HEART", 6, "h6")]);
    const hand = remi.getPlayerHand(0);
    hand.push(card("SPADE", 9, "x"));
    expect(remi.getPlayerHand(0)).toHaveLength(2);

    const melds = remi.getPlayerMelds(0);
    melds.push([card("CLUB", 2, "y")]);
    expect(remi.getPlayerMelds(0)).toHaveLength(0);
  });

  it("peekDeckCard does not consume the card", () => {
    const remi = new Remi();
    remi.newGame(2);
    const before = remi.getState().drawPileSize;
    expect(remi.peekDeckCard()).not.toBeNull();
    expect(remi.getState().drawPileSize).toBe(before);
  });

  it("peekDeckCard returns the card the next draw will actually deal", () => {
    const remi = new Remi();
    remi.newGame(2);
    // Player 0 is the dealer and already holds the extra card; hand the turn
    // to player 1 so a draw is legal.
    remi.endTurn();

    const peeked = remi.peekDeckCard();
    expect(peeked).not.toBeNull();

    expect(remi.drawCard(1)).toBe(true);
    expect(remi.getPlayerHand(1).some((card) => card.id === peeked!.id)).toBe(
      true,
    );
  });

  it("restoreTurnState installs hand, melds, phase, finishing card, and opened flags", () => {
    const remi = new Remi();
    remi.newGame(2);
    remi.restoreTurnState({
      hand: [
        card("HEART", 2, "a"),
        card("HEART", 3, "b"),
        card("HEART", 4, "c"),
      ],
      melds: [
        [
          card("SPADE", 9, "m1"),
          card("SPADE", 10, "m2"),
          card("SPADE", 11, "m3"),
        ],
      ],
      phase: GamePhase.DISCARD,
      finishingCard: card("DIAMOND", 7, "fin"),
      discardCard: null,
      playersHaveOpened: [true, false],
    });

    expect(remi.getPlayerHand(0)).toHaveLength(3);
    expect(remi.getPlayerMelds(0)).toHaveLength(1);
    expect(remi.getPhase()).toBe(GamePhase.DISCARD);
    expect(remi.getFinishingCard()?.value).toBe(7);
    expect(remi.hasPlayerOpened(0)).toBe(true);
  });

  it("setPhase emits PHASE_CHANGED", () => {
    const remi = new Remi();
    remi.newGame(2);
    const events: any[] = [];
    remi.on(GameEventType.PHASE_CHANGED, (e) => events.push(e));
    remi.setPhase(GamePhase.DISCARD);
    expect(remi.getPhase()).toBe(GamePhase.DISCARD);
    expect(events[events.length - 1]).toMatchObject({
      newPhase: GamePhase.DISCARD,
    });
  });
});

describe("Remi.validateMelds", () => {
  it("reports the opening requirement shortfall for an unopened player", () => {
    const remi = new Remi();
    remi.newGame(2);
    const hand = remi.getPlayerHand(0);
    const result = remi.validateMelds(0, hand.slice(0, 3));
    expect(result.hasOpened).toBe(false);
    expect(typeof result.totalScore).toBe("number");
    expect(Array.isArray(result.validMelds)).toBe(true);
    expect(result.minimumNeeded).toBe(Math.max(0, 51 - result.totalScore));
  });

  it("returns the canonical MeldValidationResult shape", () => {
    const remi = new Remi();
    remi.newGame(2);

    const result = remi.validateMelds(0, []);

    // Shared contract (types/game-state.types.ts) — not a local lookalike.
    expect(result).toMatchObject({
      isValid: expect.any(Boolean),
      selectedCards: [],
      validMelds: [],
      totalScore: 0,
    });
    expect(typeof result.hasOpened).toBe("boolean");
  });
});

describe("Remi deck exhaustion (B1)", () => {
  it("recycles the discard pile instead of running out of cards", () => {
    const remi = new Remi();
    remi.newGame(2);
    const initialDrawPile = remi.getState().drawPileSize;
    let draws = 0;

    // Drive whole turns (draw when in DRAW, then discard) until we have drawn
    // more than the opening deck size — which can only happen via a recycle.
    for (let i = 0; i < 2000 && draws <= initialDrawPile + 2; i++) {
      const state = remi.getState();
      if (state.phase === GamePhase.GAME_OVER) break;
      const player = state.currentPlayer;

      if (state.phase === GamePhase.DRAW) {
        if (!remi.drawCard(player)) break;
        draws++;
      }

      const hand = remi.getPlayerHand(player);
      if (hand.length === 0) break;
      const discard = hand.find((c) => !c.isJoker) ?? hand[0];
      remi.discardCard(player, discard);
    }

    expect(draws).toBeGreaterThan(initialDrawPile);
  });
});

describe("Remi scoring flags (B4)", () => {
  it("reports usedFinishingCard and openedAndFinished on GAME_OVER", () => {
    const remi = new Remi();
    const events: any[] = [];
    remi.on(GameEventType.GAME_OVER, (e) => events.push(e));
    remi.newGame(2);

    // The starting player already drew, so discard to pass the turn.
    const starter = remi.getCurrentPlayer();
    const starterHand = remi.getPlayerHand(starter);
    remi.discardCard(
      starter,
      starterHand.find((c) => !c.isJoker)!,
    );

    const next = remi.getCurrentPlayer();
    expect(remi.getState().phase).toBe(GamePhase.DRAW);
    expect(remi.takeFinishingCard(next)).toBe(true);

    // endGame is TS-private; reach it to exercise the GAME_OVER payload.
    (remi as any).endGame(next);

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: GameEventType.GAME_OVER,
      winner: next,
      usedFinishingCard: true,
      openedAndFinished: false,
    });
    expect(Array.isArray(events[0].scores)).toBe(true);
    expect(remi.getState().phase).toBe(GamePhase.GAME_OVER);
  });
});
