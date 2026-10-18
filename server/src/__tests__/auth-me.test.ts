// env.ts caches process.env at module load, so the JWT secret must be set
// before any module that transitively imports it is required.
process.env.JWT_SECRET = "test-secret-key-do-not-use-in-prod-1234567890";
process.env.SKIP_AI_POOL = "true";

// /auth/me must serve the authoritative profile from the DB, so stub the
// repository instead of standing up Postgres. getAvatarUrl is stubbed as well
// so the stale-token variant of the route (which reads it) can't accidentally
// pass by hitting a real DB.
jest.mock("../db/player.repository", () => {
  const actual = jest.requireActual("../db/player.repository");
  return {
    ...actual,
    findById: jest.fn(),
    getAvatarUrl: jest
      .fn()
      .mockResolvedValue("/uploads/avatars/avatar_player-1.webp?t=1"),
  };
});

const request = require("supertest");
const { createGameApp } = require("../setup-server");
const { sign } = require("../auth/jwt");
const { findById } = require("../db/player.repository");

// Marks this file as a module so its top-level bindings (sign, request, …)
// don't leak into the global script scope shared by other require-based tests.
export {};

describe("GET /api/auth/me", () => {
  let app: { app: unknown; close: () => Promise<void> };

  beforeAll(() => {
    app = createGameApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it("serves the current displayName from the DB, not the stale token claim", async () => {
    const staleToken = sign({
      playerId: "player-1",
      accountId: "google:1",
      displayName: "OldName",
    });
    (findById as jest.Mock).mockResolvedValue({
      id: "player-1",
      metaAccountId: "google:1",
      displayName: "NewName",
      avatarUrl: "/uploads/avatars/avatar_player-1.webp?t=1",
    });

    const res = await request(app.app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${staleToken}`);

    expect(res.status).toBe(200);
    expect(res.body.displayName).toBe("NewName");
    expect(res.body.avatarUrl).toBe(
      "/uploads/avatars/avatar_player-1.webp?t=1",
    );
  });

  it("returns 404 when the token references a player that no longer exists", async () => {
    const token = sign({
      playerId: "gone",
      accountId: "google:2",
      displayName: "Ghost",
    });
    (findById as jest.Mock).mockResolvedValue(undefined);

    const res = await request(app.app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(404);
  });

  it("returns 401 without an Authorization header", async () => {
    const res = await request(app.app).get("/api/auth/me");
    expect(res.status).toBe(401);
  });

  it("returns 401 for a token that fails verification", async () => {
    const res = await request(app.app)
      .get("/api/auth/me")
      .set("Authorization", "Bearer not-a-real-token");
    expect(res.status).toBe(401);
  });
});
