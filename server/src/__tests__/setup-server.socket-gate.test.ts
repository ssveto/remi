// server/src/__tests__/setup-server.socket-gate.test.ts
//
// Security-critical coverage for the socket.io connection gate in
// setup-server.ts: the global cap, the per-IP cap, and token validation run in
// `io.use` before any socket can join a room. There was previously zero real
// coverage of this code path.
//
// Rather than spin up a real engine.io client (socket.io-client is not a server
// dependency), we pull the registered middleware off the namespace and drive it
// with fake sockets. That exercises the exact production handler, including the
// per-IP counter bookkeeping in its closure.
//
// env.ts caches process.env at module load, so every cap/secret must be set
// before setup-server (and therefore env.ts) is required.
process.env.JWT_SECRET = "test-secret-key-do-not-use-in-prod-1234567890";
process.env.SKIP_AI_POOL = "true";
process.env.TRUST_PROXY_HOPS = "0";
process.env.MAX_SOCKET_CONNECTIONS = "3";
process.env.MAX_SOCKET_CONNECTIONS_PER_IP = "2";

const { createGameApp } = require("../setup-server");
const { sign } = require("../auth/jwt");
const { PROTOCOL_VERSION } = require("../../../shared");
const { ENV } = require("../config/env");

export {};

const MAX_CONNECTIONS: number = ENV.MAX_SOCKET_CONNECTIONS;
const MAX_PER_IP: number = ENV.MAX_SOCKET_CONNECTIONS_PER_IP;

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
  fireDisconnect: () => void;
}

function makeSocket(
  opts: {
    ip?: string;
    token?: string;
    xff?: string;
    protocolVersion?: unknown;
  } = {},
): FakeSocket {
  const headers: Record<string, string> = {};
  if (opts.xff) headers["x-forwarded-for"] = opts.xff;
  const disconnectHandlers: Array<() => void> = [];
  const auth: Record<string, unknown> = {
    protocolVersion:
      opts.protocolVersion === undefined
        ? PROTOCOL_VERSION
        : opts.protocolVersion,
  };
  if (opts.token !== undefined) auth.token = opts.token;

  return {
    handshake: { address: opts.ip ?? "127.0.0.1", auth, headers },
    request: { headers },
    data: {},
    on: jest.fn((event: string, cb: () => void) => {
      if (event === "disconnect") disconnectHandlers.push(cb);
    }),
    fireDisconnect: () => disconnectHandlers.forEach((cb) => cb()),
  };
}

/** Resolve with the rejection Error, or null when the gate admits the socket. */
function runGate(gate: Gate, socket: unknown): Promise<Error | null> {
  return new Promise((resolve) => {
    gate(socket, (err?: Error) => resolve(err ?? null));
  });
}

describe("socket connection gate", () => {
  let app: ReturnType<typeof createGameApp>;
  let gate: Gate;
  let originalClientsCount: number;

  beforeAll(() => {
    expect(MAX_CONNECTIONS).toBe(3);
    expect(MAX_PER_IP).toBe(2);

    app = createGameApp();
    // The single io.use handler is the last entry registered on the namespace.
    const fns = (app.io.of("/") as unknown as { _fns: Gate[] })._fns;
    gate = fns[fns.length - 1];
  });

  beforeEach(() => {
    originalClientsCount = app.io.engine.clientsCount;
  });

  afterEach(() => {
    // Global-cap tests mutate this directly; always restore.
    (app.io.engine as unknown as { clientsCount: number }).clientsCount =
      originalClientsCount;
  });

  afterAll(async () => {
    await app.close();
  });

  it("admits a tokenless connection as a guest and records its IP", async () => {
    const socket = makeSocket({ ip: "10.1.0.1" });
    const err = await runGate(gate, socket);

    expect(err).toBeNull();
    expect(socket.data.isGuest).toBe(true);
    expect(socket.data.accountId).toBeUndefined();
    expect(socket.data.ip).toBe("10.1.0.1");
  });

  it("rejects a client built against a different protocol revision", async () => {
    const socket = makeSocket({ protocolVersion: PROTOCOL_VERSION + 1 });
    const err = await runGate(gate, socket);

    expect(err?.message.startsWith("protocol-mismatch")).toBe(true);
    // No identity is assigned and no disconnect bookkeeping is registered for a
    // rejected socket.
    expect(socket.data.isGuest).toBeUndefined();
    expect(socket.on).not.toHaveBeenCalledWith(
      "disconnect",
      expect.any(Function),
    );
  });

  it("rejects a client that sends no protocol version at all", async () => {
    const socket = makeSocket({ protocolVersion: null });
    const err = await runGate(gate, socket);

    expect(err?.message.startsWith("protocol-mismatch")).toBe(true);
  });

  it("admits a valid token and populates identity from its claims", async () => {
    const token = sign({
      playerId: "player-1",
      accountId: "google:1",
      displayName: "Alice",
      avatarUrl: "/uploads/avatars/avatar_player-1.webp?t=1",
    });
    const socket = makeSocket({ ip: "10.1.0.2", token });
    const err = await runGate(gate, socket);

    expect(err).toBeNull();
    expect(socket.data.isGuest).toBe(false);
    expect(socket.data.accountId).toBe("google:1");
    expect(socket.data.playerId).toBe("player-1");
    expect(socket.data.avatarUrl).toBe(
      "/uploads/avatars/avatar_player-1.webp?t=1",
    );
  });

  it("rejects an invalid token instead of silently downgrading to guest", async () => {
    const socket = makeSocket({ ip: "10.1.0.3", token: "not-a-real-token" });
    const err = await runGate(gate, socket);

    expect(err).toBeInstanceOf(Error);
    expect(err?.message).toBe("Invalid or expired token");
    // Critically: no identity or guest flag may be assigned on rejection.
    expect(socket.data.isGuest).toBeUndefined();
    expect(socket.data.playerId).toBeUndefined();
  });

  it("rejects everything once the global capacity is reached", async () => {
    (app.io.engine as unknown as { clientsCount: number }).clientsCount =
      MAX_CONNECTIONS;

    const guest = makeSocket({ ip: "10.2.0.1" });
    expect((await runGate(gate, guest))?.message).toBe("Server at capacity");

    // A valid token must not bypass the capacity check either.
    const token = sign({ playerId: "p", accountId: "a", displayName: "A" });
    const authed = makeSocket({ ip: "10.2.0.2", token });
    expect((await runGate(gate, authed))?.message).toBe("Server at capacity");
  });

  it("enforces the per-IP cap and isolates other IPs from it", async () => {
    const ip = "10.3.0.1";
    for (let i = 0; i < MAX_PER_IP; i++) {
      expect(await runGate(gate, makeSocket({ ip }))).toBeNull();
    }

    expect((await runGate(gate, makeSocket({ ip })))?.message).toBe(
      "Too many connections from this IP",
    );

    // A different IP has its own bucket and is unaffected.
    expect(await runGate(gate, makeSocket({ ip: "10.3.0.2" }))).toBeNull();
  });

  it("checks the per-IP cap before token validation", async () => {
    const ip = "10.4.0.1";
    for (let i = 0; i < MAX_PER_IP; i++) {
      await runGate(gate, makeSocket({ ip }));
    }

    // Even a garbage token gets the cap error, not the token error — the cap
    // must not depend on (or leak information about) the credential.
    const bad = makeSocket({ ip, token: "garbage" });
    expect((await runGate(gate, bad))?.message).toBe(
      "Too many connections from this IP",
    );
  });

  it("frees a per-IP slot when a connection disconnects", async () => {
    const ip = "10.5.0.1";
    const sockets: FakeSocket[] = [];
    for (let i = 0; i < MAX_PER_IP; i++) {
      const s = makeSocket({ ip });
      sockets.push(s);
      expect(await runGate(gate, s)).toBeNull();
    }

    // At cap: rejected.
    expect((await runGate(gate, makeSocket({ ip })))?.message).toBe(
      "Too many connections from this IP",
    );

    // One disconnects -> a slot opens up.
    sockets[0].fireDisconnect();
    expect(await runGate(gate, makeSocket({ ip }))).toBeNull();
  });

  it("does not register a disconnect handler for rejected connections", async () => {
    (app.io.engine as unknown as { clientsCount: number }).clientsCount =
      MAX_CONNECTIONS;

    const socket = makeSocket({ ip: "10.6.0.1" });
    await runGate(gate, socket);

    expect(socket.on).not.toHaveBeenCalled();
  });

  it("does not increment the per-IP counter for a rejected token", async () => {
    const ip = "10.7.0.1";
    // Burn one rejection with a bad token...
    await runGate(gate, makeSocket({ ip, token: "garbage" }));
    // ...then the full per-IP allowance should still be available.
    for (let i = 0; i < MAX_PER_IP; i++) {
      expect(await runGate(gate, makeSocket({ ip }))).toBeNull();
    }
    expect((await runGate(gate, makeSocket({ ip })))?.message).toBe(
      "Too many connections from this IP",
    );
  });
});
