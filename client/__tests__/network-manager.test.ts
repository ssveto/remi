// client/__tests__/network-manager.test.ts
//
// Replaces the previously-excluded (dead) network_multiplayer.test.ts. This
// suite imports no Phaser and runs under the ESM preset. It exercises the
// client network layer: connect/reject, room state bookkeeping, action gating,
// server-event forwarding, the hand-cache fallback, and teardown.
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import { SocketEvent, encodeGameState } from "../../shared";
import type { GameStateUpdate } from "../../shared/types/socket-events";
import type { NetworkManager as NetworkManagerType } from "../lib/network-manager";

// The client runs under ts-jest's ESM preset, where plain jest.mock does not
// intercept ESM imports — jest.unstable_mockModule + a dynamic import is
// required. The holder is read lazily by the factory.
const mockHolder: { socket: FakeSocket | null } = { socket: null };

jest.unstable_mockModule("socket.io-client", () => ({
  io: jest.fn(() => mockHolder.socket),
}));

let NetworkManager: typeof import("../lib/network-manager").NetworkManager;

beforeAll(async () => {
  ({ NetworkManager } = await import("../lib/network-manager"));
});

class FakeSocket {
  connected = false;
  emitted: Array<{ event: string; args: any[] }> = [];
  private handlers = new Map<string, Function[]>();
  private managerHandlers = new Map<string, Function[]>();

  io = {
    on: (event: string, cb: Function) => {
      if (!this.managerHandlers.has(event)) this.managerHandlers.set(event, []);
      this.managerHandlers.get(event)!.push(cb);
      return this.io;
    },
  };

  on(event: string, cb: Function): this {
    if (!this.handlers.has(event)) this.handlers.set(event, []);
    this.handlers.get(event)!.push(cb);
    return this;
  }

  off(event: string, cb?: Function): this {
    if (!cb) {
      this.handlers.delete(event);
      return this;
    }
    const list = this.handlers.get(event) ?? [];
    const idx = list.indexOf(cb);
    if (idx !== -1) list.splice(idx, 1);
    return this;
  }

  emit(event: string, ...args: any[]): this {
    this.emitted.push({ event, args });
    // Hosts often pass an ack callback as the last argument.
    const maybeCb = args[args.length - 1];
    if (typeof maybeCb === "function") maybeCb();
    return this;
  }

  disconnect(): void {
    this.connected = false;
  }

  connect(): this {
    this.connectCalls++;
    this.connected = true;
    return this;
  }

  connectCalls = 0;

  removeAllListeners(): void {
    this.handlers.clear();
  }

  fire(event: string, ...args: any[]): void {
    (this.handlers.get(event) ?? []).forEach((cb) => cb(...args));
  }

  fireManager(event: string, ...args: any[]): void {
    (this.managerHandlers.get(event) ?? []).forEach((cb) => cb(...args));
  }

  emissions(event: string): any[][] {
    return this.emitted.filter((e) => e.event === event).map((e) => e.args);
  }
}

function installLocalStorage(seed: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(seed));
  (globalThis as any).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
  };
  return store;
}

async function connectedManager(): Promise<{
  net: NetworkManagerType;
  socket: FakeSocket;
}> {
  const net = new NetworkManager();
  const connectPromise = net.connect("http://test.local");
  const socket = mockHolder.socket!;
  socket.connected = true;
  socket.fire("connect");
  await connectPromise;
  return { net, socket };
}

describe("NetworkManager", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    // Error paths intentionally log; keep the test output readable.
    jest.spyOn(console, "error").mockImplementation(() => {});
    installLocalStorage();
    mockHolder.socket = new FakeSocket();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  describe("connection lifecycle", () => {
    it("resolves on connect and reports connected", async () => {
      const { net } = await connectedManager();
      expect(net.getConnectionStatus()).toBe("connected");
    });

    it("rejects on connect_error and reports disconnected", async () => {
      const net = new NetworkManager();
      const promise = net.connect("http://test.local");
      const error = new Error("boom");
      mockHolder.socket!.fire("connect_error", error);
      await expect(promise).rejects.toBe(error);
      expect(net.getConnectionStatus()).toBe("disconnected");
    });

    it("reports reconnecting after a reconnect_attempt", async () => {
      const { net, socket } = await connectedManager();
      net.disconnect(); // isConnected=false, socket released
      socket.fireManager("reconnect_attempt", 2);
      expect(net.getConnectionStatus()).toBe("reconnecting");
    });

    it("emits a structured connection_state on connect", async () => {
      const net = new NetworkManager();
      const states: Array<{ status: string; attempt?: number }> = [];
      net.on("connection_state", (s: any) => states.push(s));

      const promise = net.connect("http://test.local");
      const socket = mockHolder.socket!;
      socket.connected = true;
      socket.fire("connect");
      await promise;

      expect(states).toContainEqual({ status: "connected" });
    });

    it("reports disconnected (with a retry hook) after reconnect_failed", async () => {
      const { net, socket } = await connectedManager();
      const states: Array<{ status: string }> = [];
      net.on("connection_state", (s: any) => states.push(s));

      socket.connected = false;
      socket.fire("disconnect", "transport close");
      socket.fireManager("reconnect_failed");

      expect(net.getConnectionStatus()).toBe("disconnected");
      expect(states.some((s) => s.status === "disconnected")).toBe(true);
      // The socket must stay alive so retryConnection can revive it.
      expect(net.emitToServer("anything")).toBe(false);
    });

    it("retryConnection forces an immediate socket reconnect", async () => {
      const { net, socket } = await connectedManager();
      socket.connected = false;
      socket.fire("disconnect", "transport close");

      net.retryConnection();

      expect(socket.connectCalls).toBe(1);
    });
  });

  describe("room state bookkeeping", () => {
    it("createRoom emits CREATE_ROOM with the request payload", async () => {
      const { net, socket } = await connectedManager();
      net.createRoom("Alice", 4, true);
      expect(socket.emissions(SocketEvent.CREATE_ROOM)).toEqual([
        [{ playerName: "Alice", maxPlayers: 4, isPrivate: true }],
      ]);
    });

    it("ROOM_JOINED stores room/player id and forwards the event", async () => {
      const { net, socket } = await connectedManager();
      const forwarded = jest.fn();
      net.on(SocketEvent.ROOM_JOINED, forwarded);

      socket.fire(SocketEvent.ROOM_JOINED, {
        roomId: "ROOM1",
        playerId: "player-1",
        sessionToken: "tok",
      });

      expect(net.getRoomId()).toBe("ROOM1");
      expect(net.getPlayerId()).toBe("player-1");
      expect(forwarded).toHaveBeenCalledWith(
        expect.objectContaining({ roomId: "ROOM1", playerId: "player-1" }),
      );
    });

    it("requestRoomState asks the server to resend the live room", async () => {
      const { net, socket } = await connectedManager();
      net.createRoom("Alice", 4, false);
      socket.fire(SocketEvent.ROOM_CREATED, {
        roomId: "ROOM1",
        playerId: "player-1",
        sessionToken: "tok",
      });

      net.requestRoomState();

      expect(socket.emissions(SocketEvent.REJOIN_ROOM)).toEqual([
        [
          {
            roomId: "ROOM1",
            playerId: "player-1",
            playerName: "Alice",
            sessionToken: "tok",
          },
        ],
      ]);
    });

    it("requestRoomState falls back to storage when the manager is empty", async () => {
      const { net, socket } = await connectedManager();
      installLocalStorage({
        currentRoomId: "STORED",
        playerId: "player-stored",
        playerName: "Stored",
        sessionToken: "stored-tok",
      });

      net.requestRoomState();

      expect(socket.emissions(SocketEvent.REJOIN_ROOM)).toEqual([
        [
          {
            roomId: "STORED",
            playerId: "player-stored",
            playerName: "Stored",
            sessionToken: "stored-tok",
          },
        ],
      ]);
    });

    it("requestRoomState does nothing without a room", async () => {
      const { net, socket } = await connectedManager();
      net.requestRoomState();
      expect(socket.emissions(SocketEvent.REJOIN_ROOM)).toEqual([]);
    });
  });

  describe("game action gating", () => {
    it("blocks game actions before joining a room and emits a local error", async () => {
      const { net, socket } = await connectedManager();
      const errors: any[] = [];
      net.on(SocketEvent.ERROR, (e: any) => errors.push(e));

      net.drawCard("req-1");

      expect(socket.emissions(SocketEvent.DRAW_CARD)).toHaveLength(0);
      expect(errors[0]?.code).toBe("NETWORK_DISCONNECTED");
    });

    it("emits DRAW_CARD once the player is in a room", async () => {
      const { net, socket } = await connectedManager();
      socket.fire(SocketEvent.ROOM_JOINED, { roomId: "ROOM1", playerId: "p1" });

      const ok = net.drawCard("req-1");

      expect(ok).toBe("sent");
      // The room and player are derived server-side; only the correlation id
      // travels with the action.
      expect(socket.emissions(SocketEvent.DRAW_CARD)).toEqual([
        [{ requestId: "req-1" }],
      ]);
    });

    it("emits DISCARD_CARD, LAY_MELDS, SKIP_MELD and ADD_TO_MELD with the right payloads", async () => {
      const { net, socket } = await connectedManager();
      socket.fire(SocketEvent.ROOM_JOINED, { roomId: "ROOM1", playerId: "p1" });

      net.discardCard("req-1", "card-9");
      net.layMelds("req-2", [["a", "b", "c"]]);
      net.skipMeld("req-3");
      net.addCardToMeld("req-4", "card-9", "owner-2", 1);

      expect(socket.emissions(SocketEvent.DISCARD_CARD)).toEqual([
        [{ requestId: "req-1", cardId: "card-9" }],
      ]);
      expect(socket.emissions(SocketEvent.LAY_MELDS)).toEqual([
        [{ requestId: "req-2", melds: [["a", "b", "c"]] }],
      ]);
      expect(socket.emissions(SocketEvent.SKIP_MELD)).toEqual([
        [{ requestId: "req-3" }],
      ]);
      expect(socket.emissions(SocketEvent.ADD_TO_MELD)).toEqual([
        [
          {
            requestId: "req-4",
            cardId: "card-9",
            meldOwner: "owner-2",
            meldIndex: 1,
          },
        ],
      ]);
    });

    it("emits UNDO_SPECIAL_DRAW with the room id", async () => {
      const { net, socket } = await connectedManager();
      socket.fire(SocketEvent.ROOM_JOINED, { roomId: "ROOM1", playerId: "p1" });

      net.undoSpecialDraw("req-9");

      expect(socket.emissions(SocketEvent.UNDO_SPECIAL_DRAW)).toEqual([
        [{ requestId: "req-9" }],
      ]);
    });
  });

  describe("intent queue", () => {
    it("holds one action while offline and replays it on reconnect", async () => {
      const { net, socket } = await connectedManager();
      socket.fire(SocketEvent.ROOM_JOINED, { roomId: "ROOM1", playerId: "p1" });

      // Socket drops.
      socket.connected = false;
      socket.fire("disconnect", "transport close");

      const ack = jest.fn();
      const result = net.discardCard("req-offline", "card-9", ack);

      expect(result).toBe("queued");
      expect(net.hasPendingIntent()).toBe(true);
      expect(socket.emissions(SocketEvent.DISCARD_CARD)).toHaveLength(0);

      // Reconnect: the queued intent goes out with its original request id.
      socket.connected = true;
      socket.fire("connect");

      expect(net.hasPendingIntent()).toBe(false);
      const sent = socket.emissions(SocketEvent.DISCARD_CARD);
      expect(sent).toHaveLength(1);
      expect(sent[0][0]).toEqual({
        requestId: "req-offline",
        cardId: "card-9",
      });

      // The stored callback still receives the ack.
      (sent[0][1] as (a: unknown) => void)({
        requestId: "req-offline",
        ok: true,
      });
      expect(ack).toHaveBeenCalledWith(expect.objectContaining({ ok: true }));
    });

    it("refuses a second action while one is already queued", async () => {
      const { net, socket } = await connectedManager();
      socket.fire(SocketEvent.ROOM_JOINED, { roomId: "ROOM1", playerId: "p1" });
      socket.connected = false;
      socket.fire("disconnect", "transport close");

      net.drawCard("req-1");
      const second = net.discardCard("req-2", "card-9");

      expect(second).toBe("rejected");
      expect(net.hasPendingIntent()).toBe(true);
    });

    it("drops an intent that has been waiting too long", async () => {
      const { net, socket } = await connectedManager();
      socket.fire(SocketEvent.ROOM_JOINED, { roomId: "ROOM1", playerId: "p1" });
      socket.connected = false;
      socket.fire("disconnect", "transport close");

      const errors: any[] = [];
      net.on(SocketEvent.ERROR, (e: any) => errors.push(e));

      net.drawCard("req-old");
      // Advance past the intent TTL.
      const realNow = Date.now;
      const now = realNow();
      Date.now = () => now + 20_000;
      try {
        socket.connected = true;
        socket.fire("connect");
      } finally {
        Date.now = realNow;
      }

      expect(socket.emissions(SocketEvent.DRAW_CARD)).toHaveLength(0);
      expect(net.hasPendingIntent()).toBe(false);
      expect(errors.at(-1)?.code).toBe("ACK_TIMEOUT");
    });

    it("replays after ROOM_JOINED when reconnect maps the player first", async () => {
      const { net, socket } = await connectedManager();
      socket.fire(SocketEvent.ROOM_JOINED, { roomId: "ROOM1", playerId: "p1" });
      socket.connected = false;
      socket.fire("disconnect", "transport close");

      // Offline action never leaves.
      net.skipMeld("req-rejoin");
      expect(socket.emissions(SocketEvent.SKIP_MELD)).toHaveLength(0);

      // Reconnect: connect fires before the server knows who we are.
      socket.connected = true;
      socket.fire("connect");
      socket.fire(SocketEvent.ROOM_JOINED, {
        roomId: "ROOM1",
        playerId: "p1",
      });

      expect(socket.emissions(SocketEvent.SKIP_MELD)).toHaveLength(1);
    });
  });

  describe("server-event forwarding", () => {
    it("forwards GAME_STATE_UPDATE to internal listeners", async () => {
      const { net, socket } = await connectedManager();
      const received = jest.fn();
      net.on(SocketEvent.GAME_STATE_UPDATE, received);

      const state = {
        phase: "DRAW",
        players: [],
        currentPlayerId: "p1",
      } as any;
      socket.fire(SocketEvent.GAME_STATE_UPDATE, state);

      expect(received).toHaveBeenCalledWith(state);
      expect(net.getLastGameState()).toBe(state);
    });

    it("keeps the hand as a separate slice instead of patching it into state", async () => {
      const { net, socket } = await connectedManager();
      const received = jest.fn();
      net.on(SocketEvent.GAME_STATE_UPDATE, received);

      const hand = [{ id: "h1", suit: "HEART", value: 5, isFaceUp: true }];
      socket.fire(SocketEvent.MY_HAND_UPDATE, {
        myHand: hand,
        drewFinishingCard: true,
        version: 3,
      });

      // State arrives without a private hand → it must stay absent, so what we
      // cache is exactly what the server said.
      const state: any = { phase: "DRAW", players: [], currentPlayerId: "p1" };
      socket.fire(SocketEvent.GAME_STATE_UPDATE, state);

      expect(received).toHaveBeenCalledTimes(1);
      expect((received.mock.calls[0][0] as any).myHand).toBeUndefined();
      expect(net.getLastHand()).toEqual({
        myHand: hand,
        drewFinishingCard: true,
        version: 3,
      });
    });
  });

  describe("wire decoding", () => {
    function card(id: string) {
      return { id, suit: "HEART" as const, value: 10, isFaceUp: true };
    }

    function state(version: number): GameStateUpdate {
      return {
        currentPlayerId: "p1",
        currentPlayerName: "P1",
        phase: "MELD" as GameStateUpdate["phase"],
        cumulativeScores: [],
        version,
        currentRound: 1,
        totalRounds: 3,
        players: [
          {
            id: "p1",
            name: "P1",
            handSize: 1,
            hasOpened: true,
            melds: [[card("m1"), card("m2"), card("m3")]],
            isCurrentPlayer: true,
            isConnected: true,
            score: 0,
            predictionStreak: 0,
            avatarUrl: "/a/p1.webp",
          },
        ],
        drawPileSize: 40,
        discardPileTop: card("d1"),
        finishingCard: null,
        finishingCardDrawn: false,
        predictionRevealed: false,
        turnNumber: 1,
        gameStartTime: 0,
      };
    }

    it("decodes encoded state and reuses the card dictionary", async () => {
      const { net, socket } = await connectedManager();
      const received: any[] = [];
      net.on(SocketEvent.GAME_STATE_UPDATE, (s: any) => received.push(s));

      const first = encodeGameState(state(1), { full: true });
      socket.fire(SocketEvent.GAME_STATE_UPDATE, first);

      expect(received[0].version).toBe(1);
      expect(received[0].players[0].melds[0][0]).toEqual(card("m1"));
      expect(received[0].players[0].avatarUrl).toBe("/a/p1.webp");

      // A later broadcast carries no card definitions and no avatar.
      const second = encodeGameState(state(2), {
        knownCards: new Set(first.cards.map((c) => c.id)),
        includeAvatars: false,
      });
      expect(second.cards).toHaveLength(0);
      socket.fire(SocketEvent.GAME_STATE_UPDATE, second);

      expect(received[1].version).toBe(2);
      expect(received[1].players[0].melds[0][2]).toEqual(card("m3"));
      expect(received[1].players[0].avatarUrl).toBe("/a/p1.webp");
    });

    it("forwards GAME_SYNC as one payload with the private hand", async () => {
      const { net, socket } = await connectedManager();
      const received: any[] = [];
      net.on(SocketEvent.GAME_SYNC, (p: any) => received.push(p));

      const hand = [card("h1")];
      // The sync is one encoded payload: full dictionary, private hand included.
      const syncState = {
        ...state(5),
        // The server sends this flag with the state, and the client has to
        // surface it from the same payload as the hand.
        drewFinishingCard: true,
      };
      const encoded = encodeGameState(syncState, {
        full: true,
        myHand: hand,
      });
      socket.fire(SocketEvent.GAME_SYNC, encoded);

      expect(received).toHaveLength(1);
      expect(received[0].state.players[0].id).toBe("p1");
      expect(received[0].state.myHand).toEqual(hand);
      expect(received[0].hand.myHand).toEqual(hand);
      // The cached slices are available for a scene restart.
      expect(net.getLastGameState()!.version).toBe(5);
      expect(net.getLastHand()!.drewFinishingCard).toBe(true);
    });

    it("asks for a resync when the dictionary has drifted", async () => {
      const { net, socket } = await connectedManager();
      const resync = jest.fn();
      net.on("sync_required", resync);

      const encoded = encodeGameState(state(1), { full: true });
      encoded.players[0].melds[0][0] = "unknown-id";
      socket.fire(SocketEvent.GAME_STATE_UPDATE, encoded);

      expect(resync).toHaveBeenCalledTimes(1);
    });
  });

  describe("leave & disconnect", () => {
    it("leaveRoom emits LEAVE_ROOM and clears local state", async () => {
      const { net, socket } = await connectedManager();
      socket.fire(SocketEvent.ROOM_JOINED, { roomId: "ROOM1", playerId: "p1" });

      await net.leaveRoom();

      const emissions = socket.emissions(SocketEvent.LEAVE_ROOM);
      expect(emissions).toHaveLength(1);
      expect(emissions[0][0]).toEqual({ roomId: "ROOM1" });
      expect(typeof emissions[0][1]).toBe("function"); // ack callback
      expect(net.getRoomId()).toBeNull();
      expect(net.getPlayerId()).toBeNull();
      expect(localStorage.getItem("currentRoomId")).toBeNull();
    });

    it("disconnect tears down the socket and clears cached state", async () => {
      const { net, socket } = await connectedManager();
      socket.fire(SocketEvent.ROOM_JOINED, { roomId: "ROOM1", playerId: "p1" });
      socket.fire(SocketEvent.GAME_STATE_UPDATE, {
        phase: "DRAW",
        players: [],
      });

      net.disconnect();

      expect(net.getRoomId()).toBeNull();
      expect(net.getPlayerId()).toBeNull();
      expect(net.getLastGameState()).toBeNull();
      expect(net.getConnectionStatus()).toBe("disconnected");
    });

    it("emitToServer returns false when the socket is not connected", () => {
      const net = new NetworkManager();
      expect(net.emitToServer("whatever")).toBe(false);
    });
  });
});
