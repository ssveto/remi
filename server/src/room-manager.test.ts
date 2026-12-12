// server/src/room-manager.test.ts
//
// Real-object integration tests for RoomManager + Room: room creation limits,
// join/rejoin/leave lifecycle, host transfer, bot management, public listing,
// stats, inactivity cleanup and the reconnection grace timer.
import { RoomManager } from "./room-manager";
import type { Player } from "./models/Room";
import { ENV } from "./config/env";
import { ErrorCode } from "../../shared";

function player(id: string, name = `Player ${id}`): Player {
  return {
    id,
    name,
    isHost: false,
    isConnected: true,
    joinedAt: Date.now(),
    isBot: false,
  };
}

describe("RoomManager", () => {
  let manager: RoomManager;

  beforeEach(() => {
    manager = new RoomManager();
  });

  afterEach(() => {
    manager.destroy();
  });

  describe("createRoom", () => {
    it("creates a room, makes the creator host, and indexes the player", async () => {
      const host = player("host", "Alice");
      const room = await manager.createRoom(host);

      expect(room.hostId).toBe("host");
      expect(room.players).toHaveLength(1);
      expect(manager.getRoom(room.id)).toBe(room);
      expect(manager.getRoomIdForPlayer("host")).toBe(room.id);
    });

    it("defaults an out-of-range maxPlayers to the configured maximum", async () => {
      const tooSmall = await manager.createRoom(player("h1"), 1);
      const tooLarge = await manager.createRoom(player("h2"), 999);

      expect(tooSmall.maxPlayers).toBe(ENV.MAX_PLAYERS_PER_ROOM);
      expect(tooLarge.maxPlayers).toBe(ENV.MAX_PLAYERS_PER_ROOM);
    });

    it("stores only a hash for a private room password", async () => {
      const room = await manager.createRoom(player("host"), 4, true, "secret");

      expect((room as any).passwordHash).not.toBe("secret");
      expect((room as any).passwordHash).toContain("scrypt$");
      await expect(room.checkPassword("secret")).resolves.toBe(true);
    });

    it("throws ROOM_LIMIT_REACHED once MAX_ROOMS is reached", async () => {
      const original = (ENV as any).MAX_ROOMS;
      (ENV as any).MAX_ROOMS = 1;
      try {
        await manager.createRoom(player("host"));
        await expect(manager.createRoom(player("host2"))).rejects.toMatchObject(
          {
            code: ErrorCode.ROOM_LIMIT_REACHED,
          },
        );
      } finally {
        (ENV as any).MAX_ROOMS = original;
      }
    });
  });

  describe("joinRoom", () => {
    it("rejects an unknown room", async () => {
      const res = await manager.joinRoom("NOPE", player("p1"));
      expect(res).toEqual({ success: false, error: "Soba nije pronađena" });
    });

    it("adds a player and indexes them", async () => {
      const room = await manager.createRoom(player("host"));
      const res = await manager.joinRoom(room.id, player("p2"));

      expect(res.success).toBe(true);
      expect(res.room).toBe(room);
      expect(manager.getRoomIdForPlayer("p2")).toBe(room.id);
    });

    it("accepts the correct private-room password and rejects a wrong one", async () => {
      const room = await manager.createRoom(player("host"), 4, true, "secret");

      const wrong = await manager.joinRoom(room.id, player("p2"), "nope");
      expect(wrong).toEqual({ success: false, error: "Pogrešna lozinka" });

      const right = await manager.joinRoom(room.id, player("p2"), "secret");
      expect(right.success).toBe(true);
    });

    it("rejects when the room is full", async () => {
      const room = await manager.createRoom(player("host"), 2);
      await manager.joinRoom(room.id, player("p2"));

      const res = await manager.joinRoom(room.id, player("p3"));
      expect(res).toEqual({ success: false, error: "Soba je puna" });
    });

    it("rejects a brand new player once the game has started", async () => {
      const room = await manager.createRoom(player("host"));
      await manager.joinRoom(room.id, player("p2"));
      room.startGame();

      const res = await manager.joinRoom(room.id, player("p3"));
      expect(res).toEqual({
        success: false,
        error: "Igra je već u toku",
      });
    });

    it("rejects a player who is already in another room", async () => {
      const r1 = await manager.createRoom(player("host1"));
      const r2 = await manager.createRoom(player("host2"));
      await manager.joinRoom(r2.id, player("p2"));

      const res = await manager.joinRoom(r1.id, player("p2"));
      expect(res).toEqual({ success: false, error: "Već si u drugoj sobi" });
    });

    it("treats a member as a reconnection and cancels the grace timer", async () => {
      jest.useFakeTimers();
      try {
        const room = await manager.createRoom(player("host"));
        await manager.joinRoom(room.id, player("p2"));
        manager.disconnectPlayer("p2");
        expect((manager as any).disconnectTimeouts.has("p2")).toBe(true);

        const res = await manager.joinRoom(room.id, player("p2"));

        expect(res.success).toBe(true);
        expect(room.getPlayer("p2")?.isConnected).toBe(true);
        expect((manager as any).disconnectTimeouts.has("p2")).toBe(false);

        // Past the grace period the reconnected player must still be present.
        jest.advanceTimersByTime((manager as any).RECONNECTION_TIMEOUT_MS + 1);
        expect(room.getPlayer("p2")).toBeDefined();
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe("rejoinRoom", () => {
    it("rejects an unknown room and a non-member", async () => {
      expect(manager.rejoinRoom("NOPE", player("p1"))).toEqual({
        success: false,
        error: "Soba nije pronađena",
      });

      const room = await manager.createRoom(player("host"));
      expect(manager.rejoinRoom(room.id, player("ghost"))).toEqual({
        success: false,
        error: "Igrač nije pronađen u ovoj sobi",
      });
    });

    it("rejects a player who left voluntarily", async () => {
      const room = await manager.createRoom(player("host"));
      await manager.joinRoom(room.id, player("p2"));
      room.setPlayerLeftVoluntarily("p2");

      const res = manager.rejoinRoom(room.id, player("p2"));
      expect(res).toEqual({ success: false, error: "Igrač je napustio igru" });
    });

    it("reconnects a member, cancelling the pending grace timeout", async () => {
      const room = await manager.createRoom(player("host"));
      await manager.joinRoom(room.id, player("p2"));
      manager.disconnectPlayer("host");

      const res = manager.rejoinRoom(room.id, player("host"));

      expect(res.success).toBe(true);
      expect(room.getPlayer("host")?.isConnected).toBe(true);
      expect((manager as any).disconnectTimeouts.has("host")).toBe(false);
      expect(manager.getRoomIdForPlayer("host")).toBe(room.id);
    });
  });

  describe("leaveRoom", () => {
    it("returns a failure for a player who is not in a room", () => {
      expect(manager.leaveRoom("nobody")).toEqual({ success: false });
    });

    it("removes a lobby player and transfers the host", async () => {
      const room = await manager.createRoom(player("host"));
      await manager.joinRoom(room.id, player("p2"));

      const res = manager.leaveRoom("host");

      expect(res).toEqual({ success: true, roomId: room.id, wasHost: true });
      expect(room.hostId).toBe("p2");
      expect(manager.getRoomIdForPlayer("host")).toBeUndefined();
      expect(room.getPlayer("host")).toBeUndefined();
    });

    it("deletes the room when the last human leaves and notifies the callback", async () => {
      const deleted: string[] = [];
      manager.setOnRoomDeleted((id) => deleted.push(id));
      const room = await manager.createRoom(player("host"));

      const res = manager.leaveRoom("host");

      expect(res.success).toBe(true);
      expect(manager.getRoom(room.id)).toBeUndefined();
      expect(manager.getRoomIdForPlayer("host")).toBeUndefined();
      expect(deleted).toEqual([room.id]);
    });

    it("preserves a mid-game slot instead of removing the leaver", async () => {
      const room = await manager.createRoom(player("host"));
      await manager.joinRoom(room.id, player("p2"));
      await manager.joinRoom(room.id, player("p3"));
      room.startGame();

      manager.leaveRoom("p2");

      const p2 = room.getPlayer("p2");
      expect(p2).toBeDefined();
      expect(p2?.leftVoluntarily).toBe(true);
      expect(p2?.isConnected).toBe(false);
      expect(room.hostId).toBe("host");
    });
  });

  describe("reconnection grace", () => {
    it("permanently removes a player (and notifies) when the timer fires", async () => {
      const removed: Array<[string, string]> = [];
      const manager2 = new RoomManager((playerId, roomId) =>
        removed.push([playerId, roomId]),
      );
      jest.useFakeTimers();
      try {
        (manager2 as any).RECONNECTION_TIMEOUT_MS = 1000;
        const room = await manager2.createRoom(player("host"));
        await manager2.joinRoom(room.id, player("p2"));

        manager2.disconnectPlayer("p2");
        jest.advanceTimersByTime(1001);

        expect(removed).toEqual([["p2", room.id]]);
        expect(room.getPlayer("p2")).toBeUndefined();
        expect(manager2.getRoom(room.id)).toBeDefined(); // host still there
      } finally {
        manager2.destroy();
        jest.useRealTimers();
      }
    });

    it("disconnectPlayer is a no-op for unknown players", () => {
      expect(() => manager.disconnectPlayer("nobody")).not.toThrow();
    });
  });

  describe("addBot / removeBot", () => {
    it("is host-only and refuses unknown or full rooms", async () => {
      const room = await manager.createRoom(player("host"), 2);

      expect(manager.addBot("NOPE", "host").success).toBe(false);
      expect(manager.addBot(room.id, "not-host").success).toBe(false);

      const added = manager.addBot(room.id, "host", "Robo", "EASY");
      expect(added.success).toBe(true);
      expect(added.bot).toMatchObject({
        isBot: true,
        botDifficulty: "EASY",
        name: "Robo",
      });
      expect(manager.getRoomIdForPlayer(added.bot!.id)).toBe(room.id);

      // Room is now full (maxPlayers 2).
      expect(manager.addBot(room.id, "host").success).toBe(false);
    });

    it("refuses to add bots after the game started", async () => {
      const room = await manager.createRoom(player("host"));
      await manager.joinRoom(room.id, player("p2"));
      room.startGame();

      expect(manager.addBot(room.id, "host").success).toBe(false);
    });

    it("removeBot is host-only and validates the bot id", async () => {
      const room = await manager.createRoom(player("host"));
      const bot = manager.addBot(room.id, "host").bot!;

      expect(manager.removeBot(room.id, "not-host", bot.id).success).toBe(
        false,
      );
      expect(manager.removeBot(room.id, "host", "missing").success).toBe(false);
      expect(manager.removeBot(room.id, "host", "host").success).toBe(false); // not a bot

      expect(manager.removeBot(room.id, "host", bot.id).success).toBe(true);
      expect(room.getPlayer(bot.id)).toBeUndefined();
      expect(manager.getRoomIdForPlayer(bot.id)).toBeUndefined();
    });

    it("refuses to remove bots after the game started", async () => {
      const room = await manager.createRoom(player("host"));
      const bot = manager.addBot(room.id, "host").bot!;
      await manager.joinRoom(room.id, player("p2"));
      room.startGame();

      expect(manager.removeBot(room.id, "host", bot.id).success).toBe(false);
    });
  });

  describe("getPublicRooms", () => {
    it("lists only public, not-started rooms with connected humans", async () => {
      const pub = await manager.createRoom(player("h1"), 4);
      const priv = await manager.createRoom(player("h2"), 4, true, "pw");
      const started = await manager.createRoom(player("h3"));
      await manager.joinRoom(started.id, player("p4"));
      started.startGame();

      const list = manager.getPublicRooms();
      const ids = list.map((r) => r.id);

      expect(ids).toContain(pub.id);
      expect(ids).not.toContain(priv.id);
      expect(ids).not.toContain(started.id);

      const entry = list.find((r) => r.id === pub.id)!;
      expect(entry).toMatchObject({
        hostName: "Player h1",
        playerCount: 1,
        maxPlayers: 4,
        hasStarted: false,
      });
    });

    it("re-lists and reopens a room once its match has finished", async () => {
      const room = await manager.createRoom(player("h1"), 4);
      await manager.joinRoom(room.id, player("p2"));
      room.startGame();

      expect(manager.getPublicRooms().map((r) => r.id)).not.toContain(room.id);
      // What the game-over handler does: the room survives, joinable again.
      room.hasStarted = false;

      expect(manager.getPublicRooms().map((r) => r.id)).toContain(room.id);
      const joined = await manager.joinRoom(room.id, player("p3"));
      expect(joined.success).toBe(true);
      expect(room.getPlayer("p3")).toBeDefined();
      // The original players kept their seats for the rematch.
      expect(room.getPlayer("h1")).toBeDefined();
      expect(room.getPlayer("p2")).toBeDefined();
    });
  });

  describe("getStats", () => {
    it("counts rooms, active games, players and privacy", async () => {
      const pub = await manager.createRoom(player("h1"));
      await manager.joinRoom(pub.id, player("p2"));
      await manager.createRoom(player("h2"), 4, true, "pw"); // private
      const started = await manager.createRoom(player("h3"));
      await manager.joinRoom(started.id, player("p4"));
      started.startGame();

      const stats = manager.getStats();

      expect(stats.totalRooms).toBe(3);
      expect(stats.activeGames).toBe(1);
      expect(stats.publicRooms).toBe(2);
      expect(stats.privateRooms).toBe(1);
      expect(stats.totalPlayers).toBe(5);
      expect(stats.totalHumanPlayers).toBe(5);
    });
  });

  describe("cleanup & teardown", () => {
    it("deletes only inactive rooms during cleanup", async () => {
      const idle = await manager.createRoom(player("h1"));
      idle.lastActivityAt = Date.now() - (ENV.INACTIVE_ROOM_TIMEOUT + 1000);
      const active = await manager.createRoom(player("h2"));

      (manager as any).cleanupInactiveRooms();

      expect(manager.getRoom(idle.id)).toBeUndefined();
      expect(manager.getRoom(active.id)).toBeDefined();
    });

    it("destroy removes every room and clears the cleanup interval", async () => {
      const room = await manager.createRoom(player("h1"));

      manager.destroy();

      expect(manager.getRoom(room.id)).toBeUndefined();
      expect((manager as any).cleanupInterval).toBeNull();
    });
  });
});
