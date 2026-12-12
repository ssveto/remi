// server/src/http/admin-routes.test.ts
//
// HTTP-level tests for the admin API. `readLogs` is injected, so nothing here
// touches the filesystem; the game server is a stub exposing only the read
// methods the routes call.
process.env.JWT_SECRET = "test-secret-key-do-not-use-in-prod-1234567890";

const express = require("express");
const request = require("supertest");
const { registerAdminRoutes } = require("./admin-routes");
const { sign } = require("../auth/jwt");
const { ENV } = require("../config/env");
const typeImport = 0 as unknown as typeof import("../game-server");

export {};

const env = ENV as { ADMIN_ACCOUNT_IDS: string };
const ADMIN_ACCOUNT = "acct-admin";

function adminToken() {
  return sign({
    accountId: ADMIN_ACCOUNT,
    playerId: "player-1",
    displayName: "Tester",
  });
}

const ROOM = {
  id: "ABC123",
  hostId: "p1",
  isPrivate: false,
  hasStarted: true,
  maxPlayers: 10,
  createdAt: 1_700_000_000_000,
  gameStartedAt: 1_700_000_060_000,
  lastActivityAt: 1_700_000_090_000,
  idleSeconds: 3,
  connectedPlayers: 2,
  humanPlayers: 1,
  hostSeat: 0,
  players: [],
  game: null,
};

interface StubOptions {
  rooms?: unknown[];
  room?: unknown;
  processing?: string[];
}

function makeStub(options: StubOptions = {}) {
  return {
    getStats: () => ({
      totalRooms: 1,
      activeGames: 1,
      totalPlayers: 2,
      totalHumanPlayers: 1,
      publicRooms: 1,
      privateRooms: 0,
    }),
    getProtocolStats: () => ({
      broadcasts: { GAME_STATE_UPDATE: { count: 3, bytes: 900 } },
      ackFailures: { INVALID_MOVE: 1 },
      resyncs: { "decode-drift": 1 },
      syncRequired: 1,
      ackReplays: 0,
    }),
    getRoomSnapshots: () => options.rooms ?? [ROOM],
    getRoomSnapshot: (roomId: string) =>
      options.room !== undefined
        ? options.room
        : roomId === ROOM.id
          ? ROOM
          : null,
    getProcessingRoomIds: () => options.processing ?? [],
    aiWorkerPool: {
      queueDepth: () => 2,
      activeCount: () => 1,
      idleCount: () => 3,
      timingStats: () => ({ p50: 4 }),
    },
  };
}

function makeApp(
  stub: ReturnType<typeof makeStub> = makeStub(),
  readLogs?: (options: any) => any,
) {
  const app = express();
  registerAdminRoutes(app, {
    gameServer: stub as unknown as typeof typeImport,
    getConnectionStats: () => ({
      sockets: 7,
      uniqueIps: 4,
      topIps: [{ ip: "127.0.0.1", count: 3 }],
    }),
    logPath: "/tmp/remi-test-logs/app.log",
    readLogs:
      readLogs ??
      (() => ({
        entries: [],
        files: [{ name: "app.1.log", size: 100, modified: 1 }],
        truncated: false,
      })),
  });
  return app;
}

const auth = (req: any) => req.set("Authorization", `Bearer ${adminToken()}`);

describe("admin routes: access", () => {
  const original = env.ADMIN_ACCOUNT_IDS;

  beforeAll(() => {
    env.ADMIN_ACCOUNT_IDS = ADMIN_ACCOUNT;
  });

  afterAll(() => {
    env.ADMIN_ACCOUNT_IDS = original;
  });

  const ROUTES = [
    "/admin/api/session",
    "/admin/api/overview",
    "/admin/api/rooms",
    "/admin/api/rooms/ABC123",
    "/admin/api/logs",
  ];

  it.each(ROUTES)("401s %s without a token", async (route) => {
    const res = await request(makeApp()).get(route);

    expect(res.status).toBe(401);
  });

  it.each(ROUTES)("403s %s for a non-admin token", async (route) => {
    const other = sign({
      accountId: "acct-other",
      playerId: "player-2",
      displayName: "Other",
    });

    const res = await request(makeApp())
      .get(route)
      .set("Authorization", `Bearer ${other}`);

    expect(res.status).toBe(403);
  });

  it.each(ROUTES)("200s %s for an admin", async (route) => {
    const res = await auth(request(makeApp()).get(route));

    expect(res.status).toBe(200);
  });
});

describe("admin routes: payloads", () => {
  const original = env.ADMIN_ACCOUNT_IDS;

  beforeAll(() => {
    env.ADMIN_ACCOUNT_IDS = ADMIN_ACCOUNT;
  });

  afterAll(() => {
    env.ADMIN_ACCOUNT_IDS = original;
  });

  it("reports the session identity", async () => {
    const res = await auth(request(makeApp()).get("/admin/api/session"));

    expect(res.body).toMatchObject({
      accountId: ADMIN_ACCOUNT,
      playerId: "player-1",
      displayName: "Tester",
      isAdmin: true,
    });
  });

  it("assembles the overview from the server's existing reads", async () => {
    const res = await auth(request(makeApp()).get("/admin/api/overview"));

    expect(res.body.server.uptimeSeconds).toEqual(expect.any(Number));
    expect(res.body.server.memory.rss).toEqual(expect.any(Number));
    expect(res.body.rooms.totalRooms).toBe(1);
    expect(res.body.connections).toEqual({
      sockets: 7,
      uniqueIps: 4,
      topIps: [{ ip: "127.0.0.1", count: 3 }],
    });
    expect(res.body.protocol.syncRequired).toBe(1);
    expect(res.body.aiPool).toMatchObject({ queued: 2, active: 1, idle: 3 });
    expect(res.body.processingRooms).toEqual([]);
  });

  it("reports null aiPool when the pool is disabled", async () => {
    const stub = { ...makeStub(), aiWorkerPool: undefined };
    const res = await auth(
      request(makeApp(stub as unknown as ReturnType<typeof makeStub>)).get(
        "/admin/api/overview",
      ),
    );

    expect(res.body.aiPool).toBeNull();
  });

  it("lists rooms", async () => {
    const res = await auth(request(makeApp()).get("/admin/api/rooms"));

    expect(res.body.rooms).toHaveLength(1);
    expect(res.body.rooms[0].id).toBe("ABC123");
  });

  it("returns one room", async () => {
    const res = await auth(request(makeApp()).get("/admin/api/rooms/ABC123"));

    expect(res.body.id).toBe("ABC123");
  });

  it("404s a room that no longer exists", async () => {
    const res = await auth(
      request(makeApp(makeStub({ room: null }))).get("/admin/api/rooms/GONE00"),
    );

    expect(res.status).toBe(404);
    expect(res.body.error).toBe("Soba nije pronađena");
  });

  it("passes the log filter through to the reader", async () => {
    let received: any = null;
    const app = makeApp(makeStub(), (options) => {
      received = options;
      return { entries: [], files: [], truncated: false };
    });

    await auth(
      request(app).get("/admin/api/logs?level=warn&q=ABC123&limit=50"),
    );

    expect(received).toMatchObject({
      logPath: "/tmp/remi-test-logs/app.log",
      level: "warn",
      q: "ABC123",
      limit: 50,
    });
  });

  it("400s an unknown log level instead of ignoring it", async () => {
    // Silently returning every level would be worse than an error: the caller
    // would think the filter applied.
    const res = await auth(
      request(makeApp()).get("/admin/api/logs?level=nonsense"),
    );

    expect(res.status).toBe(400);
  });

  it("400s a non-numeric limit", async () => {
    const res = await auth(request(makeApp()).get("/admin/api/logs?limit=abc"));

    expect(res.status).toBe(400);
  });

  it("clamps a huge limit", async () => {
    let received: any = null;
    const app = makeApp(makeStub(), (options) => {
      received = options;
      return { entries: [], files: [], truncated: false };
    });

    await auth(request(app).get("/admin/api/logs?limit=999999"));

    expect(received.limit).toBeLessThanOrEqual(500);
  });

  it("redacts credential-shaped fields from log entries", async () => {
    const app = makeApp(makeStub(), () => ({
      entries: [
        { level: 30, levelName: "info", msg: "x", token: "secret-value" },
        { level: 30, levelName: "info", msg: "y", password: "hunter2" },
      ],
      files: [],
      truncated: false,
    }));

    const res = await auth(request(app).get("/admin/api/logs"));

    const body = JSON.stringify(res.body);
    expect(body).not.toContain("secret-value");
    expect(body).not.toContain("hunter2");
    expect(res.body.entries[0].token).toBe("[redacted]");
    expect(res.body.entries[1].password).toBe("[redacted]");
  });
});
