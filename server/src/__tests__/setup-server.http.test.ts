// server/src/__tests__/setup-server.http.test.ts
//
// HTTP-surface coverage for setup-server.ts: the /ready probe, the JSON 404
// for unknown /api routes (instead of the SPA shell), and the CSRF header
// check on state-changing /api requests.
//
// env.ts caches process.env at module load, so set everything it reads before
// requiring setup-server.
process.env.JWT_SECRET = "test-secret-key-do-not-use-in-prod-1234567890";
process.env.SKIP_AI_POOL = "true";
process.env.NODE_ENV = "test";

const { createGameApp } = require("../setup-server");
const request = require("supertest");

export {};

describe("setup-server HTTP surface", () => {
  let handle: ReturnType<typeof createGameApp>;

  beforeAll(() => {
    handle = createGameApp();
  });

  afterAll(async () => {
    await handle.close();
  });

  it("GET /health reports ok", async () => {
    const res = await request(handle.app).get("/health");
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("ok");
  });

  it("GET /ready returns a readiness verdict with dependency checks", async () => {
    const res = await request(handle.app).get("/ready");
    // 200 when the database is reachable, 503 when it is not — either way the
    // response must describe the check rather than fail opaquely.
    expect([200, 503]).toContain(res.status);
    expect(["ready", "degraded"]).toContain(res.body.status);
    expect(res.body.checks).toBeDefined();
    expect(["ok", "error"]).toContain(res.body.checks.database);
  });

  it("GET /metrics reports operational counters", async () => {
    const res = await request(handle.app).get("/metrics");
    expect(res.status).toBe(200);
    expect(typeof res.body.uptimeSeconds).toBe("number");
    expect(res.body).toHaveProperty("activeGames");
  });

  it("returns JSON 404 for unknown /api routes, not the SPA shell", async () => {
    const res = await request(handle.app).get("/api/does-not-exist");
    expect(res.status).toBe(404);
    expect(res.headers["content-type"]).toMatch(/application\/json/);
    expect(res.body.error).toBe("Nije pronađeno");
  });

  it("rejects state-changing /api requests without the CSRF header", async () => {
    const res = await request(handle.app).post("/api/anything");
    expect(res.status).toBe(403);
  });

  it("rejects state-changing /api requests with the wrong CSRF header value", async () => {
    const res = await request(handle.app)
      .post("/api/anything")
      .set("X-Requested-With", "not-xmlhttprequest");
    expect(res.status).toBe(403);
  });

  it("lets a correctly-headered state-changing request through to routing", async () => {
    // Passes CSRF, then falls through to the JSON 404 for the unknown route.
    const res = await request(handle.app)
      .post("/api/anything")
      .set("X-Requested-With", "XMLHttpRequest");
    expect(res.status).toBe(404);
  });
});
