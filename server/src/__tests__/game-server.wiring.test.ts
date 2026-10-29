// server/src/__tests__/game-server.wiring.test.ts
//
// Real-wiring integration test for GameServer. Nothing below the socket.io
// boundary is mocked: GameServer, RoomManager, ServerGameState, ServerAIManager,
// RemiGameStateAdapter and ai-task-data are all the production implementations.
// Only the socket.io `io` object and the connected sockets are faked, and the AI
// worker pool is disabled (SKIP_AI_POOL) so the in-process AIPlayer path runs.
//
// The point is to exercise the full path — CREATE_ROOM -> ADD_BOT -> START_GAME
// -> checkAndRunAITurn -> runAITurn -> ServerAIManager -> RemiGameStateAdapter ->
// ServerGameState -> broadcastGameState — for a complete AI-driven round and
// assert the invariants that index/id and broadcast drift would break.
//
// env.ts caches process.env at module load, so the secret and pool flag must be
// set before game-server (and therefore env.ts) is required.
process.env.JWT_SECRET = "test-secret-key-do-not-use-in-prod-1234567890";
process.env.SKIP_AI_POOL = "true";

const { GameServer } = require("../game-server");
const {
  SocketEvent,
  getNumDecks,
  decodeGameState,
  decodeGameStateDelta,
  isEncodedGameState,
  isEncodedGameStateDelta,
  cardsInState,
} = require("../../../shared");

export {};

/** A capture of any outgoing broadcast (global `io.emit` or `io.to(room).emit`). */
interface Broadcast {
  room: string | null;
  event: string;
  data: any;
}

interface EmittedEvent {
  event: string;
  args: any[];
}

interface Emitter {
  emit(event: string, data?: any): boolean;
}

interface FakeSocket {
  id: string;
  data: Record<string, any>;
  handlers: Map<string, (...args: any[]) => any>;
  emitted: EmittedEvent[];
  joined: Set<string>;
  join(room: string): void;
  leave(room: string): void;
  emit(event: string, ...args: any[]): boolean;
  on(event: string, handler: (...args: any[]) => any): FakeSocket;
  to(room: string): Emitter;
  broadcast: { to(room: string): Emitter };
}

/**
 * Builds the minimal fake of the socket.io boundary that GameServer actually
 * touches: `io.on("connection")`, `io.to(room).emit`, `io.emit`,
 * `io.sockets.sockets.get/forEach/values`. Every broadcast is recorded so the
 * test can inspect the exact GameStateUpdate stream a real client would see.
 */
function createHarness() {
  const broadcasts: Broadcast[] = [];
  const socketsById = new Map<string, FakeSocket>();
  let connectionHandler: ((socket: FakeSocket) => void) | undefined;

  const emitter = (room: string | null): Emitter => ({
    emit(event: string, data?: any): boolean {
      broadcasts.push({ room, event, data });
      return true;
    },
  });

  const io = {
    on(event: string, handler: (socket: FakeSocket) => void) {
      if (event === "connection") connectionHandler = handler;
      return io;
    },
    to(room: string): Emitter {
      return emitter(room);
    },
    emit(event: string, data?: any): boolean {
      broadcasts.push({ room: null, event, data });
      return true;
    },
    sockets: {
      sockets: {
        get: (id: string) => socketsById.get(id),
        forEach: (cb: (s: FakeSocket) => void) => {
          socketsById.forEach((s) => cb(s));
        },
        values: () => socketsById.values(),
      },
      adapter: { rooms: new Map<string, Set<string>>() },
    },
  };

  function makeSocket(id: string): FakeSocket {
    const handlers = new Map<string, (...args: any[]) => any>();
    const emitted: EmittedEvent[] = [];
    const socket: FakeSocket = {
      id,
      data: {},
      handlers,
      emitted,
      joined: new Set<string>(),
      join(room: string): void {
        socket.joined.add(room);
      },
      leave(room: string): void {
        socket.joined.delete(room);
      },
      emit(event: string, ...args: any[]): boolean {
        // Snapshot at emit time, mirroring what Socket.IO does on the wire.
        // Some payloads (MY_HAND_UPDATE) carry live arrays that the game
        // mutates afterwards; storing them by reference would rewrite history.
        const snapshot = args.map((arg) =>
          arg && typeof arg === "object"
            ? JSON.parse(JSON.stringify(arg))
            : arg,
        );
        emitted.push({ event, args: snapshot });
        return true;
      },
      on(event: string, handler: (...args: any[]) => any): FakeSocket {
        handlers.set(event, handler);
        return socket;
      },
      to(room: string): Emitter {
        return emitter(room);
      },
      broadcast: {
        to(room: string): Emitter {
          return emitter(room);
        },
      },
    };
    socketsById.set(id, socket);
    return socket;
  }

  return {
    io,
    broadcasts,
    makeSocket,
    get connectionHandler(): (socket: FakeSocket) => void {
      return connectionHandler!;
    },
  };
}

async function waitFor(
  predicate: () => boolean,
  timeoutMs: number,
  label: string,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${label}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

describe("GameServer real wiring: one AI-driven round", () => {
  jest.setTimeout(120_000);

  let gs: any;
  let h: ReturnType<typeof createHarness>;

  afterEach(() => {
    if (gs) {
      gs.destroy();
      gs = undefined;
    }
  });

  test("keeps index/id mapping, card conservation, broadcast versions and hand sizes consistent", async () => {
    h = createHarness();
    gs = new GameServer(h.io, true);

    // ── Connect a single (host) socket through the real connection handler ──
    const host = h.makeSocket("socket-host");
    h.connectionHandler(host);

    // ── 1. CREATE_ROOM (real handleCreateRoom + real RoomManager/Room) ──
    const createRoom = host.handlers.get(SocketEvent.CREATE_ROOM);
    expect(createRoom).toBeDefined();
    await createRoom!({
      playerName: "Host",
      maxPlayers: 4,
      isPrivate: false,
    });

    const createdEvent = host.emitted.find(
      (e) => e.event === SocketEvent.ROOM_CREATED,
    );
    expect(createdEvent).toBeDefined();
    const roomId: string = createdEvent!.args[0].roomId;
    expect(typeof roomId).toBe("string");

    // ── 2. ADD_BOT x2 (real handleAddBot + real Room.addPlayer) ──
    const addBot = host.handlers.get(SocketEvent.ADD_BOT);
    expect(addBot).toBeDefined();
    const botIds: string[] = [];
    for (const botName of ["Bot One", "Bot Two"]) {
      let ack: any;
      await addBot!({ botName, botDifficulty: "EXPERT" }, (r: any) => {
        ack = r;
      });
      expect(ack?.success).toBe(true);
      botIds.push(ack.bot.id);
    }

    // ── 3. START_GAME (real handleStartGame -> startGame -> checkAndRunAITurn) ──
    const startGame = host.handlers.get(SocketEvent.START_GAME);
    expect(startGame).toBeDefined();
    await startGame!({ totalRounds: 5 });

    expect(h.broadcasts.some((b) => b.event === SocketEvent.GAME_STARTED)).toBe(
      true,
    );
    const roundStarted = h.broadcasts.find(
      (b) => b.event === SocketEvent.ROUND_STARTED,
    );
    expect(roundStarted?.data).toMatchObject({ round: 1 });

    // State was created from the real room's player order.
    const gameState = gs.gameStates.get(roomId);
    expect(gameState).toBeDefined();
    const playerOrder: string[] = gameState.playerOrderIds;
    expect(playerOrder).toEqual(["socket-host", ...botIds]);

    const deckSize = 54 * getNumDecks(playerOrder.length);
    const processing: Map<string, boolean> = gs.processingTurn;

    // ── Invariant helpers ───────────────────────────────────────────────

    // Every physical card is in exactly one of hand / meld / discard /
    // finishing card, and together with the draw pile they account for the
    // whole shoe. A duplicate id means a card was cloned into two places.
    const cardIdsInPlay = (): string[] => {
      const ids: string[] = [];
      for (const pid of playerOrder) {
        for (const c of gameState.getPlayerHandCopy(pid)) ids.push(c.id);
        for (const meld of gameState.ai.getPlayerMelds(pid)) {
          for (const c of meld) ids.push(c.id);
        }
      }
      for (const c of gameState.getDiscardPileCopy()) ids.push(c.id);
      const finishing = gameState.ai.getFinishingCard();
      if (finishing) ids.push(finishing.id);
      return ids;
    };

    const assertCardConservation = (): void => {
      const ids = cardIdsInPlay();
      expect(new Set(ids).size).toBe(ids.length); // no card exists twice
      expect(ids.length + gameState.ai.getDrawPileSize()).toBe(deckSize);
    };

    const assertHandSizesSane = (): void => {
      for (const pid of playerOrder) {
        const size = gameState.getPlayerHandCopy(pid).length;
        // 15 to start (+1 for the dealer) => a drawn hand can reach 16.
        expect(size).toBeGreaterThanOrEqual(0);
        expect(size).toBeLessThanOrEqual(16);
      }
    };

    // ── Drive a full round. The connected host is a human seat, so
    //    checkAndRunAITurn stops when the turn returns to it. Kicking
    //    runAITurn each time lets the real AI chain play every seat. ──
    const TURN_CAP = 200;
    let iterations = 0;

    while (!gameState.isRoundOver().roundOver && iterations < TURN_CAP) {
      iterations++;
      (gs as any).roomHandlers.runAITurn(roomId);
      await waitFor(
        () =>
          processing.get(roomId) === false || gameState.isRoundOver().roundOver,
        30_000,
        "AI turn chain to settle",
      );

      assertCardConservation();
      assertHandSizesSane();

      const index = gameState.currentPlayerIndexValue;
      expect(playerOrder[index]).toBe(gameState.playerOrderIds[index]);
    }

    // Terminated within the bound rather than limping on.
    expect(iterations).toBeLessThan(TURN_CAP);

    const over = gameState.isRoundOver();
    expect(over.roundOver).toBe(true);
    expect(playerOrder).toContain(over.winner);
    expect(gameState.hasPlayerOpened(over.winner!)).toBe(true);

    // handleRoundEnd runs on the next microtask after the winning turn, so
    // wait for its broadcast before inspecting it.
    await waitFor(
      () => h.broadcasts.some((b) => b.event === SocketEvent.ROUND_ENDED),
      5_000,
      "ROUND_ENDED broadcast",
    );
    const roundEnded = h.broadcasts.find(
      (b) => b.event === SocketEvent.ROUND_ENDED,
    )!;
    expect(roundEnded.data.round).toBe(1);
    expect(roundEnded.data.winner.id).toBe(over.winner);
    // Every player appears in the round score payload exactly once.
    expect(
      roundEnded.data.roundScores.map((s: any) => s.playerId).sort(),
    ).toEqual([...playerOrder].sort());

    // ── Broadcast invariants over the whole round ───────────────────────
    //
    // Broadcasts are wire-encoded with a cumulative card dictionary, so decode
    // them in the exact order a client receives them, sharing one dictionary.
    const cardCache = new Map<string, any>();
    const updates: any[] = [];
    const deltas: any[] = [];
    const encodedDeltas: any[] = [];
    const encodedUpdates: any[] = [];
    /** Every state payload in wire order, with whether it was encoded. */
    const wireLog: Array<{ encoded: boolean; cards: number }> = [];

    for (const b of h.broadcasts) {
      if (b.event === SocketEvent.GAME_STATE_UPDATE) {
        const encoded = isEncodedGameState(b.data);
        wireLog.push({ encoded, cards: encoded ? b.data.cards.length : 0 });
        if (encoded) {
          const decoded = decodeGameState(b.data, { cardCache });
          for (const c of decoded.newCards) cardCache.set(c.id, c);
          encodedUpdates.push(b.data);
          updates.push(decoded.value);
        } else {
          for (const c of cardsInState(b.data)) cardCache.set(c.id, c);
          encodedUpdates.push(b.data);
          updates.push(b.data);
        }
      } else if (b.event === SocketEvent.GAME_STATE_DELTA) {
        const encoded = isEncodedGameStateDelta(b.data);
        wireLog.push({ encoded, cards: encoded ? b.data.cards.length : 0 });
        if (encoded) {
          const decoded = decodeGameStateDelta(b.data, { cardCache });
          for (const c of decoded.newCards) cardCache.set(c.id, c);
          encodedDeltas.push(b.data);
          deltas.push(decoded.value);
        } else {
          const delta = b.data;
          for (const c of cardsInState({
            players: delta.changedPlayers,
            discardPileTop: delta.discardPileTop,
          })) {
            cardCache.set(c.id, c);
          }
          encodedDeltas.push(b.data);
          deltas.push(delta);
        }
      }
    }

    expect(updates.length).toBeGreaterThan(1);

    // ── Wire form ───────────────────────────────────────────────────────
    // The first state payload of a game is plain (an encoded payload has to
    // carry the whole dictionary, which is larger), and every later one is
    // incremental.
    expect(wireLog.length).toBeGreaterThan(2);
    expect(wireLog[0].encoded).toBe(false);
    expect(wireLog.slice(1).every((entry: any) => entry.encoded)).toBe(true);
    // Only that first payload can carry a full dictionary.
    expect(wireLog[0].cards).toBe(0);

    // ── T2-1: AI sub-steps use lightweight deltas, not full states ───────
    expect(deltas.length).toBeGreaterThan(0);
    for (const encoded of encodedDeltas) {
      // Deltas are wire-encoded: `delta` holds the shared scalars, the
      // changed player is a compact entry and cards live in a dictionary.
      expect(encoded.format).toBe("d1");
      expect(encoded.changedPlayers).toBeDefined();
      expect(encoded.changedPlayers[0].id).toBeDefined();
      expect(encoded.delta.currentPlayerId).toBeDefined();
      // It never carries other players' entries or a hand.
      expect((encoded as any).players).toBeUndefined();
      expect((encoded as any).myHand).toBeUndefined();
    }
    const avgBytes = (xs: any[]): number =>
      xs.reduce((sum, x) => sum + JSON.stringify(x).length, 0) / xs.length;
    // Deltas must be materially smaller than full public updates.
    expect(avgBytes(encodedDeltas)).toBeLessThan(avgBytes(encodedUpdates));

    // version is strictly non-decreasing, and the round actually changed state.
    for (let i = 1; i < updates.length; i++) {
      expect(updates[i].version).toBeGreaterThanOrEqual(updates[i - 1].version);
    }
    expect(updates[updates.length - 1].version).toBeGreaterThan(
      updates[0].version,
    );

    // currentPlayerId always matches playerOrder[turnNumber % n] (round 1),
    // i.e. the turn cycles deterministically through every seat.
    for (const update of updates) {
      if (update.currentRound !== 1) continue;
      const expected = playerOrder[update.turnNumber % playerOrder.length];
      expect(update.currentPlayerId).toBe(expected);
    }
    const seenInBroadcasts = new Set(updates.map((u) => u.currentPlayerId));
    for (const pid of playerOrder) {
      expect(seenInBroadcasts.has(pid)).toBe(true);
    }

    // The connected host received private hand updates. Hand updates are only
    // emitted when that player's own hand changed, so the last one may lag the
    // last public broadcast — but every hand update must match the public
    // `handSize` from the broadcast carrying the same version.
    const hostHandUpdates = host.emitted.filter(
      (e) => e.event === SocketEvent.MY_HAND_UPDATE,
    );
    expect(hostHandUpdates.length).toBeGreaterThan(0);

    const updatesByVersion = new Map(
      updates.map((u) => [u.version, u] as const),
    );
    for (const entry of hostHandUpdates) {
      const hand = entry.args[0];
      const publicAtSameVersion = updatesByVersion.get(hand.version);
      expect(publicAtSameVersion).toBeDefined();
      const hostAtSameVersion = publicAtSameVersion.players.find(
        (p: any) => p.id === "socket-host",
      );
      expect(hand.myHand.length).toBe(hostAtSameVersion.handSize);
    }

    // Never ahead of the public state.
    const lastHand = hostHandUpdates[hostHandUpdates.length - 1].args[0];
    expect(lastHand.version).toBeLessThanOrEqual(
      updates[updates.length - 1].version,
    );
  });
});
