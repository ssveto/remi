// server/src/http/admin-access.test.ts
//
// The admin gate. This is the only authorization check in the codebase, so the
// tests pin its refusal cases harder than its success case:
//
//   - no token            -> 401 (requireAuth)
//   - valid non-admin     -> 403
//   - allowlist empty     -> 403 for everyone (fail closed, the important one)
//   - allowlisted account -> 200
//
// The allowlist key is `accountId`, never `playerId` or `displayName`.
process.env.JWT_SECRET = "test-secret-key-do-not-use-in-prod-1234567890";

const express = require("express");
const request = require("supertest");
const { requireAdmin, requireAuth } = require("../middleware/auth");
const { sign } = require("../auth/jwt");
const { ENV } = require("../config/env");

export {};

const app = express();
app.get("/admin", requireAuth, requireAdmin, (req: any, res: any) => {
  res.json({ accountId: req.user.accountId, isAdmin: true });
});

/** `ENV` is `as const` for types only; the runtime object is mutable. */
const env = ENV as { ADMIN_ACCOUNT_IDS: string };

function tokenFor(payload: {
  accountId: string;
  playerId?: string;
  displayName?: string;
}) {
  return sign({
    accountId: payload.accountId,
    playerId: payload.playerId ?? "player-1",
    displayName: payload.displayName ?? "Tester",
  });
}

describe("requireAdmin", () => {
  const original = env.ADMIN_ACCOUNT_IDS;

  afterEach(() => {
    env.ADMIN_ACCOUNT_IDS = original;
  });

  it("401s without a token", async () => {
    env.ADMIN_ACCOUNT_IDS = "acct-admin";

    const res = await request(app).get("/admin");

    expect(res.status).toBe(401);
  });

  it("allows an allowlisted account", async () => {
    env.ADMIN_ACCOUNT_IDS = "acct-admin";

    const res = await request(app)
      .get("/admin")
      .set("Authorization", `Bearer ${tokenFor({ accountId: "acct-admin" })}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ accountId: "acct-admin", isAdmin: true });
  });

  it("403s a valid token whose account is not listed", async () => {
    env.ADMIN_ACCOUNT_IDS = "acct-admin";

    const res = await request(app)
      .get("/admin")
      .set("Authorization", `Bearer ${tokenFor({ accountId: "acct-other" })}`);

    expect(res.status).toBe(403);
    expect(res.body.message).toBe("Admin access required");
  });

  it("fails closed when the allowlist is empty", async () => {
    // The forgotten-env-var case. Empty must mean "nobody", not "everybody".
    env.ADMIN_ACCOUNT_IDS = "";

    const res = await request(app)
      .get("/admin")
      .set("Authorization", `Bearer ${tokenFor({ accountId: "acct-admin" })}`);

    expect(res.status).toBe(403);
  });

  it("fails closed for a whitespace-only allowlist", async () => {
    env.ADMIN_ACCOUNT_IDS = "   ,  , ";

    const res = await request(app)
      .get("/admin")
      .set("Authorization", `Bearer ${tokenFor({ accountId: "acct-admin" })}`);

    expect(res.status).toBe(403);
  });

  it("keys on accountId, not playerId", async () => {
    // A token whose playerId happens to equal the allowed *account* id must not
    // pass: they are different namespaces.
    env.ADMIN_ACCOUNT_IDS = "acct-admin";

    const res = await request(app)
      .get("/admin")
      .set(
        "Authorization",
        `Bearer ${tokenFor({ accountId: "acct-other", playerId: "acct-admin" })}`,
      );

    expect(res.status).toBe(403);
  });

  it("keys on accountId, not displayName", async () => {
    env.ADMIN_ACCOUNT_IDS = "acct-admin";

    const res = await request(app)
      .get("/admin")
      .set(
        "Authorization",
        `Bearer ${tokenFor({ accountId: "acct-other", displayName: "acct-admin" })}`,
      );

    expect(res.status).toBe(403);
  });

  it("accepts any one of several listed accounts", async () => {
    env.ADMIN_ACCOUNT_IDS = "acct-a, acct-b ,acct-c";

    for (const accountId of ["acct-a", "acct-b", "acct-c"]) {
      const res = await request(app)
        .get("/admin")
        .set("Authorization", `Bearer ${tokenFor({ accountId })}`);

      expect(res.status).toBe(200);
    }
  });

  it("denies when it runs before requireAuth", async () => {
    // Misordering the middleware must not open the surface; a missing
    // `req.user` is a denial.
    const misordered = express();
    misordered.get("/admin", requireAdmin, (_req: any, res: any) => {
      res.json({ leaked: true });
    });
    env.ADMIN_ACCOUNT_IDS = "acct-admin";

    const res = await request(misordered)
      .get("/admin")
      .set("Authorization", `Bearer ${tokenFor({ accountId: "acct-admin" })}`);

    expect(res.status).toBe(403);
    expect(res.body.leaked).toBeUndefined();
  });
});
