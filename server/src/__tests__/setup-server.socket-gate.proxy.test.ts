// server/src/__tests__/setup-server.socket-gate.proxy.test.ts
//
// Same connection gate as setup-server.socket-gate.test.ts, but configured with
// TRUST_PROXY_HOPS=1 to exercise getSocketIp's X-Forwarded-For parsing. Behind a
// trusted proxy a client *can* inject its own left-hand XFF entries, so the
// per-IP cap must key off the Nth-from-right entry and ignore anything the
// client prepends. This is the part that would silently break IP-based DoS
// bounding if it regressed.
process.env.JWT_SECRET = "test-secret-key-do-not-use-in-prod-1234567890";
process.env.SKIP_AI_POOL = "true";
process.env.TRUST_PROXY_HOPS = "1";
process.env.MAX_SOCKET_CONNECTIONS_PER_IP = "1";

const { createGameApp } = require("../setup-server");
const { PROTOCOL_VERSION } = require("../../../shared");
const { ENV } = require("../config/env");

export {};

type Gate = (socket: unknown, next: (err?: Error) => void) => void;

interface FakeSocket {
  handshake: {
    address: string;
    auth: Record<string, unknown>;
    headers: Record<string, string>;
  };
  request: { headers: Record<string, string> };
  data: Record<string, unknown>;
  on: jest.Mock;
}

function makeSocket(opts: { ip?: string; xff?: string } = {}): FakeSocket {
  const headers: Record<string, string> = {};
  if (opts.xff !== undefined) headers["x-forwarded-for"] = opts.xff;
  return {
    handshake: {
      address: opts.ip ?? "127.0.0.1",
      auth: { protocolVersion: PROTOCOL_VERSION },
      headers,
    },
    request: { headers },
    data: {},
    on: jest.fn(),
  };
}

function runGate(gate: Gate, socket: unknown): Promise<Error | null> {
  return new Promise((resolve) => {
    gate(socket, (err?: Error) => resolve(err ?? null));
  });
}

describe("socket connection gate (trusted proxy XFF)", () => {
  let app: ReturnType<typeof createGameApp>;
  let gate: Gate;

  beforeAll(() => {
    expect(ENV.TRUST_PROXY_HOPS).toBe(1);
    app = createGameApp();
    const fns = (app.io.of("/") as unknown as { _fns: Gate[] })._fns;
    gate = fns[fns.length - 1];
  });

  afterAll(async () => {
    await app.close();
  });

  it("ignores client-prepended XFF entries when bucketing by IP", async () => {
    const a = makeSocket({ xff: "spoofed-by-a, 203.0.113.5" });
    expect(await runGate(gate, a)).toBeNull();
    expect(a.data.ip).toBe("203.0.113.5");

    // Same real client IP as seen by the trusted proxy, different (injected)
    // left entry -> the same bucket, so the cap of 1 rejects it.
    const b = makeSocket({ xff: "spoofed-by-b, 203.0.113.5" });
    expect((await runGate(gate, b))?.message).toBe(
      "Too many connections from this IP",
    );
  });

  it("treats a different real client IP as a separate bucket", async () => {
    const other = makeSocket({ xff: "203.0.113.9" });
    expect(await runGate(gate, other)).toBeNull();
    expect(other.data.ip).toBe("203.0.113.9");
  });

  it("falls back to the socket address when no XFF header is present", async () => {
    const a = makeSocket({ ip: "198.51.100.7" });
    expect(await runGate(gate, a)).toBeNull();
    expect(a.data.ip).toBe("198.51.100.7");

    const b = makeSocket({ ip: "198.51.100.7" });
    expect((await runGate(gate, b))?.message).toBe(
      "Too many connections from this IP",
    );
  });
});
