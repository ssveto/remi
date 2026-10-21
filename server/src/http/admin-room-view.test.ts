// server/src/http/admin-room-view.test.ts
//
// The admin room projection. The important properties are that a lobby room
// degrades to `game: null` instead of throwing, that seats come from the game's
// own player order (which can differ from roster order), and that no hand is
// ever exposed.
import { toAdminRoomView } from "./admin-room-view";
import { Room, type Player } from "../models/Room";
import type {
  GameStateUpdate,
  PlayerState,
} from "../../../shared/types/socket-events";

const NOW = 1_700_000_000_000;

function makePlayer(overrides: Partial<Player> & { id: string }): Player {
  return {
    name: overrides.id,
    isHost: false,
    isConnected: true,
    joinedAt: NOW - 60_000,
    isBot: false,
    ...overrides,
  };
}

function makeRoom(
  players: Player[],
  options: { isPrivate?: boolean } = {},
): Room {
  const room = new Room(players[0], 10, options.isPrivate ?? false);
  for (const player of players.slice(1)) {
    // `addPlayer` refuses once started, so seed before any `startGame` call.
    room.players.push(player);
  }
  room.lastActivityAt = NOW - 5_000;
  return room;
}

function playerState(
  overrides: Partial<PlayerState> & { id: string },
): PlayerState {
  return {
    name: overrides.id,
    handSize: 0,
    hasOpened: false,
    melds: [],
    isCurrentPlayer: false,
    isConnected: true,
    score: 0,
    predictionStreak: 0,
    ...overrides,
  };
}

function makeGameState(
  players: PlayerState[],
  overrides: Partial<GameStateUpdate> = {},
): {
  getPublicState(): GameStateUpdate;
  readonly playerOrderIds: string[];
  readonly currentPlayerIndexValue: number;
} {
  const state: GameStateUpdate = {
    currentPlayerId: players[0]?.id ?? "",
    currentPlayerName: players[0]?.name ?? "",
    phase: "MELD",
    cumulativeScores: [],
    version: 42,
    currentRound: 2,
    totalRounds: 5,
    players,
    drawPileSize: 31,
    discardPileTop: null,
    finishingCard: null,
    finishingCardDrawn: false,
    predictionRevealed: false,
    turnNumber: 7,
    gameStartTime: NOW - 120_000,
    turnDeadline: NOW + 12_000,
    serverTime: NOW,
    ...overrides,
  };

  return {
    getPublicState: () => state,
    playerOrderIds: players.map((player) => player.id),
    currentPlayerIndexValue: 0,
  };
}

describe("toAdminRoomView", () => {
  it("renders a lobby room with game: null", () => {
    const room = makeRoom([
      makePlayer({ id: "p1", isHost: true, name: "Ana" }),
    ]);

    const view = toAdminRoomView(room, null, NOW);

    expect(view.game).toBeNull();
    expect(view.hasStarted).toBe(false);
    expect(view.players).toHaveLength(1);
    expect(view.players[0]).toMatchObject({
      id: "p1",
      name: "Ana",
      seat: 0,
      handSize: 0,
      hasOpened: false,
    });
  });

  it("includes private rooms, which the lobby listing hides", () => {
    const room = makeRoom([makePlayer({ id: "p1", isHost: true })], {
      isPrivate: true,
    });

    expect(toAdminRoomView(room, null, NOW).isPrivate).toBe(true);
  });

  it("uses the game's player order for seats, not the roster order", () => {
    // The roster is p1,p2; the game sat them p2,p1 (a mid-game join can do this).
    const room = makeRoom([
      makePlayer({ id: "p1", isHost: true }),
      makePlayer({ id: "p2" }),
    ]);
    const game = makeGameState([
      playerState({ id: "p2", name: "Second" }),
      playerState({ id: "p1", name: "First" }),
    ]);

    const view = toAdminRoomView(room, game, NOW);
    const seats = Object.fromEntries(
      view.players.map((player) => [player.id, player.seat]),
    );

    expect(seats).toEqual({ p1: 1, p2: 0 });
    expect(view.hostSeat).toBe(1);
  });

  it("reports turn, phase and the remaining deadline", () => {
    const room = makeRoom([makePlayer({ id: "p1", isHost: true })]);
    const game = makeGameState([playerState({ id: "p1" })]);

    const view = toAdminRoomView(room, game, NOW);

    expect(view.game).toMatchObject({
      round: 2,
      totalRounds: 5,
      phase: "MELD",
      turnNumber: 7,
      version: 42,
      currentSeat: 0,
      turnDeadline: NOW + 12_000,
      msRemaining: 12_000,
      drawPileSize: 31,
    });
  });

  it("keeps a null deadline null rather than inventing one", () => {
    // Null means "AI turn, no countdown applies" — not missing data.
    const room = makeRoom([makePlayer({ id: "p1", isHost: true })]);
    const game = makeGameState([playerState({ id: "p1" })], {
      turnDeadline: undefined,
    });

    const view = toAdminRoomView(room, game, NOW);

    expect(view.game?.turnDeadline).toBeNull();
    expect(view.game?.msRemaining).toBeNull();
  });

  it("reports a negative remaining time once the deadline has passed", () => {
    const room = makeRoom([makePlayer({ id: "p1", isHost: true })]);
    const game = makeGameState([playerState({ id: "p1" })], {
      turnDeadline: NOW - 8_000,
    });

    expect(toAdminRoomView(room, game, NOW).game?.msRemaining).toBe(-8_000);
  });

  it("carries melds and their card count, which are public information", () => {
    const room = makeRoom([makePlayer({ id: "p1", isHost: true })]);
    const melds = [
      [
        { rank: "7", suit: "HEART", id: "c1" },
        { rank: "8", suit: "HEART", id: "c2" },
      ],
      [{ rank: "9", suit: "SPADE", id: "c3" }],
    ] as unknown as PlayerState["melds"];
    const game = makeGameState([
      playerState({ id: "p1", hasOpened: true, melds, handSize: 9 }),
    ]);

    const view = toAdminRoomView(room, game, NOW);

    expect(view.players[0].melds).toHaveLength(2);
    expect(view.players[0].meldCardCount).toBe(3);
    expect(view.players[0].hasOpened).toBe(true);
    expect(view.players[0].handSize).toBe(9);
  });

  it("never exposes hand contents", () => {
    const room = makeRoom([makePlayer({ id: "p1", isHost: true })]);
    const game = makeGameState([playerState({ id: "p1", handSize: 11 })]);

    const serialized = JSON.stringify(toAdminRoomView(room, game, NOW));

    expect(serialized).not.toContain("myHand");
    expect(serialized).not.toContain("drewFinishingCard");
    // The only hand-shaped thing allowed through is a size.
    expect(serialized).toContain('"handSize":11');
  });

  it("counts connected players and humans separately", () => {
    const room = makeRoom([
      makePlayer({ id: "p1", isHost: true }),
      makePlayer({ id: "p2", isConnected: false }),
      makePlayer({ id: "bot1", isBot: true, botDifficulty: "expert" }),
    ]);

    const view = toAdminRoomView(room, null, NOW);

    expect(view.connectedPlayers).toBe(2);
    expect(view.humanPlayers).toBe(1);
    expect(view.players.find((p) => p.id === "bot1")?.botDifficulty).toBe(
      "expert",
    );
  });

  it("reports idle time from the last recorded activity", () => {
    const room = makeRoom([makePlayer({ id: "p1", isHost: true })]);
    room.lastActivityAt = NOW - 42_000;

    expect(toAdminRoomView(room, null, NOW).idleSeconds).toBe(42);
  });

  it("never reports negative idle time if the clock is behind", () => {
    const room = makeRoom([makePlayer({ id: "p1", isHost: true })]);
    room.lastActivityAt = NOW + 5_000;

    expect(toAdminRoomView(room, null, NOW).idleSeconds).toBe(0);
  });

  it("tolerates a player the game state does not know about", () => {
    // A player who joined after the snapshot, or a bot seat.
    const room = makeRoom([
      makePlayer({ id: "p1", isHost: true }),
      makePlayer({ id: "late", name: "Late" }),
    ]);
    const game = makeGameState([playerState({ id: "p1" })]);

    const view = toAdminRoomView(room, game, NOW);
    const late = view.players.find((p) => p.id === "late");

    expect(late).toMatchObject({ handSize: 0, hasOpened: false, score: 0 });
    // Falls back to the roster index rather than -1.
    expect(late?.seat).toBe(1);
  });
});
