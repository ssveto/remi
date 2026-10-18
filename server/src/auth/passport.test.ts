// server/src/auth/passport.test.ts
//
// Unit coverage for the Google OAuth verify callback. The passport strategy is
// captured by mocking passport-google-oauth20 so the exact production callback
// registered in passport.ts can be driven directly — no network, no real OAuth.
//
// env.ts caches process.env at module load, so the OAuth/JWT settings must be
// set before anything transitively requiring env.ts.
process.env.JWT_SECRET = "test-secret-key-do-not-use-in-prod-1234567890";
process.env.OAUTH_GOOGLE_CLIENT_ID = "test-client-id";
process.env.OAUTH_GOOGLE_CLIENT_SECRET = "test-client-secret";
process.env.OAUTH_GOOGLE_CALLBACK_URL =
  "http://localhost/api/auth/google/callback";

const mockState: { verify?: (...args: any[]) => void } = {};

jest.mock("passport-google-oauth20", () => ({
  __esModule: true,
  Strategy: class FakeGoogleStrategy {
    name = "google";
    constructor(_options: unknown, verify: (...args: any[]) => void) {
      mockState.verify = verify;
    }
  },
}));

jest.mock("../db/accounts.repository", () => ({
  upsertByProvider: jest.fn(),
}));

jest.mock("../db/player.repository", () => {
  const actual = jest.requireActual("../db/player.repository");
  return { ...actual, getAvatarUrl: jest.fn() };
});

// Importing passport.ts registers the strategy (and captures its verify fn).
require("../auth/passport");

const { upsertByProvider } = require("../db/accounts.repository");
const { getAvatarUrl } = require("../db/player.repository");
const { verify } = require("./jwt");

export {};

describe("Google passport strategy verify callback", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("upserts the provider account and signs a token with the avatar", async () => {
    upsertByProvider.mockResolvedValue({
      playerId: "p1",
      accountId: "acct-1",
      displayName: "Alice",
    });
    getAvatarUrl.mockResolvedValue("/uploads/avatars/avatar_p1.webp?t=9");

    const done = jest.fn();
    await mockState.verify!(
      {},
      "access-token",
      "refresh-token",
      { id: "google-1", displayName: "Alice" },
      done,
    );

    expect(upsertByProvider).toHaveBeenCalledWith(
      "google",
      "google-1",
      "Alice",
    );
    expect(done).toHaveBeenCalledTimes(1);
    const [err, user] = done.mock.calls[0];
    expect(err).toBeNull();
    expect(user.playerId).toBe("p1");
    expect(user.accountId).toBe("acct-1");

    const claims = verify(user.token);
    expect(claims.playerId).toBe("p1");
    expect(claims.accountId).toBe("acct-1");
    expect(claims.avatarUrl).toBe("/uploads/avatars/avatar_p1.webp?t=9");
  });

  it("falls back to a generic display name when Google omits one", async () => {
    upsertByProvider.mockResolvedValue({
      playerId: "p2",
      accountId: "acct-2",
      displayName: "Google User",
    });
    getAvatarUrl.mockResolvedValue(null);

    const done = jest.fn();
    await mockState.verify!(
      {},
      "at",
      "rt",
      { id: "google-2", displayName: "" },
      done,
    );

    expect(upsertByProvider).toHaveBeenCalledWith(
      "google",
      "google-2",
      "Google User",
    );
    const [, user] = done.mock.calls[0];
    // No avatar row -> the claim is omitted, not an empty string.
    expect(verify(user.token).avatarUrl).toBeUndefined();
  });

  it("surfaces repository failures through done(err)", async () => {
    const boom = new Error("database unreachable");
    upsertByProvider.mockRejectedValue(boom);

    const done = jest.fn();
    await mockState.verify!(
      {},
      "at",
      "rt",
      { id: "google-3", displayName: "Bob" },
      done,
    );

    expect(done).toHaveBeenCalledTimes(1);
    const [err, user] = done.mock.calls[0];
    expect(err).toBe(boom);
    expect(user).toBeUndefined();
  });
});
