# Admin diagnostics panel

A read-only console served by the game server at **`/admin`**: live rooms, connections, protocol
metrics and a log tail. There is no separate service to deploy, and no build step — the page is
plain HTML/CSS/ES modules in `server/admin/`, served by Express.

It is deliberately **read-only**. There is no kick, reset, delete or impersonate: those need an audit
trail and a confirm step, and this tool exists to answer "what is happening right now?".

## Setup

1. Sign in to the game as usual (Google, or `DEV_AUTH_ENABLED=true` plus the dev login).
2. Open `/admin`. If you are not on the allowlist you will see _"This account is not an admin"_ with
   **your account id** shown underneath.
3. Put that id in `ADMIN_ACCOUNT_IDS` (comma-separated for several admins) and restart the server.

```dotenv
ADMIN_ACCOUNT_IDS=1049...google-id,another-id
```

The value is `accounts.meta_account_id` — the identity you actually sign in with. It is **not** the
player id (a row per session) and **not** the display name.

**Empty means nobody.** An unset or blank `ADMIN_ACCOUNT_IDS` disables the panel rather than opening
it, so forgetting the variable cannot expose production diagnostics.

## How authentication works

The panel reuses the game's session:

1. The page calls `POST /api/auth/refresh`, which reads the httpOnly `refreshToken` cookie (scoped to
   `path=/api/auth`) and returns a short-lived access token.
2. Every admin request sends that token as `Authorization: Bearer …`.
3. `requireAuth` verifies the signature; `requireAdmin` checks `req.user.accountId` against the
   allowlist.

The access token is held **in memory only** — never `localStorage`. Reloading re-trades the refresh
cookie, so there is no token to leak from storage.

Because the cookie is per-host (ports do not matter), `localhost:3000` and `localhost:5173` share it
in development. Over a LAN IP the cookie is not shared, so sign in from that host first.

## Panels

**Overview** — room, game and player counts; socket and unique-IP counts; heap/RSS/uptime; AI worker
pool queue/active/idle. Rooms currently mid-turn are counted so a stuck table is visible at a glance.

**Rooms** — every room, including **private** and **already-started** ones (the lobby listing in
`/rooms` hides both, which makes it useless during a match). Per room: host, connected count,
phase, turn number and seat, remaining turn time, idle time. Click a row for seats, hand **sizes**,
`hasOpened`, scores and melds.

Overdue turns (`msRemaining` negative) and rooms being processed are flagged. Turn deadline is `—`
for AI turns — that means "no countdown applies", not "missing data".

**Protocol** — broadcasts per event with byte totals, ack failures by `ErrorCode`, resync reasons,
replayed acks, and the decode-drift canary. A steady drift rate means the wire encoding regressed; a
spike means clients are missing payloads.

**Logs** — tail of the pino-roll files, filterable by minimum level and by free text (message, room
id, correlation id, socket id, player name). Click any row for the full JSON record.

## What it deliberately does not show

- **Hands.** The room view shows `handSize` only. The projection is built on
  `ServerGameState.getPublicState()`, the same sanitized shape the socket protocol sends, so the
  panel cannot drift into showing something the game never sends.
- **Per-room action history.** Nothing accumulates one today; `Room.lastActivityAt` is the only
  per-room activity signal.
- **Other instances.** Game state lives in the server process. If you ever run more than one
  instance, each panel reports only its own — see `docs/deploy.md`.
- **Paths.** The log reader only opens files in the configured log directory whose names match the
  configured basename, and it reads a bounded tail rather than whole files.

## Routes

All under `/admin/api`, all requiring `requireAuth` + `requireAdmin`, rate-limited to 120/min:

| Route                          | Purpose                                             |
| ------------------------------ | --------------------------------------------------- |
| `GET /admin/api/session`       | who you are, and confirmation that you are an admin |
| `GET /admin/api/overview`      | counters, connections, protocol metrics, AI pool    |
| `GET /admin/api/rooms`         | all room snapshots                                  |
| `GET /admin/api/rooms/:roomId` | one room (404 if it has just been deleted)          |
| `GET /admin/api/logs`          | `?level=&q=&limit=` tail of the log files           |

The older `/health`, `/ready`, `/metrics` and `/rooms` endpoints are unchanged and still
unauthenticated: probes and `bench/load-socket.ts` depend on them. The panel does not add detail to
them — anything sensitive lives behind the admin API instead.
