// server/src/middleware/auth.test.ts
//
// Unit tests for the Bearer-token gate used by every authenticated API route.
process.env.JWT_SECRET = "test-secret-key-do-not-use-in-prod-1234567890";

const express = require("express");
const request = require("supertest");
const jwt = require("jsonwebtoken");
const { requireAuth } = require("./auth");
const { sign } = require("../auth/jwt");

export {};

const app = express();
app.get("/protected", requireAuth, (req: any, res: any) => {
  res.json({ playerId: req.user.playerId, accountId: req.user.accountId });
});

describe("requireAuth", () => {
  it("401s when the Authorization header is absent", async () => {
    const res = await request(app).get("/protected");
    expect(res.status).toBe(401);
    expect(res.body.message).toBeTruthy();
  });

  it("401s for a non-Bearer scheme", async () => {
    const res = await request(app)
      .get("/protected")
      .set("Authorization", "Basic dXNlcjpwYXNz");
    expect(res.status).toBe(401);
  });

  it("401s for a malformed Bearer token", async () => {
    const res = await request(app)
      .get("/protected")
      .set("Authorization", "Bearer not-a-jwt");
    expect(res.status).toBe(401);
  });

  it("401s for an empty Bearer token", async () => {
    const res = await request(app)
      .get("/protected")
      .set("Authorization", "Bearer ");
    expect(res.status).toBe(401);
  });

  it("401s for an expired token", async () => {
    const expired = jwt.sign(
      { playerId: "p1", accountId: "google:1", displayName: "A" },
      process.env.JWT_SECRET,
      { expiresIn: 0 },
    );
    const res = await request(app)
      .get("/protected")
      .set("Authorization", `Bearer ${expired}`);
    expect(res.status).toBe(401);
  });

  it("attaches the verified claims and calls through for a valid token", async () => {
    const token = sign({
      playerId: "p1",
      accountId: "google:1",
      displayName: "Alice",
    });
    const res = await request(app)
      .get("/protected")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ playerId: "p1", accountId: "google:1" });
  });
});
