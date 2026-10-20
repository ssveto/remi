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
import { SocketEvent } from "../../shared";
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

      net.drawCard();

      expect(socket.emissions(SocketEvent.DRAW_CARD)).toHaveLength(0);
      expect(errors[0]?.code).toBe("NETWORK_DISCONNECTED");
    });

    it("emits DRAW_CARD once the player is in a room", async () => {
      const { net, socket } = await connectedManager();
      socket.fire(SocketEvent.ROOM_JOINED, { roomId: "ROOM1", playerId: "p1" });

      net.drawCard();

      expect(socket.emissions(SocketEvent.DRAW_CARD)).toEqual([
        [{ roomId: "ROOM1" }],
      ]);
    });

    it("emits DISCARD_CARD, LAY_MELDS, SKIP_MELD and ADD_TO_MELD with the right payloads", async () => {
      const { net, socket } = await connectedManager();
      socket.fire(SocketEvent.ROOM_JOINED, { roomId: "ROOM1", playerId: "p1" });

      net.discardCard("card-9");
      net.layMelds([["a", "b", "c"]]);
      net.skipMeld();
      net.addCardToMeld("card-9", "owner-2", 1);

      expect(socket.emissions(SocketEvent.DISCARD_CARD)).toEqual([
        [{ roomId: "ROOM1", cardId: "card-9" }],
      ]);
      expect(socket.emissions(SocketEvent.LAY_MELDS)).toEqual([
        [{ roomId: "ROOM1", melds: [["a", "b", "c"]] }],
      ]);
      expect(socket.emissions(SocketEvent.SKIP_MELD)).toEqual([
        [{ roomId: "ROOM1", playerId: "p1" }],
      ]);
      expect(socket.emissions(SocketEvent.ADD_TO_MELD)).toEqual([
        [
          {
            roomId: "ROOM1",
            playerId: "p1",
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

      net.undoSpecialDraw();

      expect(socket.emissions(SocketEvent.UNDO_SPECIAL_DRAW)).toEqual([
        [{ roomId: "ROOM1" }],
      ]);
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

    it("back-fills myHand onto a state update using the cached MY_HAND_UPDATE", async () => {
      const { net, socket } = await connectedManager();
      const received = jest.fn();
      net.on(SocketEvent.GAME_STATE_UPDATE, received);

      const hand = [{ id: "h1", suit: "HEART", value: 5, isFaceUp: true }];
      socket.fire(SocketEvent.MY_HAND_UPDATE, {
        myHand: hand,
        drewFinishingCard: true,
        version: 3,
      });

      // State arrives without a private hand → it must be back-filled.
      const state: any = { phase: "DRAW", players: [], currentPlayerId: "p1" };
      socket.fire(SocketEvent.GAME_STATE_UPDATE, state);

      expect(received).toHaveBeenCalledTimes(1);
      const forwarded = received.mock.calls[0][0] as any;
      expect(forwarded.myHand).toEqual(hand);
      expect(forwarded.drewFinishingCard).toBe(true);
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
