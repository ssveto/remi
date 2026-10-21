# Remi

A multiplayer Remi (Rummy-style) card game. Playable online with friends or
against AI bots, with a single-player mode, voice clips, chat and a persistent
leaderboard.

## Architecture

This is an npm-workspaces monorepo with three packages:

| Package  | Path      | Stack                                    | Role                                                         |
| -------- | --------- | ---------------------------------------- | ------------------------------------------------------------ |
| `client` | `client/` | Phaser 3 + TypeScript + Vite             | Browser game UI/rendering                                    |
| `server` | `server/` | Express + Socket.IO + Drizzle + Postgres | Authoritative game state, rooms, auth, persistence           |
| `shared` | `shared/` | TypeScript                               | Game engine, AI, validation, types, constants shared by both |

- The **server owns all game state**. The client renders and sends intents.
- Every gameplay action is **acknowledged** (`ActionAck`), so the client never
  infers success from a later state broadcast. State payloads are **wire
  encoded** with a cumulative card dictionary, and reconnects receive one atomic
  `GAME_SYNC` instead of a broadcast plus a client request. See
  [`docs/protocol.md`](docs/protocol.md).
- The **shared package is the single source of truth** for the game rules and
  AI. The `client/lib/*.ts` files are thin re-exports of `shared/` so both
  sides run identical logic.
- Persistence uses **Postgres** via Drizzle ORM. Live rooms/sessions/games are
  held **in process memory** — see [Single-instance note](#single-instance-note).

## Prerequisites

- Node.js **20 or newer** (see `.nvmrc`)
- npm (workspaces)
- Postgres 17 — easiest via the bundled `docker-compose.yaml`
- Google OAuth credentials (only needed to test real sign-in)

## Setup

```bash
# 1. Install all workspaces from the root lockfile
npm ci

# 2. Start Postgres
docker compose up -d

# 3. Create server/.env from the example and generate a JWT secret
cd server && ./scripts/merge-env.sh && cd ..

# 4. Apply database migrations
npm run db:migrate --workspace=server
```

Then run the two dev servers in separate terminals:

```bash
npm run dev:server   # http://127.0.0.1:3000
npm run dev:client   # http://localhost:5173 (proxies /api, /socket.io, /uploads to :3000)
```

Open http://localhost:5173.

### Environment

All server configuration lives in `server/.env` (see `server/.env.example` for
the full annotated list). Key variables:

- `DATABASE_URL` — Postgres connection string.
- `HOST` — interface to bind (default: `127.0.0.1` in dev, `0.0.0.0` in production).
- `JWT_SECRET` — **required**, at least 32 chars. `merge-env.sh` generates one.
- `CORS_ORIGIN` — allowed client origin (default `http://localhost:5173`).
- `OAUTH_GOOGLE_*` — Google OAuth client id/secret/callback.
- `AI_WORKER_POOL_SIZE` — worker_threads for AI decisions (`0` = auto).
- `TRUST_PROXY_HOPS` — exact number of reverse proxies in front of the server
  (`0` when running directly). A mismatch enables `X-Forwarded-For` spoofing.

## Scripts (run from the repo root)

| Script                  | Description                                   |
| ----------------------- | --------------------------------------------- |
| `npm run dev:server`    | Start the API/socket server with watch reload |
| `npm run dev:client`    | Start the Vite dev server                     |
| `npm run build`         | Build all workspaces                          |
| `npm test`              | Run all test suites                           |
| `npm run test:coverage` | Tests with coverage thresholds                |
| `npm run lint`          | ESLint across all workspaces                  |
| `npm run type-check`    | `tsc --noEmit` across all workspaces          |
| `npm run format`        | Prettier write                                |
| `npm run format:check`  | Prettier check (CI gate)                      |
| `npm run bench:ai`      | AI engine benchmark                           |
| `npm run bench:state`   | Game-state benchmark                          |

Server-only extras:

```bash
npm run db:generate --workspace=server   # generate a migration from schema.ts
npm run db:migrate  --workspace=server   # apply migrations
npm run db:studio   --workspace=server   # Drizzle Studio
npm run test:db     --workspace=server   # Postgres-backed repository tests
```

> The repository integration tests (`server/src/db/**`) only run when
> `DATABASE_URL` is set; otherwise they self-skip.

## CI

`.github/workflows/ci.yml` runs, on Node 20 and 22:

1. `format:check`, `lint`, `type-check`, `build`, and the unit tests.
2. A separate Postgres-backed job that migrates the database and runs the
   coverage gate.

## Operations

- `GET /health` — liveness (always 200 while the process is up).
- `GET /ready` — readiness; checks the database and returns 503 when degraded.
- `GET /metrics` — JSON counters (rooms, active games, AI worker queue, memory).

## Deployment

See [`docs/deploy.md`](docs/deploy.md).

### Single-instance note

Live room, session and game state is held in the server process (no shared
Socket.IO adapter / external store yet). Run the server as a **single
instance**; if you must run more than one, use sticky sessions and drain
connections before deploying. Horizontal scaling requires externalising that
state (e.g. a Redis adapter) — tracked as future work.

## License

[MIT](LICENSE)
