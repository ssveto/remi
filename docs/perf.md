# Performance & load testing

Four tiers, all runnable from the repo root. Results are written to
`bench/results/*.json` (gitignored); headline numbers are recorded below.

```bash
npm run bench:state        # game-logic micro-benchmarks
npm run bench:ai           # AI decision path
npm run bench:load:http    # assets: size, caching, throughput
npm run bench:load:socket  # rooms/clients, action latency, soak
npm run bench:browser      # real Chromium: load, frames, input, memory
npm run bench:all          # everything, sequentially
```

## Prerequisites

The HTTP tests only need the built client. The socket and browser tiers need a
server with the **dev login** enabled, because each simulated client needs its
own `playerId` (guest sockets are rate-limited per IP — see below).

```bash
# server/.env
NODE_ENV=development
DEV_AUTH_ENABLED=true
```

Above 50 clients, raise the per-IP socket cap for the run:

```bash
MAX_SOCKET_CONNECTIONS_PER_IP=500 npm run dev:server
```

Point the harness at another server with `LOAD_URL` / `BROWSER_URL`
(default `http://127.0.0.1:3000`).

## Why the dev login matters for load tests

`SocketRateLimiter` keys gameplay and social events on `playerId ?? socket.id`,
and only room life-cycle events fall back to the IP (see
`PER_PLAYER_EVENTS` in `server/src/game/socket-rate-limiter.ts`). A guest has no
`playerId` when the rate limit is consumed, so **every guest socket from one IP
shares one bucket for room events**:

| Event        | Budget      | Consequence     |
| ------------ | ----------- | --------------- |
| `createRoom` | 5 / 10 min  | 5 rooms per IP  |
| `joinRoom`   | 10 / 10 min | 10 joins per IP |
| `startGame`  | 5 / 10 min  | 5 starts per IP |

Gameplay events are unaffected: co-located guests get separate buckets keyed by
socket id, and seated players by player id. The harness still logs in each
simulated player through `/api/auth/dev/login` so room events get distinct
buckets and the real auth path is exercised.

## Reading the browser results

Each profile prints the WebGL renderer and the host load average:

```
renderer: ANGLE (NVIDIA …)  [hardware]
host load 1m: 0.42 → 3.80   browser CPU: 12.4s
```

- **`[CPU-BOUND / SwiftShader]`** means the browser had no GPU context and
  rendered in software. Numbers are then dominated by rasterization on the CPU
  and are **not** comparable to hardware runs.
- A high host load before the run (other processes compiling, containers,
  Python jobs) inflates every timing. The harness prints the load before and
  after so this is visible instead of implied.
- Frame samples come from `requestAnimationFrame` inside the page. In a
  CPU-bound headless run they will read far worse than a real desktop.

Profiles (`BROWSER_PROFILES=desktop,mid-phone,low-end`):

| Profile     | Emulation                 |
| ----------- | ------------------------- |
| `desktop`   | none                      |
| `mid-phone` | 4× CPU throttle           |
| `low-end`   | 6× CPU throttle + Slow 4G |

## What each tier measures

**HTTP** — every critical-path asset (size, encoding, time), a conditional
reload that must return `304` with no body, and throughput at concurrency
1/10/50. Asserts JS/HTML are Brotli-compressed and images/fonts are not
re-compressed.

**Socket** — starts N rooms of 4 real clients, plays scripted turns, and reports
p50/p95/p99 action latency, error count, broadcast volume, and `/metrics`
server health. `LOAD_SOAK_MS=180000` adds a soak pass that samples RSS over
time.

**Browser** — navigation timing, first contentful paint, the app milestones
(game created → menu interactive → loading overlay removed), CDP script/task/
layout durations, frame pacing (idle menu, gameplay, hand reorder), long tasks,
input→paint latency, and heap growth across repeated Settings and game
open/close cycles.

## Baseline results

Recorded on the development machine (Intel HD 530 via ANGLE/Vulkan, Node 26).
Host load during the browser runs was ~3–4 (other processes were active), so
absolute load times are pessimistic; the per-profile comparison is still valid.
Re-run to refresh — full JSON per run is in `bench/results/`.

### Logic

| Benchmark                          | Result                            |
| ---------------------------------- | --------------------------------- |
| `getPublicState()` (10 players)    | 0.0032 ms/call                    |
| `getState()` (10 players)          | 0.0031 ms/call                    |
| Real turn loop (draw→skip→discard) | 0.024 ms/turn                     |
| AI `planMeldAndDiscard`            | 0.45–2.13 ms (scenario dependent) |

### HTTP

| Metric                     | Value                                    |
| -------------------------- | ---------------------------------------- |
| Cold load, all assets      | **396.5 KB** on the wire, 68.8 ms serial |
| Largest asset              | phaser bundle 258.5 KB (Brotli)          |
| Warm reload                | **0 bytes**, 12/12 × 304                 |
| Throughput @ 50 concurrent | 284 req/s, p95 latency 196 ms            |

### Socket (4-player rooms)

| Clients | Rooms | Actions | Errors | p50     | p95     | p99     | Server RSS |
| ------- | ----- | ------- | ------ | ------- | ------- | ------- | ---------- |
| 40      | 10    | 90      | 0      | 5.1 ms  | 12.8 ms | 15.2 ms | 230 MB     |
| 100     | 25    | 225     | 0      | 7.3 ms  | 27.8 ms | 34.3 ms | 202 MB     |
| 200     | 50    | 450     | 0      | 12.7 ms | 62.2 ms | 70.9 ms | 261 MB     |

### Browser (real Chromium, hardware GL)

| Metric                    | desktop          | mid-phone (4× CPU) | low-end (6× CPU + Slow 4G) |
| ------------------------- | ---------------- | ------------------ | -------------------------- |
| First contentful paint    | 920 ms           | 1 912 ms           | 6 248 ms                   |
| Menu interactive          | 2 052 ms         | 3 823 ms           | 8 481 ms                   |
| Loading overlay removed   | 2 064 ms         | 3 823 ms           | 7 472 ms                   |
| Script evaluation         | 1 325 ms         | 3 141 ms           | 2 786 ms                   |
| Frame time p50 (menu)     | 16.6 ms          | 17.4 ms            | 57.0 ms                    |
| Frame time p50 (gameplay) | 16.7 ms          | 26.8 ms            | 38.6 ms                    |
| Frame time p50 (reorder)  | 16.6 ms          | 27.4 ms            | 40.7 ms                    |
| Long tasks > 50 ms        | 3 (worst 734 ms) | 6 (worst 1 478 ms) | 7 (worst 1 270 ms)         |
| Input → paint             | 41.8 ms          | 119.7 ms           | 220.9 ms                   |
| Heap after load           | 6.9 MB           | 7.6 MB             | 8.0 MB                     |

What these numbers say:

- **Desktop holds a steady 60 fps** (16.7 ms) in the menu, during gameplay and
  during a hand reorder — the stutter fixed earlier does not show up here.
- **The worst long task (~0.7–1.5 s) is a single task**, almost certainly parsing
  and evaluating the 1.2 MB Phaser bundle. It scales directly with CPU
  throttling, which is why the low-end profile needs 8.5 s to become interactive.
- Input→paint grows with CPU throttling (42 → 120 → 221 ms), consistent with the
  emulated slowdown rather than one specific handler.
- Socket latency stays under 100 ms p99 at 200 clients with zero errors.

**Menu visuals restored, backdrop moved out of Phaser**
(`client/menu-shell.css`, `client/lib/backdrop-2d.ts`,
`client/lib/ambience-spec.ts`)

The shell now mirrors `UIHelpers.createButton` and the old `MenuScene` layout
instead of approximating it: 4 glow rings + a wide bloom behind a 3px border at
0.9 alpha, radius 16, label sized as 40% of the button height, a 1.5px gloss bar,
hover that repaints the fill with the accent at 0.3 (not just the border), the
0.97× press, the 120×3 subtitle rule, and the dark plate behind the player name.

The gradient, radial glow, twinkling stars and ambience particles moved from the
Phaser scene to a Canvas 2D layer that paints with the menu. Recipes and motion
constants now live in `ambience-spec.ts`, shared with `theme-background.ts`, so
the menu and in-game backdrops cannot drift. The Phaser canvas is
`transparent: true`; every game scene draws its own opaque backdrop and the 2D
layer hides itself on menu shutdown.

| Metric                              | HTML menu only        | + 2D backdrop         |
| ----------------------------------- | --------------------- | --------------------- |
| First contentful paint              | —                     | **356 ms**            |
| Menu interactive (desktop)          | 73–331 ms             | **227 ms**            |
| Backdrop visible                    | ~2 600 ms             | **~250 ms**           |
| Worst long task                     | 726–1 072 ms          | 465 ms                |
| Frame p50 menu / gameplay / reorder | 16.7 / 16.7 / 16.7 ms | 16.7 / 16.7 / 16.7 ms |

A real bug surfaced in the screenshots: a stray dark pill in the top-right. The
`hidden` attribute sets `display: none` in the UA stylesheet, which any
author-level `display` rule beats — so `.shell-profile` (which sets
`display: flex`) stayed visible while signed out. `#menu-shell [hidden]` now
forces `display: none`.

**Face, companion, crest and backdrop moved to Canvas 2D**
(`client/lib/pen.ts`, `eye-2d.ts`, `familiar-2d.ts`, `menu-creatures-2d.ts`)

Every menu visual now paints without the engine. `eyes.ts`, `familiar.ts` and
`crest.ts` describe their art through a 16-call `Pen` interface; a recording
implementation feeds both a Canvas 2D replay (`paintPen`) and the comparison
harness. The animation runtimes (`Eye2D`, `Familiar2D`) copy the Phaser versions'
spring constants, blink curves and easing verbatim.

Verified by replaying the _same_ recorded commands through both renderers and
diffing, for all 24 eye styles and 7 companion species at 160×160 (Phaser canvas
read back via `preserveDrawingBuffer`):

| Check                                              | Result                                 |
| -------------------------------------------------- | -------------------------------------- |
| Differences lying on shape edges                   | ≤ 2.2% of pixels                       |
| After 1px edge tolerance (real shape/colour error) | 1 812 px of 793 600 (0.23%)            |
| Pixels differing visibly (>8/255 after 3×3 blur)   | 1 560 px (0.20%)                       |
| Worst blurred delta                                | 35/255, on 18 px (`pixel` rim corners) |
| Worst blurred mean                                 | 0.58/255                               |

Companions are the closest match: 0–1 visibly different pixels each. Eyes with
many concentric thin shapes (`hypno`, `googly`, `hex`) differ most, because
Phaser tessellates arcs into 100-segment polygons and composites premultiplied
alpha, while Canvas 2D lets the browser flatten curves. Differences are confined
to edge bands — no shape, size or colour differs. Canvas `lineJoin: "miter"` beat
`bevel` and `round` in 30 of 31 renders, so it is the pen's default.

Harness: `npx vite bench/harness` (renders both sides side by side plus an
amplified diff).

With the engine's chunk blocked entirely, the menu still renders title, buttons,
avatar, backdrop, crest, wisp, face and companion — measured: `phaser: false`,
7 buttons, backdrop canvas live.

**Theme panel moved to DOM** (`client/theme-panel.ts`, `client/theme-panel.css`)

The theme popup was the last menu surface in Phaser. It is now a real DOM panel:
labels are text nodes using the preloaded fonts, the switches are `role="switch"`
buttons and the brightness control is a native range input, so keyboard and
screen-reader behaviour comes for free. Layout numbers are carried over from the
canvas version (400×512 design box, scaled by a transform to fit small screens).

`lib/theme-menu.ts` is deleted, so `MenuScene` is now pure orchestration — it
starts `UIScene` and holds the navigation entry points. Nothing visible in the
menu touches the engine.

Measured with the engine's chunk network-blocked: menu renders fully (title,
buttons, avatar, backdrop, crest, wisp, face, companion) and the Tema panel
opens, switches palettes and closes — `phaser: false` throughout.

**The menu no longer loads Phaser at all** (`client/lib/game-bridge.ts`)

The last step: `MenuScene` is deleted, so the engine loads only when a match
starts. `main.ts` owns navigation now and installs a two-function bridge
(`requestGameStart` / `requestMenu`) that game scenes call to start a match or
return to the menu — the engine can no longer `scene.start('MenuScene')`, and
the shell no longer reaches into a scene.

Boot policy changed with it. The old build prefetched the engine on
`requestIdleCallback` so it was warm by the time anyone clicked; that would now
be the only thing putting 1.2 MB on the menu's path for visitors who never play.
Instead `startEngine()` runs when the player opens Solo setup or the lobby —
intent, not idleness — so the download overlaps with choosing options.

Measured on the menu, after 4 s with no interaction:

| Metric                 | Before  | After       |
| ---------------------- | ------- | ----------- |
| JS transferred         | 295 KB  | **20.6 KB** |
| Engine chunk requested | yes     | **no**      |
| Heap after load        | 5.08 MB | **1.19 MB** |
| Worst long task        | 453 ms  | **130 ms**  |
| Menu interactive       | 269 ms  | 230 ms      |

All three menu destinations still open with the engine blocked
(`Solo → .setup-screen`, `Online → .lobby-screen`, `Nalog → .settings-screen`),
and a real two-client match still starts from the lobby with the socket handed
over intact.

### Findings fixed during this work

- **Precompressed responses had no `ETag`**, so `index.html`
  (`Cache-Control: no-cache`) could never revalidate and was re-downloaded in
  full on every visit. `server/src/http/static-assets.ts` now emits a weak ETag
  derived from the uncompressed file and answers `If-None-Match` with 304.
- The harness reused player names across scenarios; dev login keys the player on
  its name, so later runs failed with "Already in another room". Names are now
  namespaced per run.
- The harness counted only state broadcasts, not hand payloads, so hand-traffic
  changes were invisible. It now reports both.

### Improvements measured after the baseline

**HTML-first menu: Phaser is now a lazy backdrop**
(`client/menu-shell.ts`, `client/menu-shell.css`, `client/main.ts`,
`client/scenes/menu-scene.ts`)

The entry chunk used to import Phaser statically, so the 1.2 MB engine had to be
fetched, parsed and evaluated before any menu pixel could appear. The menu is now
DOM rendered by `menu-shell.ts` (no Phaser in its import graph), and the engine is
loaded from `requestIdleCallback` — or immediately if the player clicks something
that needs it. `MenuScene` is a visual-only backdrop: starfield, eyes, pet, crest.

Entry chunk: **19.8 kB** (7.8 kB br) with no static Phaser import; the engine and
every scene are separate chunks fetched afterwards.

Measured on an idle host (~1–3 load), hardware GL:

| Metric                                | Before                | After                                                             |
| ------------------------------------- | --------------------- | ----------------------------------------------------------------- |
| Chunk to parse before menu            | 1.21 MB               | **19.8 kB** (entry)                                               |
| Menu interactive (desktop)            | 2 052 ms              | **73 ms**                                                         |
| Menu interactive (6× CPU + Slow 4G)   | 8 481 ms              | **2 047 ms**                                                      |
| Longest single task                   | 734 ms                | 726–1 072 ms (unchanged, but now runs _after_ the menu is usable) |
| Backdrop appears (eyes/pet/starfield) | —                     | ~2.6 s desktop, ~8.2 s low-end                                    |
| Frame p50, menu / gameplay / reorder  | 16.6 / 16.7 / 16.6 ms | 16.7 / 16.7 / 16.7 ms                                             |

The long task is still the engine's parse — that is inherent — but it no longer
gates interaction. A click made during it is queued and runs as soon as the scene
is ready (verified: clicking "Solo" before `window.game` existed still reached
`SinglePlayerSetupScene`).

**Menu no longer waits for non-critical fonts**
(`client/scenes/preload-scene.ts`, `client/index.html`)

Canvas text is rasterized once, so only the weights the menu actually paints
with are awaited: Outfit 400/700 and DM Sans 400. The other three are requested
after the menu starts, and only three fonts are preloaded.

Verified by resource timing on a real page load:

| Font        | Requested at | Loaded by |
| ----------- | ------------ | --------- |
| Outfit-400  | 75 ms        | 113 ms    |
| Outfit-700  | 76 ms        | 155 ms    |
| DM Sans-400 | 78 ms        | 170 ms    |
| Outfit-600  | 1 561 ms     | 1 923 ms  |
| DM Sans-700 | 1 560 ms     | 1 923 ms  |

`document.fonts.check()` for the three critical weights is `true` once the menu
is up, so no text is left on a fallback face.

**Decorative density follows device capability** (`client/lib/utils.ts`,
`client/lib/theme-background.ts`)

`devicePerfTier()` reads `navigator.hardwareConcurrency` / `deviceMemory` and
returns `high` / `mid` / `low`; `decorBudgetFactor()` maps that to 1.0 / 0.6 /
0.35, capped at 0.6 on phones. Star and ambient-particle counts scale with it,
so a weak desktop (previously treated as `high` because UA sniffing only sees
phones) gets a lighter backdrop. Unknown capability is treated as `high` —
this only ever removes work.

**`MY_HAND_UPDATE` is deduplicated** (`server/src/game/broadcast/game-broadcaster.ts`)

A full broadcast used to push every player's hand to every player. It now sends
only when that player's own hand (card ids, in order) or finishing-card flag
changed. Signatures are dropped with the room.

Measured with `bench:load:socket` at 10 rooms × 4 players, 120 actions:

|                    | Before  | After      |
| ------------------ | ------- | ---------- |
| hand updates sent  | 520     | **120**    |
| hand payload bytes | ~700 KB | **164 KB** |

That is a 4× reduction on a 4-player table and scales with room size — an
8-player room drops from 8 payloads per broadcast to 1.

**Protocol: acknowledgements, wire encoding and one-sync reconnects**
(`shared/transport/*`, `server/src/game/broadcast/game-broadcaster.ts`,
`client/lib/network-manager.ts`)

State payloads now carry melds and the private hand as ids into a cumulative
card dictionary, and avatars only when a room's roster changes. The first
payload of a game is sent plainly — an encoded full dictionary is _larger_ than
the plain snapshot — and every later broadcast is incremental.

Measured on a late-game 4-player table (4 x 3 melds x 5 cards, avatars,
predictions):

| Payload                                   | Before  | After      |
| ----------------------------------------- | ------- | ---------- |
| First `GAME_STATE_UPDATE` of a game       | 5 816B  | 5 144B     |
| Each later `GAME_STATE_UPDATE`/delta      | 5 816B  | **2 047B** |
| Reconnect (state + hand + client request) | 3 sends | **1**      |

Reconnect also stopped broadcasting the full state to the whole room: a
rejoining player receives one private `GAME_SYNC`, and the client no longer
follows it with a `getGameState` request.

### Re-measuring the browser tier

The baseline browser numbers above were taken at host load ~3–4. A later run at
host load ~10 (a local Python job plus a browser) reported the same frame pacing
(16.6 ms p50 in menu, gameplay and reorder) but ~5× worse load timings, which is
the host, not the app. Re-run on an idle machine for comparable load numbers, and
always read the `host load` line printed with each profile.

### Harness requirements discovered by running it

| Requirement                                     | Why                                                |
| ----------------------------------------------- | -------------------------------------------------- |
| `DEV_AUTH_ENABLED=true`, `NODE_ENV=development` | each simulated client needs its own playerId       |
| `MAX_SOCKET_CONNECTIONS_PER_IP=500`             | default cap is 50 per IP                           |
| `RATE_LIMIT_MAX_REQUESTS=100000`                | default 100/min on `/api` blocks mass dev logins   |
| Stop other heavy local processes                | timings are host-load sensitive (reported per run) |

## Notes

- Thresholds live in the plan (`~/.commandcode/plans/remi-perf-load-testing.md`);
  the harness prints values and exits non-zero on HTTP problems, but does not
  fail on subjective frame timings.
- Every browser profile runs in its own Chromium instance, killed in `finally`;
  the harness reports the CPU seconds it consumed.
