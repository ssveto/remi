// bench/load-socket.ts
//
// Socket tier: how many rooms/clients can the server hold, and what does a
// turn cost in latency and bandwidth?
//
//   MAX_SOCKET_CONNECTIONS_PER_IP=500 npm run dev:server   # >50 clients
//   npm run bench:load:socket
//
// Each simulated player logs in through the dev endpoint, so everyone has a
// distinct playerId — that exercises the real auth path and, importantly, gives
// each client its own rate-limit bucket (guests are keyed per IP).
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { summarize, printTable, writeResults } from "./lib/stats";
import {
  PROTOCOL_VERSION,
  decodeGameState,
  decodeGameStateDelta,
  isEncodedGameState,
  isEncodedGameStateDelta,
} from "../shared/index";

const BASE = (process.env.LOAD_URL ?? "http://127.0.0.1:3000").replace(
  /\/$/,
  "",
);
const MAX_PLAYERS = 4;
const ACTIONS_PER_ROOM = Number(process.env.LOAD_TURNS ?? 12);
const SOAK_MS = Number(process.env.LOAD_SOAK_MS ?? 0);
/**
 * Unique per process so repeated runs don't collide: dev login keys the player
 * on its name, and a player from an earlier run is still "in another room"
 * until the idle-room sweep removes it.
 */
const RUN_ID = `L${Date.now().toString(36)}`;
const SCENARIOS = (process.env.LOAD_SCENARIOS ?? "baseline,mid,high")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

interface Scenario {
  name: string;
  rooms: number;
  players: number;
}

const PROFILES: Record<string, Scenario> = {
  baseline: { name: "baseline", rooms: 10, players: MAX_PLAYERS },
  mid: { name: "mid", rooms: 25, players: MAX_PLAYERS },
  high: { name: "high", rooms: 50, players: MAX_PLAYERS },
};

/** Load socket.io-client from the client workspace (not hoisted to root). */
async function loadSocketClient(): Promise<{
  io: (url: string, opts: Record<string, unknown>) => any;
}> {
  const entry = path.resolve(
    import.meta.dirname,
    "../client/node_modules/socket.io-client/build/esm/index.js",
  );
  return import(pathToFileURL(entry).href);
}

interface Player {
  name: string;
  token: string;
  playerId: string;
  socket: any;
}

async function devLogin(
  name: string,
): Promise<{ token: string; playerId: string }> {
  const res = await fetch(`${BASE}/api/auth/dev/login`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Requested-With": "XMLHttpRequest",
    },
    body: JSON.stringify({ name }),
  });
  if (!res.ok) {
    throw new Error(
      `dev login failed (${res.status}). Is DEV_AUTH_ENABLED=true and NODE_ENV=development?`,
    );
  }
  const data = (await res.json()) as { accessToken: string; playerId: string };
  return { token: data.accessToken, playerId: data.playerId };
}

/** Resolve on the first matching event, or reject on timeout. */
function once(
  socket: any,
  event: string,
  predicate: (payload: any) => boolean = () => true,
  timeoutMs = 10_000,
): Promise<any> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`timeout waiting for ${event}`));
    }, timeoutMs);

    const handler = (payload: any): void => {
      if (!predicate(payload)) return;
      clearTimeout(timer);
      socket.off(event, handler);
      resolve(payload);
    };
    socket.on(event, handler);
  });
}

async function connectPlayer(
  io: (url: string, opts: Record<string, unknown>) => any,
  name: string,
): Promise<Player> {
  const { token, playerId } = await devLogin(name);
  const socket = io(BASE, {
    auth: { token, protocolVersion: PROTOCOL_VERSION },
    transports: ["websocket"],
    reconnection: false,
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("connect timeout")),
      10_000,
    );
    socket.once("connect", () => {
      clearTimeout(timer);
      resolve();
    });
    socket.once("connect_error", (err: Error) => {
      clearTimeout(timer);
      reject(err);
    });
  });
  return { name, token, playerId, socket };
}

interface RoomResult {
  roomId: string;
  latencies: number[];
  errors: number;
  broadcasts: number;
  bytesReceived: number;
  /** MY_HAND_UPDATE payloads received and their total size. */
  handUpdates: number;
  handBytes: number;
  /** Set when the room failed to start. */
  error?: string;
}

async function runRoom(
  io: (url: string, opts: Record<string, unknown>) => any,
  roomIndex: number,
  playerCount: number,
): Promise<RoomResult> {
  const result: RoomResult = {
    roomId: "",
    latencies: [],
    errors: 0,
    broadcasts: 0,
    bytesReceived: 0,
    handUpdates: 0,
    handBytes: 0,
  };

  const tag = `${RUN_ID}-${roomIndex}`;
  const players = await Promise.all(
    Array.from({ length: playerCount }, (_, i) =>
      connectPlayer(io, `${tag}-${i}`),
    ),
  );
  const host = players[0];

  // Shared turn state: every socket receives the same broadcasts.
  let latest: any = null;
  const hands = new Map<string, Array<{ id: string }>>();
  const byPlayerId = new Map(players.map((p) => [p.playerId, p]));

  try {
    // Decode the wire form with a cumulative card dictionary, exactly as the
    // client does; `bytesReceived` stays on the encoded payload because that is
    // what actually crosses the wire.
    const cardCache = new Map<string, any>();
    const decodeState = (payload: any): any => {
      if (!isEncodedGameState(payload)) return payload;
      const decoded = decodeGameState(payload, { cardCache });
      for (const card of decoded.newCards) cardCache.set(card.id, card);
      return decoded.value;
    };
    const decodeDelta = (payload: any): any => {
      if (!isEncodedGameStateDelta(payload)) return payload;
      const decoded = decodeGameStateDelta(payload, { cardCache });
      for (const card of decoded.newCards) cardCache.set(card.id, card);
      return decoded.value;
    };

    for (const player of players) {
      player.socket.on("gameStateUpdate", (payload: any) => {
        latest = decodeState(payload);
        result.broadcasts += 1;
        result.bytesReceived += Buffer.byteLength(JSON.stringify(payload));
      });
      player.socket.on("gameStateDelta", (payload: any) => {
        latest = { ...(latest ?? {}), ...decodeDelta(payload) };
        result.broadcasts += 1;
        result.bytesReceived += Buffer.byteLength(JSON.stringify(payload));
      });
      player.socket.on("gameSync", (payload: any) => {
        latest = decodeState(payload?.state);
        result.broadcasts += 1;
        result.bytesReceived += Buffer.byteLength(JSON.stringify(payload));
      });
      player.socket.on("myHandUpdate", (payload: any) => {
        hands.set(player.playerId, payload?.myHand ?? []);
        result.handUpdates += 1;
        result.handBytes += Buffer.byteLength(JSON.stringify(payload));
      });
      player.socket.on("error", () => {
        result.errors += 1;
      });
    }

    // --- create + join -------------------------------------------------------
    const created = once(host.socket, "roomCreated");
    host.socket.emit("createRoom", {
      playerName: host.name,
      maxPlayers: playerCount,
      isPrivate: false,
    });
    const room = await created;
    if (!room?.success)
      throw new Error(`createRoom failed: ${JSON.stringify(room)}`);
    result.roomId = room.roomId;

    await Promise.all(
      players.slice(1).map(async (player) => {
        const joined = once(player.socket, "roomJoined");
        player.socket.emit("joinRoom", {
          roomId: room.roomId,
          playerName: player.name,
        });
        const ack = await joined;
        if (!ack?.success)
          throw new Error(`joinRoom failed: ${JSON.stringify(ack)}`);
      }),
    );

    // --- start ---------------------------------------------------------------
    host.socket.emit("startGame", { roomId: room.roomId, totalRounds: 999 });
    await once(
      host.socket,
      "gameStateUpdate",
      (s: any) => !!s?.players,
      20_000,
    );

    // --- play turns ----------------------------------------------------------
    for (let step = 0; step < ACTIONS_PER_ROOM; step++) {
      const state = latest;
      if (!state?.currentPlayerId) break;

      const actor = byPlayerId.get(state.currentPlayerId);
      if (!actor) break;

      // Actions are acknowledged: latency is measured to the ack, which is the
      // server's own verdict, not a later broadcast.
      const measure = async (
        event: string,
        payload: Record<string, unknown>,
      ): Promise<void> => {
        const started = performance.now();
        try {
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(
              () => reject(new Error(`ack timeout for ${event}`)),
              4_000,
            );
            actor.socket.emit(
              event,
              { ...payload, requestId: `${tag}-${step}` },
              (ack: { ok: boolean }) => {
                clearTimeout(timer);
                if (ack?.ok) resolve();
                else reject(new Error(`rejected ${event}`));
              },
            );
          });
          result.latencies.push(performance.now() - started);
        } catch {
          result.errors += 1;
        }
      };

      if (state.phase === "DRAW") {
        await measure("drawCard", {});
      } else {
        await measure("skipMeld", {});
        const cardId = hands.get(actor.playerId)?.[0]?.id;
        if (cardId) {
          await measure("discardCard", { cardId });
        }
      }
      await new Promise((r) => setTimeout(r, 120));
    }
  } finally {
    // Leave explicitly so the room is torn down now instead of waiting for the
    // idle-room sweep; otherwise repeated scenarios pile rooms up on the server.
    if (result.roomId) {
      for (const player of players) {
        try {
          player.socket.emit("leaveRoom", { roomId: result.roomId });
        } catch {
          /* ignore */
        }
      }
      await new Promise((r) => setTimeout(r, 60));
    }
    for (const player of players) {
      try {
        player.socket.disconnect();
      } catch {
        /* ignore */
      }
    }
  }
  return result;
}

async function metrics(): Promise<any> {
  try {
    const res = await fetch(`${BASE}/metrics`);
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

async function runScenario(
  io: (url: string, opts: Record<string, unknown>) => any,
  scenario: Scenario,
): Promise<void> {
  console.log(
    `\n=== ${scenario.name}: ${scenario.rooms} rooms × ${scenario.players} players ` +
      `(${scenario.rooms * scenario.players} clients) ===`,
  );

  const before = await metrics();
  const loadBefore = Number(
    readFileSync("/proc/loadavg", "utf8").split(" ")[0],
  );

  const started = performance.now();
  const rooms = await Promise.all(
    Array.from({ length: scenario.rooms }, (_, i) =>
      runRoom(io, i, scenario.players).catch((err): RoomResult => ({
        roomId: "",
        latencies: [],
        errors: 1,
        bytesReceived: 0,
        broadcasts: 0,
        handUpdates: 0,
        handBytes: 0,
        error: String(err),
      })),
    ),
  );
  const elapsed = performance.now() - started;

  const after = await metrics();
  const latencies = rooms.flatMap((r) => r.latencies);
  const errors = rooms.reduce((acc, r) => acc + r.errors, 0);
  const actions = latencies.length + errors;
  // Outbound payload the clients actually received, and how much of it was
  // per-player hand updates (the rest is the room-wide state broadcast).
  const stateBytes = rooms.reduce((acc, r) => acc + r.bytesReceived, 0);
  const broadcastCount = rooms.reduce((acc, r) => acc + r.broadcasts, 0);
  const perAction = actions > 0 ? stateBytes / actions : 0;
  const handUpdates = rooms.reduce((acc, r) => acc + r.handUpdates, 0);
  const handBytes = rooms.reduce((acc, r) => acc + r.handBytes, 0);
  // What the server would have sent before hand updates were deduplicated:
  // one hand payload per player per room broadcast.
  const handUpdatesBefore = broadcastCount;
  const avgHandBytes = handUpdates > 0 ? handBytes / handUpdates : 0;
  const savedBytes =
    Math.max(0, handUpdatesBefore - handUpdates) * avgHandBytes;

  printTable(
    ["metric", "value"],
    [
      ["clients", scenario.rooms * scenario.players],
      ["rooms started", rooms.filter((r) => r.roomId).length],
      ["actions", actions],
      ["errors", errors],
      ["p50 latency", `${summarize(latencies).p50}ms`],
      ["p95 latency", `${summarize(latencies).p95}ms`],
      ["p99 latency", `${summarize(latencies).p99}ms`],
      ["wall time", `${(elapsed / 1000).toFixed(1)}s`],
      [
        "host load 1m",
        `${loadBefore} → ${Number(readFileSync("/proc/loadavg", "utf8").split(" ")[0])}`,
      ],
      ["server RSS", `${(after?.memory?.rss / 1024 / 1024).toFixed(0)}MB`],
      ["ai pool queue", after?.aiPool?.queued ?? "n/a"],
      ["state broadcasts received", broadcastCount],
      ["bytes received (all clients)", `${(stateBytes / 1024).toFixed(0)}KB`],
      ["bytes per action", `${(perAction / 1024).toFixed(1)}KB`],
      ["hand updates received", handUpdates],
      ["hand updates without dedupe", handUpdatesBefore],
      ["hand bytes saved", `${(savedBytes / 1024).toFixed(0)}KB`],
    ],
  );

  writeResults(`socket-${scenario.name}`, {
    scenario,
    elapsedMs: elapsed,
    latencies: summarize(latencies),
    errors,
    stateBytes,
    broadcastCount,
    before,
    after,
  });
}

async function main(): Promise<void> {
  const { io } = await loadSocketClient();
  console.log(`\nSocket load test → ${BASE}`);

  const status = await fetch(`${BASE}/api/auth/dev/status`)
    .then((r) => r.json())
    .catch(() => ({ enabled: false }));
  if (!status.enabled) {
    throw new Error(
      "Dev auth is disabled. Set DEV_AUTH_ENABLED=true and NODE_ENV=development on the server.",
    );
  }

  for (const name of SCENARIOS) {
    const scenario = PROFILES[name];
    if (!scenario) {
      console.warn(`Unknown scenario "${name}" — skipping`);
      continue;
    }
    await runScenario(io, scenario);
  }

  if (SOAK_MS > 0) {
    console.log(`\n=== soak: 4 rooms for ${SOAK_MS / 1000}s ===`);
    const deadline = performance.now() + SOAK_MS;
    const samples: Array<{ t: number; rss: number; heap: number }> = [];
    const interval = setInterval(async () => {
      const m = await metrics();
      if (m) {
        samples.push({
          t: Date.now(),
          rss: m.memory?.rss ?? 0,
          heap: m.memory?.heapUsed ?? 0,
        });
      }
    }, 5000);
    while (performance.now() < deadline) {
      await runScenario(io, { name: "soak", rooms: 4, players: MAX_PLAYERS });
    }
    clearInterval(interval);
    writeResults("socket-soak", { samples });
    if (samples.length > 1) {
      const first = samples[0].rss;
      const last = samples[samples.length - 1].rss;
      console.log(
        `RSS ${(first / 1024 / 1024).toFixed(0)}MB → ${(last / 1024 / 1024).toFixed(0)}MB ` +
          `(${(((last - first) / first) * 100).toFixed(1)}%)`,
      );
    }
  }
  console.log("");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
