// env.ts caches process.env at module load, so the JWT secret must be set
// before any module that transitively imports it is required.
process.env.JWT_SECRET = "test-secret-key-do-not-use-in-prod-1234567890";
process.env.SKIP_AI_POOL = "true";

// The preferences routes read and write the players table, so the repository is
// stubbed rather than standing up Postgres (same approach as auth-me.test.ts).
jest.mock("../db/player.repository", () => {
  const actual = jest.requireActual("../db/player.repository");
  return {
    ...actual,
    getPreferences: jest.fn(),
    setPreferences: jest.fn(),
  };
});

const request = require("supertest");
const { createGameApp } = require("../setup-server");
const { sign } = require("../auth/jwt");
const { getPreferences, setPreferences } = require("../db/player.repository");

export {};

const TOKEN = sign({
  playerId: "player-1",
  accountId: "google:1",
  displayName: "Tester",
});

describe("/api/players/me/preferences", () => {
  let app: { app: unknown; close: () => Promise<void> };

  beforeAll(() => {
    app = createGameApp();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    (getPreferences as jest.Mock).mockReset();
    (setPreferences as jest.Mock).mockReset();
    (setPreferences as jest.Mock).mockResolvedValue(undefined);
  });

  it("returns both preferences", async () => {
    (getPreferences as jest.Mock).mockResolvedValue({
      themeId: "royal",
      cardDeckId: "pixel",
    });

    const res = await request(app.app)
      .get("/api/players/me/preferences")
      .set("Authorization", `Bearer ${TOKEN}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ themeId: "royal", cardDeckId: "pixel" });
  });

  it("returns nulls for a player who has never chosen", async () => {
    (getPreferences as jest.Mock).mockResolvedValue({
      themeId: null,
      cardDeckId: null,
    });

    const res = await request(app.app)
      .get("/api/players/me/preferences")
      .set("Authorization", `Bearer ${TOKEN}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ themeId: null, cardDeckId: null });
  });

  it("requires authentication", async () => {
    const res = await request(app.app).get("/api/players/me/preferences");
    expect(res.status).toBe(401);
  });

  it("saves both preferences", async () => {
    (getPreferences as jest.Mock).mockResolvedValue({
      themeId: null,
      cardDeckId: null,
    });

    const res = await request(app.app)
      .put("/api/players/me/preferences")
      .set("Authorization", `Bearer ${TOKEN}`)
      .set("X-Requested-With", "XMLHttpRequest")
      .send({ themeId: "meadow", cardDeckId: "soft-glass" });

    expect(res.status).toBe(200);
    expect(setPreferences).toHaveBeenCalledWith("player-1", {
      themeId: "meadow",
      cardDeckId: "soft-glass",
    });
  });

  it("keeps a field the caller did not send", async () => {
    (getPreferences as jest.Mock).mockResolvedValue({
      themeId: "cyber",
      cardDeckId: "classic",
    });

    const res = await request(app.app)
      .put("/api/players/me/preferences")
      .set("Authorization", `Bearer ${TOKEN}`)
      .set("X-Requested-With", "XMLHttpRequest")
      .send({ cardDeckId: "pixel" });

    expect(res.status).toBe(200);
    expect(setPreferences).toHaveBeenCalledWith("player-1", {
      themeId: "cyber",
      cardDeckId: "pixel",
    });
    expect(res.body).toEqual({ themeId: "cyber", cardDeckId: "pixel" });
  });

  it("rejects an id that is not a slug", async () => {
    // The server does not keep a list of valid themes/decks (they live in the
    // client), but it still refuses anything that is not a bounded slug.
    const res = await request(app.app)
      .put("/api/players/me/preferences")
      .set("Authorization", `Bearer ${TOKEN}`)
      .set("X-Requested-With", "XMLHttpRequest")
      .send({ themeId: "../../etc/passwd" });

    expect(res.status).toBe(400);
    expect(setPreferences).not.toHaveBeenCalled();
  });

  it("rejects a non-string id", async () => {
    const res = await request(app.app)
      .put("/api/players/me/preferences")
      .set("Authorization", `Bearer ${TOKEN}`)
      .set("X-Requested-With", "XMLHttpRequest")
      .send({ cardDeckId: 42 });

    expect(res.status).toBe(400);
    expect(setPreferences).not.toHaveBeenCalled();
  });

  it("is subject to the CSRF guard like every other write", async () => {
    const res = await request(app.app)
      .put("/api/players/me/preferences")
      .set("Authorization", `Bearer ${TOKEN}`)
      .send({ themeId: "royal" });

    expect(res.status).toBe(403);
  });
});
