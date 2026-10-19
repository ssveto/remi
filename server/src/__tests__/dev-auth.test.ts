// server/src/__tests__/dev-auth.test.ts
//
// The dev login bypass is security-sensitive: it must never be reachable in
// production, and when enabled it must produce a token the real auth stack
// accepts. env.ts caches process.env at load, so the flag has to be set before
// any transitive import.
process.env.JWT_SECRET = "test-secret-key-do-not-use-in-prod-1234567890";
process.env.SKIP_AI_POOL = "true";
process.env.OAUTH_GOOGLE_CLIENT_ID = "";
process.env.DEV_AUTH_ENABLED = "true";
process.env.NODE_ENV = "test";

jest.mock("../db/accounts.repository", () => ({
  upsertByProvider: jest.fn(),
}));

jest.mock("../db/player.repository", () => {
  const actual = jest.requireActual("../db/player.repository");
  return { ...actual, getAvatarUrl: jest.fn() };
});

jest.mock("../db/refresh-token.service", () => ({
  createRefreshToken: jest.fn(),
  rotateRefreshToken: jest.fn(),
  revokeRefreshToken: jest.fn(),
  revokeAllPlayerTokens: jest.fn(),
  validateRefreshToken: jest.fn(),
}));

const request = require("supertest");
const { createGameApp } = require("../setup-server");
const accounts = require("../db/accounts.repository");
const playerRepo = require("../db/player.repository");
const refreshTokenService = require("../db/refresh-token.service");
const { verify } = require("../auth/jwt");
const { __testing } = require("../auth/dev-routes");

export {};

const CSRF = { "X-Requested-With": "XMLHttpRequest" };

describe("dev auth routes", () => {
  let app: ReturnType<typeof createGameApp>;

  beforeAll(() => {
    app = createGameApp();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    accounts.upsertByProvider.mockResolvedValue({
      playerId: "11111111-1111-1111-1111-111111111111",
      accountId: "dev:dev-test-player",
      displayName: "Dev Test Player",
    });
    playerRepo.getAvatarUrl.mockResolvedValue(null);
    refreshTokenService.createRefreshToken.mockResolvedValue({
      token: "raw-refresh-token",
      expiresAt: new Date(Date.now() + 86_400_000),
    });
  });

  it("reports enabled status so the client can gate its button", async () => {
    const res = await request(app.app).get("/api/auth/dev/status");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ enabled: true });
  });

  it("mints a token that the real auth middleware accepts", async () => {
    const login = await request(app.app)
      .post("/api/auth/dev/login")
      .set(CSRF)
      .send({ name: "Dev Test Player" });

    expect(login.status).toBe(200);
    expect(login.body.accessToken).toBeTruthy();
    expect(login.body.displayName).toBe("Dev Test Player");

    // Same signing key/issuer/audience as production tokens.
    const payload = verify(login.body.accessToken);
    expect(payload.playerId).toBe("11111111-1111-1111-1111-111111111111");
    expect(payload.accountId).toBe("dev:dev-test-player");
  });

  it("sets the refresh cookie so relogin/refresh can be exercised", async () => {
    const res = await request(app.app)
      .post("/api/auth/dev/login")
      .set(CSRF)
      .send({});

    const cookies = res.headers["set-cookie"] as unknown as string[];
    const refresh = cookies.find((c: string) => c.startsWith("refreshToken="));
    expect(refresh).toBeDefined();
    expect(refresh).toMatch(/HttpOnly/i);
    expect(refresh).toMatch(/Path=\/api\/auth/i);
    expect(refreshTokenService.createRefreshToken).toHaveBeenCalledWith(
      "11111111-1111-1111-1111-111111111111",
    );
  });

  it("honours a short access-token TTL for testing refresh", async () => {
    const res = await request(app.app)
      .post("/api/auth/dev/login")
      .set(CSRF)
      .send({ ttl: 5 });

    expect(res.body.expiresInSeconds).toBe(5);
    const payload = verify(res.body.accessToken) as {
      exp: number;
      iat: number;
    };
    expect(payload.exp - payload.iat).toBe(5);
  });

  it("clamps an absurd TTL instead of trusting it", async () => {
    const res = await request(app.app)
      .post("/api/auth/dev/login")
      .set(CSRF)
      .send({ ttl: 999_999 });

    expect(res.body.expiresInSeconds).toBe(3600);
  });

  it("returns the same provider id for the same name (relogin hits one account)", () => {
    expect(__testing.providerIdFor("Dev Test Player")).toBe("dev-test-player");
    expect(__testing.providerIdFor("  Dev   Test Player ")).toBe(
      "dev-test-player",
    );
    expect(__testing.providerIdFor("ČĆŽŠĐ Ana")).toBe("cczsd-ana");
    expect(__testing.providerIdFor("")).toBe("test");
  });

  it("stops serving login the moment the flag is turned off", async () => {
    const { ENV } = require("../config/env");
    const original = (ENV as { DEV_AUTH_ENABLED: boolean }).DEV_AUTH_ENABLED;
    (ENV as { DEV_AUTH_ENABLED: boolean }).DEV_AUTH_ENABLED = false;

    try {
      const status = await request(app.app).get("/api/auth/dev/status");
      expect(status.body).toEqual({ enabled: false });

      // 404, not 403: the endpoint should not advertise itself.
      const login = await request(app.app)
        .post("/api/auth/dev/login")
        .set(CSRF)
        .send({});
      expect(login.status).toBe(404);
      expect(accounts.upsertByProvider).not.toHaveBeenCalled();
    } finally {
      (ENV as { DEV_AUTH_ENABLED: boolean }).DEV_AUTH_ENABLED = original;
    }
  });

  it("stops serving login under NODE_ENV=production even with the flag on", async () => {
    const { ENV } = require("../config/env");
    const originalNodeEnv = (ENV as { NODE_ENV: string }).NODE_ENV;
    (ENV as { NODE_ENV: string }).NODE_ENV = "production";

    try {
      const login = await request(app.app)
        .post("/api/auth/dev/login")
        .set(CSRF)
        .send({});
      expect(login.status).toBe(404);
      expect(accounts.upsertByProvider).not.toHaveBeenCalled();
    } finally {
      (ENV as { NODE_ENV: string }).NODE_ENV = originalNodeEnv;
    }
  });
});
