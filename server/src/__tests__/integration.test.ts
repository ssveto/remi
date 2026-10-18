// server/src/__tests__/integration.test.ts
import request from "supertest";
import { createGameApp } from "../setup-server";

describe("HTTP Integration", () => {
  let app: ReturnType<typeof createGameApp>;

  beforeAll(() => {
    process.env.SKIP_AI_POOL = "true";
    app = createGameApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it("health check returns ok", async () => {
    const res = await request(app.app).get("/health");
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("ok");
  });

  it("room list returns array", async () => {
    const res = await request(app.app).get("/rooms");
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.rooms)).toBe(true);
  });

  it("returns 400 (not 500) for a malformed percent-encoded path", async () => {
    // Path-traversal scanner probe that makes Express throw a URIError with
    // statusCode 400. The central handler must honour the status, not blanket 500.
    const res = await request(app.app).get(
      "/..%c0%af..%c0%af..%c0%af..%c0%af..%c0%af..%c0%af.env",
    );
    expect(res.status).toBe(400);
  });
});
