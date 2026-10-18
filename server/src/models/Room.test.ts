// server/src/models/Room.test.ts
//
// Real-object unit tests for the Room model (no mocks, no DB). Covers player
// lifecycle, fullness/connection bookkeeping, host transfer, password checks,
// inactivity deletion, and AI-takeover grace behaviour.
import { Room, type Player } from "./Room";
import { hashPassword } from "../utils/password-hash";

function player(id: string, overrides: Partial<Player> = {}): Player {
  return {
    id,
    name: `Player ${id}`,
    isHost: false,
    isConnected: true,
    joinedAt: Date.now(),
    isBot: false,
    ...overrides,
  };
}

describe("Room", () => {
  it("adds the host as the first player and marks them as host", () => {
    const room = new Room(player("host"), 4);

    expect(room.hostId).toBe("host");
    expect(room.players).toHaveLength(1);
    expect(room.players[0]).toMatchObject({ id: "host", isHost: true });
    expect(room.isPrivate).toBe(false);
    expect(room.hasStarted).toBe(false);
  });

  it("generates a six-character alphanumeric id and can regenerate it", () => {
    const room = new Room(player("host"), 4);
    expect(room.id).toMatch(/^[A-Z0-9]{6}$/);

    const before = room.id;
    room.regenerateId();
    expect(room.id).toMatch(/^[A-Z0-9]{6}$/);
    expect(room.id).not.toBe(before);
  });

  describe("addPlayer", () => {
    it("adds a new connected player", () => {
      const room = new Room(player("host"), 4);
      expect(room.addPlayer(player("p2"))).toBe(true);

      const p2 = room.getPlayer("p2");
      expect(p2).toMatchObject({
        isHost: false,
        isBot: false,
        isConnected: true,
      });
    });

    it("refuses when the room is full", () => {
      const room = new Room(player("host"), 2);
      room.addPlayer(player("p2"));
      expect(room.isFull()).toBe(true);
      expect(room.addPlayer(player("p3"))).toBe(false);
      expect(room.players).toHaveLength(2);
    });

    it("refuses once the game has started", () => {
      const room = new Room(player("host"), 4);
      room.addPlayer(player("p2"));
      room.startGame();
      expect(room.addPlayer(player("p3"))).toBe(false);
    });

    it("treats an existing player as a reconnection", () => {
      const room = new Room(player("host"), 4);
      room.addPlayer(player("p2"));
      room.setPlayerDisconnected("p2");

      expect(room.addPlayer(player("p2"))).toBe(true);
      expect(room.getPlayer("p2")?.isConnected).toBe(true);
      expect(room.players).toHaveLength(2);
    });

    it("marks bots as connected and records their difficulty", () => {
      const room = new Room(player("host"), 4);
      room.addPlayer({
        id: "bot1",
        name: "Bot",
        isBot: true,
        botDifficulty: "EXPERT",
      });

      expect(room.getPlayer("bot1")).toMatchObject({
        isBot: true,
        isConnected: true,
        botDifficulty: "EXPERT",
      });
    });
  });

  describe("connection / removal", () => {
    it("removes a player when the game has not started", () => {
      const room = new Room(player("host"), 4);
      room.addPlayer(player("p2"));

      expect(room.removePlayer("p2")).toBe(true);
      expect(room.getPlayer("p2")).toBeUndefined();
      expect(room.removePlayer("missing")).toBe(false);
    });

    it("preserves the slot but disconnects after the game started", () => {
      const room = new Room(player("host"), 4);
      room.addPlayer(player("p2"));
      room.startGame();

      expect(room.removePlayer("p2")).toBe(true);
      const p2 = room.getPlayer("p2");
      expect(p2).toBeDefined();
      expect(p2?.isConnected).toBe(false);
    });

    it("counts connected, human-connected and active humans separately", () => {
      const room = new Room(player("host"), 5);
      room.addPlayer(player("p2"));
      room.addPlayer({ id: "bot", name: "Bot", isBot: true });

      expect(room.getConnectedPlayerCount()).toBe(3);
      expect(room.getHumanConnectedPlayerCount()).toBe(2);
      expect(room.getActiveHumanCount()).toBe(2);

      room.setPlayerLeftVoluntarily("p2");
      expect(room.getActiveHumanCount()).toBe(1);
      expect(room.getHumanConnectedPlayerCount()).toBe(1);
      expect(room.getConnectedPlayerCount()).toBe(2);
    });

    it("tracks disconnected/reconnected state and clears it on reconnect", () => {
      const room = new Room(player("host"), 4);
      room.addPlayer(player("p2"));

      room.setPlayerDisconnected("p2");
      expect(room.isPlayerDisconnected("p2")).toBe(true);
      expect(room.getPlayer("p2")?.isConnected).toBe(false);

      room.setPlayerReconnected("p2");
      expect(room.isPlayerDisconnected("p2")).toBe(false);
      expect(room.getPlayer("p2")?.isConnected).toBe(true);
    });
  });

  describe("shouldAIControlPlayer", () => {
    it("always controls bots and voluntary leavers", () => {
      const room = new Room(player("host"), 4);
      room.addPlayer({ id: "bot", name: "Bot", isBot: true });
      room.addPlayer(player("p2"));
      room.setPlayerLeftVoluntarily("p2");

      expect(room.shouldAIControlPlayer("bot")).toBe(true);
      expect(room.shouldAIControlPlayer("p2")).toBe(true);
    });

    it("only takes over a disconnected human after the grace period", () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date("2026-01-01T00:00:00Z"));
      try {
        const room = new Room(player("host"), 4);
        room.addPlayer(player("p2"));
        room.setPlayerDisconnected("p2");

        expect(room.shouldAIControlPlayer("p2")).toBe(false);

        jest.setSystemTime(new Date("2026-01-01T00:00:31Z"));
        expect(room.shouldAIControlPlayer("p2")).toBe(true);
      } finally {
        jest.useRealTimers();
      }
    });

    it("returns false for an unknown player", () => {
      const room = new Room(player("host"), 4);
      expect(room.shouldAIControlPlayer("nobody")).toBe(false);
    });
  });

  describe("transferHost", () => {
    it("promotes the first connected human", () => {
      const room = new Room(player("host"), 4);
      room.addPlayer(player("p2"));
      room.addPlayer(player("p3"));
      // The old host and p2 are gone; p3 is the only connected human left.
      room.setPlayerDisconnected("host");
      room.setPlayerDisconnected("p2");

      expect(room.transferHost()).toBe(true);
      expect(room.hostId).toBe("p3");
      expect(room.getPlayer("p3")?.isHost).toBe(true);
      expect(room.getPlayer("host")?.isHost).toBe(false);
    });

    it("refuses when there is no connected human to promote", () => {
      const room = new Room(player("host"), 4);
      room.addPlayer({ id: "bot", name: "Bot", isBot: true });
      room.setPlayerDisconnected("host");

      expect(room.transferHost()).toBe(false);
      expect(room.hostId).toBe("host");
    });

    it("never re-promotes the still-connected current host", () => {
      // Called directly (without the leaver being removed first) the old
      // implementation would re-select the current host as "the first
      // connected human", which looks like a successful no-op.
      const room = new Room(player("host"), 4);
      room.addPlayer(player("p2"));

      expect(room.transferHost()).toBe(true);
      expect(room.hostId).toBe("p2");
      expect(room.getPlayer("host")?.isHost).toBe(false);
      expect(room.getPlayer("p2")?.isHost).toBe(true);
    });

    it("returns false when the current host is the only connected human", () => {
      const room = new Room(player("host"), 4);
      expect(room.transferHost()).toBe(false);
      expect(room.hostId).toBe("host");
    });
  });

  describe("startGame", () => {
    it("starts with at least two players and is idempotent", () => {
      const room = new Room(player("host"), 4);
      expect(room.startGame()).toBe(false); // only the host

      room.addPlayer(player("p2"));
      expect(room.startGame()).toBe(true);
      expect(room.hasStarted).toBe(true);
      expect(room.gameStartedAt).not.toBeNull();
      expect(room.startGame()).toBe(false);
    });
  });

  describe("checkPassword", () => {
    it("accepts any password on a public room", async () => {
      const room = new Room(player("host"), 4);
      await expect(room.checkPassword("")).resolves.toBe(true);
    });

    it("verifies the stored hash on a private room", async () => {
      const hash = await hashPassword("s3cret");
      const room = new Room(player("host"), 4, true, hash);

      await expect(room.checkPassword("s3cret")).resolves.toBe(true);
      await expect(room.checkPassword("wrong")).resolves.toBe(false);
    });
  });

  describe("shouldDelete", () => {
    it("deletes when no active humans remain", () => {
      const room = new Room(player("host"), 4);
      room.setPlayerLeftVoluntarily("host");
      expect(room.shouldDelete()).toBe(true);
    });

    it("keeps a started room even after inactivity", () => {
      const room = new Room(player("host"), 4);
      room.addPlayer(player("p2"));
      room.startGame();
      room.lastActivityAt = Date.now() - 10_000_000;
      expect(room.shouldDelete(1000)).toBe(false);
    });

    it("deletes an idle lobby past the inactivity timeout", () => {
      const room = new Room(player("host"), 4);
      room.lastActivityAt = Date.now() - 5000;
      expect(room.shouldDelete(1000)).toBe(true);
      expect(room.shouldDelete(10_000)).toBe(false);
    });
  });

  it("toJSON exposes public player fields without internal flags", () => {
    const room = new Room(player("host"), 4);
    room.addPlayer(player("p2"));

    const json = room.toJSON();
    expect(json).toMatchObject({ id: room.id, hostId: "host", maxPlayers: 4 });
    expect(json.players.map((p) => p.id)).toEqual(["host", "p2"]);
  });
});
