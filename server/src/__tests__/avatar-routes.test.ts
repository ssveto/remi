// server/src/__tests__/avatar-routes.test.ts
//
// Route-level coverage for avatar upload/delete — previously untested. sharp and
// the filesystem writes are stubbed so the tests exercise the route's validation
// and bookkeeping logic without native image processing or real disk writes.
//
// env.ts caches process.env at module load, so set the secret before requiring
// setup-server.
process.env.JWT_SECRET = "test-secret-key-do-not-use-in-prod-1234567890";
process.env.SKIP_AI_POOL = "true";
process.env.NODE_ENV = "test";

const mockMetadata = jest.fn();

jest.mock("sharp", () => {
  const pipeline = {
    metadata: (...args: unknown[]) => mockMetadata(...args),
    resize: jest.fn().mockReturnThis(),
    webp: jest.fn().mockReturnThis(),
    toBuffer: jest.fn().mockResolvedValue(Buffer.from("webp-bytes")),
  };
  return { __esModule: true, default: jest.fn(() => pipeline) };
});

jest.mock("node:fs", () => {
  const actual = jest.requireActual("node:fs") as typeof import("node:fs");
  return {
    ...actual,
    promises: {
      ...actual.promises,
      writeFile: jest.fn().mockResolvedValue(undefined),
      unlink: jest.fn().mockResolvedValue(undefined),
    },
  };
});

jest.mock("../db/player.repository", () => {
  const actual = jest.requireActual("../db/player.repository");
  return {
    ...actual,
    getAvatarUrl: jest.fn(),
    updateAvatarUrl: jest.fn(),
    clearAvatarUrl: jest.fn(),
  };
});

const request = require("supertest");
const { createGameApp } = require("../setup-server");
const { sign, verify } = require("../auth/jwt");
const fs = require("node:fs");
const playerRepo = require("../db/player.repository");

export {};

const CSRF = { "X-Requested-With": "XMLHttpRequest" };

// Minimal valid PNG signature + padding so detectImageType accepts the bytes.
const PNG_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(8),
]);

function bearer(): string {
  return `Bearer ${sign({
    playerId: "p1",
    accountId: "acct-1",
    displayName: "Alice",
  })}`;
}

describe("avatar routes", () => {
  let app: ReturnType<typeof createGameApp>;

  beforeAll(() => {
    app = createGameApp();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockMetadata.mockResolvedValue({ width: 256, height: 256 });
  });

  describe("POST /api/players/me/avatar", () => {
    it("401s without an access token", async () => {
      const res = await request(app.app)
        .post("/api/players/me/avatar")
        .set(CSRF);

      expect(res.status).toBe(401);
    });

    it("400s when no file is attached", async () => {
      const res = await request(app.app)
        .post("/api/players/me/avatar")
        .set(CSRF)
        .set("Authorization", bearer());

      expect(res.status).toBe(400);
      expect(res.body.code).toBe("INVALID_INPUT");
      expect(res.body.message).toBe("Nije poslana datoteka");
    });

    it("400s when the bytes are not a supported image", async () => {
      const res = await request(app.app)
        .post("/api/players/me/avatar")
        .set(CSRF)
        .set("Authorization", bearer())
        .attach("avatar", Buffer.from("definitely not an image"), {
          filename: "bad.png",
          contentType: "image/png",
        });

      expect(res.status).toBe(400);
      expect(res.body.message).toBe("Nevažeća slika");
      expect(playerRepo.updateAvatarUrl).not.toHaveBeenCalled();
    });

    it("400s when the decoder cannot read dimensions", async () => {
      mockMetadata.mockResolvedValueOnce({
        width: undefined,
        height: undefined,
      });

      const res = await request(app.app)
        .post("/api/players/me/avatar")
        .set(CSRF)
        .set("Authorization", bearer())
        .attach("avatar", PNG_BYTES, {
          filename: "me.png",
          contentType: "image/png",
        });

      expect(res.status).toBe(400);
      expect(res.body.message).toBe("Sliku nije moguće pročitati");
    });

    it("re-encodes, persists the URL and returns a re-signed token", async () => {
      playerRepo.getAvatarUrl.mockResolvedValue(null);

      const res = await request(app.app)
        .post("/api/players/me/avatar")
        .set(CSRF)
        .set("Authorization", bearer())
        .attach("avatar", PNG_BYTES, {
          filename: "me.png",
          contentType: "image/png",
        });

      expect(res.status).toBe(200);
      expect(res.body.avatarUrl).toMatch(
        /^\/uploads\/avatars\/avatar_p1\.webp\?t=\d+$/,
      );
      expect(typeof res.body.accessToken).toBe("string");
      expect(verify(res.body.accessToken).avatarUrl).toBe(res.body.avatarUrl);
      expect(playerRepo.updateAvatarUrl).toHaveBeenCalledWith(
        "p1",
        res.body.avatarUrl,
      );
      expect(fs.promises.writeFile).toHaveBeenCalled();
    });
  });

  describe("DELETE /api/players/me/avatar", () => {
    it("401s without an access token", async () => {
      const res = await request(app.app)
        .delete("/api/players/me/avatar")
        .set(CSRF);

      expect(res.status).toBe(401);
    });

    it("clears the stored avatar and returns a token without an avatar claim", async () => {
      playerRepo.getAvatarUrl.mockResolvedValue(
        "/uploads/avatars/avatar_p1.webp?t=1",
      );

      const res = await request(app.app)
        .delete("/api/players/me/avatar")
        .set(CSRF)
        .set("Authorization", bearer());

      expect(res.status).toBe(200);
      expect(res.body.ok).toBe(true);
      expect(playerRepo.clearAvatarUrl).toHaveBeenCalledWith("p1");
      expect(fs.promises.unlink).toHaveBeenCalled();
      expect(verify(res.body.accessToken).avatarUrl).toBeUndefined();
    });
  });
});
