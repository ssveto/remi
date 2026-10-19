// server/src/config/env.test.ts
//
// validateEnv used to call process.exit(1) directly, which made every branch
// untestable. It now returns the error list; these tests pin the branches and
// guarantee the process is never terminated from inside the validator.
import {
  resolveDevAuthEnabled,
  validateEnv,
  type EnvValidationInput,
} from "./env";

function validEnv(
  overrides: Partial<EnvValidationInput> = {},
): EnvValidationInput {
  return {
    NODE_ENV: "development",
    PORT: 3000,
    CORS_ORIGIN: "http://localhost:5173",
    DATABASE_URL: "postgresql://remi:remi@localhost:5432/remi_dev",
    TRUST_PROXY_HOPS: 0,
    MAX_ROOMS: 1000,
    MAX_PLAYERS_PER_ROOM: 10,
    AI_WORKER_POOL_SIZE: 0,
    MAX_SOCKET_CONNECTIONS: 1000,
    MAX_SOCKET_CONNECTIONS_PER_IP: 50,
    JWT_SECRET: "x".repeat(32),
    VOICE_CLIP_MAX_SECONDS: 5,
    ...overrides,
  };
}

describe("resolveDevAuthEnabled", () => {
  it("is off by default, as in .env.example", () => {
    expect(resolveDevAuthEnabled("development", undefined)).toBe(false);
    expect(resolveDevAuthEnabled("development", "false")).toBe(false);
  });

  it("can be enabled explicitly outside production", () => {
    expect(resolveDevAuthEnabled("development", "true")).toBe(true);
    expect(resolveDevAuthEnabled("test", "true")).toBe(true);
  });

  it("is always off in production, whatever .env says", () => {
    expect(resolveDevAuthEnabled("production", "true")).toBe(false);
    expect(resolveDevAuthEnabled("production", "false")).toBe(false);
    expect(resolveDevAuthEnabled("production", undefined)).toBe(false);
  });
});

describe("validateEnv", () => {
  it("returns no errors for a valid development config", () => {
    expect(validateEnv(validEnv())).toEqual([]);
  });

  it("never terminates the process — it returns the errors", () => {
    const exitSpy = jest.spyOn(process, "exit").mockImplementation((() => {
      throw new Error("process.exit must not be called");
    }) as never);

    expect(() =>
      validateEnv(validEnv({ CORS_ORIGIN: "*", PORT: 0 })),
    ).not.toThrow();
    expect(exitSpy).not.toHaveBeenCalled();

    exitSpy.mockRestore();
  });

  it("rejects a wildcard CORS origin", () => {
    expect(validateEnv(validEnv({ CORS_ORIGIN: "*" }))).toContain(
      "CORS_ORIGIN cannot be '*' when credentials are enabled",
    );
  });

  it("rejects .trycloudflare.com in production", () => {
    const errors = validateEnv(
      validEnv({
        NODE_ENV: "production",
        CORS_ORIGIN: "https://foo.trycloudflare.com",
        DATABASE_URL: "postgresql://u:p@h/db?sslmode=require",
      }),
    );
    expect(errors).toContain(
      "CORS_ORIGIN cannot contain .trycloudflare.com in production",
    );
  });

  it("requires sslmode= on the DATABASE_URL in production", () => {
    const errors = validateEnv(
      validEnv({
        NODE_ENV: "production",
        DATABASE_URL: "postgresql://u:p@h/db",
      }),
    );
    expect(errors).toContain(
      "DATABASE_URL must include ?sslmode= in production (e.g. sslmode=require)",
    );
  });

  it("rejects out-of-range PORT and TRUST_PROXY_HOPS", () => {
    expect(validateEnv(validEnv({ PORT: 70000 }))).toContain(
      "PORT must be between 1 and 65535",
    );
    expect(validateEnv(validEnv({ TRUST_PROXY_HOPS: -1 }))).toEqual(
      expect.arrayContaining([expect.stringContaining("TRUST_PROXY_HOPS")]),
    );
  });

  it("enforces the player-count bounds", () => {
    expect(validateEnv(validEnv({ MAX_PLAYERS_PER_ROOM: 1 }))).toEqual(
      expect.arrayContaining([expect.stringContaining("MAX_PLAYERS_PER_ROOM")]),
    );
    expect(validateEnv(validEnv({ MAX_PLAYERS_PER_ROOM: 11 }))).toEqual(
      expect.arrayContaining([expect.stringContaining("MAX_PLAYERS_PER_ROOM")]),
    );
  });

  it("requires a non-trivial JWT secret", () => {
    expect(validateEnv(validEnv({ JWT_SECRET: "" }))).toContain(
      "JWT_SECRET is required",
    );
    expect(validateEnv(validEnv({ JWT_SECRET: "short" }))).toEqual(
      expect.arrayContaining([
        expect.stringContaining("at least 32 characters"),
      ]),
    );
  });

  it("rejects socket caps that are not positive integers", () => {
    expect(validateEnv(validEnv({ MAX_SOCKET_CONNECTIONS: 0 }))).toContain(
      "MAX_SOCKET_CONNECTIONS must be a positive integer",
    );
    expect(
      validateEnv(validEnv({ MAX_SOCKET_CONNECTIONS_PER_IP: -5 })),
    ).toContain("MAX_SOCKET_CONNECTIONS_PER_IP must be a positive integer");
  });

  it("rejects a non-postgres DATABASE_URL", () => {
    expect(validateEnv(validEnv({ DATABASE_URL: "mysql://x" }))).toContain(
      "DATABASE_URL must start with 'postgresql://'",
    );
  });

  it("rejects an out-of-range voice clip length", () => {
    expect(validateEnv(validEnv({ VOICE_CLIP_MAX_SECONDS: 0 }))).toContain(
      "VOICE_CLIP_MAX_SECONDS must be between 1 and 30",
    );
    expect(validateEnv(validEnv({ VOICE_CLIP_MAX_SECONDS: 31 }))).toContain(
      "VOICE_CLIP_MAX_SECONDS must be between 1 and 30",
    );
  });

  it("does not make the dev login flag a fatal validation error", () => {
    // Production is handled by resolveDevAuthEnabled (forced off), not by
    // refusing to boot: a stale flag must not take the server down.
    expect(
      validateEnv(
        validEnv({
          NODE_ENV: "production",
          DATABASE_URL: "postgresql://u:p@h/db?sslmode=require",
        }),
      ),
    ).toEqual([]);
  });

  it("accumulates every error rather than short-circuiting", () => {
    const errors = validateEnv(
      validEnv({ CORS_ORIGIN: "*", PORT: -1, JWT_SECRET: "" }),
    );
    expect(errors.length).toBeGreaterThanOrEqual(3);
  });
});
