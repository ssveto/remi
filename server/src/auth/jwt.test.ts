// MUST come before any require() of ./jwt — env.ts caches process.env at module load.
process.env.JWT_SECRET = "test-secret-key-do-not-use-in-prod";

// Use require() (not import) so the env var is set before env.ts evaluates.
const { sign, verify } = require("./jwt") as typeof import("./jwt");
const jwt = require("jsonwebtoken") as typeof import("jsonwebtoken");

describe("jwt util", () => {
  it("roundtrip sign/verify", () => {
    const payload = {
      playerId: "p1",
      accountId: "google:123",
      displayName: "Alice",
    };
    const token = sign(payload);
    const decoded = verify(token);
    expect(decoded.playerId).toBe("p1");
    expect(decoded.accountId).toBe("google:123");
    expect(decoded.displayName).toBe("Alice");
  });

  it("rejects tampered token", () => {
    const token = sign({
      playerId: "p1",
      accountId: "google:123",
      displayName: "A",
    });
    expect(() => verify(token + "tampered")).toThrow();
  });

  it("rejects expired token", () => {
    const token = jwt.sign(
      { playerId: "p1", accountId: "i:1", displayName: "A" },
      "test-secret-key-do-not-use-in-prod",
      { expiresIn: 0 },
    );
    expect(() => verify(token)).toThrow();
  });
});
