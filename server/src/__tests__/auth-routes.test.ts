// server/src/__tests__/auth-routes.test.ts
//
// Route-level tests for the security-sensitive auth surface that previously had
// no coverage: /auth/refresh (token rotation + cookie handling), /auth/logout,
// /auth/logout-all, the OAuth callback state check, and the OAuth-initiate
// guard. The DB is faked (same pattern as auth-me.test.ts), and a real JWT is
// signed/verified so the access token the routes mint is checked end to end.
//
// env.ts caches process.env at module load, so the JWT secret must be set before
// anything transitively requiring it.
process.env.JWT_SECRET = "test-secret-key-do-not-use-in-prod-1234567890";
process.env.SKIP_AI_POOL = "true";
process.env.OAUTH_GOOGLE_CLIENT_ID = "";

jest.mock("../db/refresh-token.service", () => ({
  createRefreshToken: jest.fn(),
  rotateRefreshToken: jest.fn(),
  revokeRefreshToken: jest.fn(),
  revokeAllPlayerTokens: jest.fn(),
  validateRefreshToken: jest.fn(),
}));

jest.mock("../db/player.repository", () => {
  const actual = jest.requireActual("../db/player.repository");
  return {
    ...actual,
    findById: jest.fn(),
    getAvatarUrl: jest.fn(),
  };
});

const request = require("supertest");
const { createGameApp } = require("../setup-server");
const { sign, verify } = require("../auth/jwt");
const refreshTokenService = require("../db/refresh-token.service");
const playerRepo = require("../db/player.repository");

export {};

const CSRF = { "X-Requested-With": "XMLHttpRequest" };
const ACCESS_TOKEN_COOKIE = "refreshToken=raw-refresh-token";

function setCookies(res: {
  headers: Record<string, string | string[]>;
}): string[] {
  const raw = res.headers["set-cookie"];
  if (!raw) return [];
  return Array.isArray(raw) ? raw : [raw];
}

function cookieFor(
  name: string,
  res: { headers: Record<string, string | string[]> },
): string | undefined {
  return setCookies(res).find((c) => c.startsWith(`${name}=`));
}

describe("auth routes", () => {
  let app: ReturnType<typeof createGameApp>;

  beforeAll(() => {
    app = createGameApp();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("CSRF custom-header middleware", () => {
    it("rejects a state-changing /api request without X-Requested-With", async () => {
      const res = await request(app.app)
        .post("/api/auth/logout")
        .set("Cookie", ACCESS_TOKEN_COOKIE);

      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(/CSRF/);
    });

    it("allows the same request with the custom header", async () => {
      refreshTokenService.revokeRefreshToken.mockResolvedValue(undefined);
      const res = await request(app.app)
        .post("/api/auth/logout")
        .set(CSRF)
        .set("Cookie", ACCESS_TOKEN_COOKIE);

      expect(res.status).toBe(200);
    });
  });

  describe("POST /api/auth/refresh", () => {
    it("401s when no refresh-token cookie is present", async () => {
      const res = await request(app.app).post("/api/auth/refresh").set(CSRF);
      expect(res.status).toBe(401);
      expect(res.body.error).toBe("Nema tokena za osvježavanje");
      expect(refreshTokenService.rotateRefreshToken).not.toHaveBeenCalled();
    });

    it("401s when the refresh token is invalid or expired", async () => {
      refreshTokenService.rotateRefreshToken.mockResolvedValue(null);
      const res = await request(app.app)
        .post("/api/auth/refresh")
        .set(CSRF)
        .set("Cookie", ACCESS_TOKEN_COOKIE);

      expect(res.status).toBe(401);
      expect(res.body.error).toBe("Nevažeći ili istekli token za osvježavanje");
    });

    it("401s when the rotated player no longer exists", async () => {
      refreshTokenService.rotateRefreshToken.mockResolvedValue({
        token: "new-raw",
        expiresAt: new Date(Date.now() + 60_000),
        playerId: "p1",
      });
      playerRepo.findById.mockResolvedValue(undefined);

      const res = await request(app.app)
        .post("/api/auth/refresh")
        .set(CSRF)
        .set("Cookie", ACCESS_TOKEN_COOKIE);

      expect(res.status).toBe(401);
      expect(res.body.error).toBe("Igrač nije pronađen");
    });

    it("rotates: returns a verifiable access token and re-sets a hardened cookie", async () => {
      refreshTokenService.rotateRefreshToken.mockResolvedValue({
        token: "new-raw",
        expiresAt: new Date(Date.now() + 60_000),
        playerId: "p1",
      });
      playerRepo.findById.mockResolvedValue({
        id: "p1",
        metaAccountId: "google:1",
        displayName: "Alice",
        avatarUrl: "/uploads/avatars/avatar_p1.webp?t=1",
      });
      playerRepo.getAvatarUrl.mockResolvedValue(
        "/uploads/avatars/avatar_p1.webp?t=1",
      );

      const res = await request(app.app)
        .post("/api/auth/refresh")
        .set(CSRF)
        .set("Cookie", ACCESS_TOKEN_COOKIE);

      expect(res.status).toBe(200);
      const claims = verify(res.body.accessToken);
      expect(claims.playerId).toBe("p1");
      expect(claims.accountId).toBe("google:1");
      expect(claims.displayName).toBe("Alice");
      expect(claims.avatarUrl).toBe("/uploads/avatars/avatar_p1.webp?t=1");

      const cookie = cookieFor("refreshToken", res)!;
      expect(cookie).toContain("refreshToken=new-raw");
      expect(cookie).toMatch(/HttpOnly/i);
      expect(cookie).toMatch(/SameSite=Strict/i);
      expect(cookie).toContain("Path=/api/auth");
    });
  });

  describe("POST /api/auth/logout", () => {
    it("revokes the presented refresh token and clears the cookie", async () => {
      refreshTokenService.revokeRefreshToken.mockResolvedValue(undefined);

      const res = await request(app.app)
        .post("/api/auth/logout")
        .set(CSRF)
        .set("Cookie", ACCESS_TOKEN_COOKIE);

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ ok: true });
      expect(refreshTokenService.revokeRefreshToken).toHaveBeenCalledWith(
        "raw-refresh-token",
      );
      const cookie = cookieFor("refreshToken", res)!;
      expect(cookie).toMatch(/refreshToken=;/);
      expect(cookie).toContain("Path=/api/auth");
    });

    it("is a no-op that still succeeds when no token is presented", async () => {
      const res = await request(app.app).post("/api/auth/logout").set(CSRF);

      expect(res.status).toBe(200);
      expect(refreshTokenService.revokeRefreshToken).not.toHaveBeenCalled();
    });
  });

  describe("POST /api/auth/logout-all", () => {
    it("401s without a Bearer access token", async () => {
      const res = await request(app.app).post("/api/auth/logout-all").set(CSRF);
      expect(res.status).toBe(401);
    });

    it("revokes every token for the authenticated player", async () => {
      const token = sign({
        playerId: "p1",
        accountId: "google:1",
        displayName: "Alice",
      });
      refreshTokenService.revokeAllPlayerTokens.mockResolvedValue(undefined);

      const res = await request(app.app)
        .post("/api/auth/logout-all")
        .set(CSRF)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ ok: true });
      expect(refreshTokenService.revokeAllPlayerTokens).toHaveBeenCalledWith(
        "p1",
      );
    });
  });

  describe("GET /api/auth/google (initiate guard)", () => {
    it("400s when Google OAuth is not configured", async () => {
      const res = await request(app.app).get("/api/auth/google");
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/not configured/);
    });
  });

  describe("GET /api/auth/google/callback (state validation)", () => {
    it("403s when the state query parameter is missing", async () => {
      const res = await request(app.app)
        .get("/api/auth/google/callback")
        .set("Cookie", "oauth_state=abc123");
      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(/stanja/);
    });

    it("403s when the state cookie is missing", async () => {
      const res = await request(app.app).get(
        "/api/auth/google/callback?state=abc123",
      );
      expect(res.status).toBe(403);
    });

    it("403s when the lengths differ", async () => {
      const res = await request(app.app)
        .get("/api/auth/google/callback?state=abc")
        .set("Cookie", "oauth_state=abc123");
      expect(res.status).toBe(403);
    });

    it("403s when the values differ but lengths match", async () => {
      const res = await request(app.app)
        .get("/api/auth/google/callback?state=zzz123")
        .set("Cookie", "oauth_state=abc123");
      expect(res.status).toBe(403);
    });

    it("clears the oauth_state cookie on every callback attempt", async () => {
      const res = await request(app.app)
        .get("/api/auth/google/callback?state=abc")
        .set("Cookie", "oauth_state=abc123");
      const cookie = cookieFor("oauth_state", res);
      expect(cookie).toBeDefined();
      expect(cookie).toMatch(/oauth_state=;/);
    });
  });
});
