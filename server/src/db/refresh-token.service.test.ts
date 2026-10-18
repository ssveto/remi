// server/src/db/refresh-token.service.test.ts
//
// Unit tests for refresh-token rotation/replay handling with a faked
// repository (no database required).
import crypto from "node:crypto";
import {
  createRefreshToken,
  rotateRefreshToken,
  revokeAllPlayerTokens,
  revokeRefreshToken,
  validateRefreshToken,
} from "./refresh-token.service";
import * as repo from "./refresh-tokens.repository";

jest.mock("./refresh-tokens.repository", () => ({
  insert: jest.fn(),
  findByHash: jest.fn(),
  revoke: jest.fn(),
  revokeIfActive: jest.fn(),
  revokeAllByPlayer: jest.fn(),
}));

const mockRepo = repo as jest.Mocked<typeof repo>;

const sha256 = (value: string) =>
  crypto.createHash("sha256").update(value).digest("hex");

const future = () => new Date(Date.now() + 60_000);
const past = () => new Date(Date.now() - 60_000);

beforeEach(() => {
  jest.clearAllMocks();
});

describe("createRefreshToken", () => {
  it("stores only a sha256 hash of the opaque token and returns the raw token", async () => {
    const { token, expiresAt } = await createRefreshToken("p1");

    expect(token).toMatch(/^[0-9a-f]{80}$/);
    expect(mockRepo.insert).toHaveBeenCalledTimes(1);
    const [playerId, hash, expiry] = mockRepo.insert.mock.calls[0];
    expect(playerId).toBe("p1");
    expect(hash).toBe(sha256(token));
    expect(hash).not.toBe(token);
    expect(expiry).toEqual(expiresAt);
  });
});

describe("validateRefreshToken", () => {
  it("hashes the raw token when looking it up", async () => {
    mockRepo.findByHash.mockResolvedValue({
      id: "t1",
      playerId: "p1",
      expiresAt: future(),
      revoked: false,
    });

    const result = await validateRefreshToken("raw-token");

    expect(mockRepo.findByHash).toHaveBeenCalledWith(sha256("raw-token"));
    expect(result).toEqual({ playerId: "p1", tokenId: "t1" });
  });

  it("returns null when the token is unknown", async () => {
    mockRepo.findByHash.mockResolvedValue(undefined);
    await expect(validateRefreshToken("raw")).resolves.toBeNull();
  });

  it("returns null when the token is revoked", async () => {
    mockRepo.findByHash.mockResolvedValue({
      id: "t1",
      playerId: "p1",
      expiresAt: future(),
      revoked: true,
    });
    await expect(validateRefreshToken("raw")).resolves.toBeNull();
  });

  it("returns null when the token has expired", async () => {
    mockRepo.findByHash.mockResolvedValue({
      id: "t1",
      playerId: "p1",
      expiresAt: past(),
      revoked: false,
    });
    await expect(validateRefreshToken("raw")).resolves.toBeNull();
  });
});

describe("revokeRefreshToken", () => {
  it("revokes the record when it exists", async () => {
    mockRepo.findByHash.mockResolvedValue({
      id: "t1",
      playerId: "p1",
      expiresAt: future(),
      revoked: false,
    });

    await revokeRefreshToken("raw");

    expect(mockRepo.revoke).toHaveBeenCalledWith("t1");
  });

  it("does nothing when the token is unknown", async () => {
    mockRepo.findByHash.mockResolvedValue(undefined);
    await revokeRefreshToken("raw");
    expect(mockRepo.revoke).not.toHaveBeenCalled();
  });
});

describe("revokeAllPlayerTokens", () => {
  it("delegates to the repository", async () => {
    await revokeAllPlayerTokens("p1");
    expect(mockRepo.revokeAllByPlayer).toHaveBeenCalledWith("p1");
  });
});

describe("rotateRefreshToken", () => {
  it("returns null for an invalid token without attempting a rotation", async () => {
    mockRepo.findByHash.mockResolvedValue(undefined);

    await expect(rotateRefreshToken("raw")).resolves.toBeNull();
    expect(mockRepo.revokeIfActive).not.toHaveBeenCalled();
    expect(mockRepo.insert).not.toHaveBeenCalled();
  });

  it("rotates an active token: revoke old, issue a new one", async () => {
    mockRepo.findByHash.mockResolvedValue({
      id: "t1",
      playerId: "p1",
      expiresAt: future(),
      revoked: false,
    });
    mockRepo.revokeIfActive.mockResolvedValue(true);

    const result = await rotateRefreshToken("raw");

    expect(mockRepo.revokeIfActive).toHaveBeenCalledWith("t1");
    expect(mockRepo.insert).toHaveBeenCalledTimes(1);
    expect(result).not.toBeNull();
    expect(result!.playerId).toBe("p1");
    expect(result!.token).toMatch(/^[0-9a-f]{80}$/);
    // The new token is hashed before storage.
    expect(mockRepo.insert.mock.calls[0][1]).toBe(sha256(result!.token));
  });

  it("treats a lost compare-and-set as replay and revokes every device", async () => {
    mockRepo.findByHash.mockResolvedValue({
      id: "t1",
      playerId: "p1",
      expiresAt: future(),
      revoked: false,
    });
    mockRepo.revokeIfActive.mockResolvedValue(false);

    const result = await rotateRefreshToken("raw");

    expect(result).toBeNull();
    expect(mockRepo.revokeAllByPlayer).toHaveBeenCalledWith("p1");
    expect(mockRepo.insert).not.toHaveBeenCalled();
  });
});
