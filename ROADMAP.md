# Remi — Solo-First Roadmap: Complete Experience & Healthy Retention

> **In-repo review copy:** `/ssd/GitHub/remi/ROADMAP.md` (repository root).
> Planning copy: `~/.commandcode/plans/remi-complete-experience-roadmap.md`. Keep both in sync.

## Direction

Three decisions drive this version:

1. **Solo is the centrepiece, not a side mode.** A multi-game roster in a matchmaking pool splits the population four ways. A multi-game roster in a solo hub has no such cost — no queue, no waiting, no empty rooms. It is also the natural place to learn, practise and earn XP.
2. **Solo runs are server-authoritative.** Solo is a real room: one human, N bots, auto-started. Reuses rooms, persistence, XP, quests, the AI worker pool and timeouts. XP and daily-challenge scores are therefore trustworthy, unlike client-submitted results.
3. **Multiplayer for the new games is deferred.** The game modules are written once in `shared/` and run locally against bots; a server adapter for human opponents is a later, separate phase. This removes protocol v3, per-game delta encoders and wire-level team support from the critical path.

**What this buys:** a second game becomes a `shared/games/<id>/` folder plus a renderer, not a platform refactor.

## Diagnosis

The engineering core is strong: server-authoritative state, shared validators, four AI tiers, 19 shared test suites, reconnect/sync, ELO, match persistence, daily visit streak. The gaps are product gaps.

| # | Gap | Consequence |
|---|---|---|
| 1 | No tutorial, first-run flow or in-match help | New players bounce before their first meld |
| 2 | One audio file; no card/meld/win/lose SFX | The table feels dead |
| 3 | Final screen is a plain text modal | The emotional peak is flat |
| 4 | No XP, levels, quests, achievements | Nothing to return for except ELO |
| 5 | No fast solo loop; solo setup is a 4-control dialog and bots think for 1 s | Solo is a mode, not a habit |
| 6 | No daily challenge or reason to return tomorrow | No retention hook at all |
| 7 | No telemetry beyond logs | Cannot measure or improve retention |
| 8 | Mixed HR/EN strings, no keyboard play, reduced-motion ignored in Phaser | Rough edges |

**Research note:** the web-search backend returned HTTP 503 for every query this session, so no live competitor scan was possible. The design uses established card-game and free-to-play practice — competence/autonomy/relatedness, goal-gradient, endowed progress, loss aversion bounded by safety nets — and no dark patterns.

## Principles

1. **Solo-first.** Every feature must work with zero other humans online.
2. **Earned-only economy.** No purchases, loot boxes, energy gates, ads or pay-to-win. Coins buy cosmetics only.
3. **Fast first value.** Melding inside 60 seconds; first win inside 5 minutes; first run under 6 minutes.
4. **Losses still pay.** Every completed run grants XP and quest progress.
5. **Streaks forgive.** One streak freeze per week; no mechanic punishes returning after a break.
6. **Solo never touches ELO.** Solo grants XP/coins/quest progress but is unrated and excluded from win/ELO leaderboards, so bot farming cannot pollute competitive standing.
7. **Game-agnostic plumbing.** Every event, table and endpoint carries `gameId` from day one.

## Target loop

```
Open app
  → hub: Dnevni izazov card (resets at midnight) + game tiles + level ring + streak day N
  → tap Remi Blitz → 1 round vs bots, ~4 min, no turn timer
  → results: score, XP bar filling, coins, "2 of 3 quests", next goal
  → "Još jedna runda?" → hub
  → tomorrow: streak advance + a new seeded challenge to beat
```

---

## Phase 0 — Measurement + settings (S)

- `analytics_events` table (`id`, `player_id` nullable, `event`, `properties jsonb`, `created_at`; index `(event, created_at)`).
- `server/src/http/telemetry-routes.ts` → `registerTelemetryRoutes(app)`, following `registerAvatarRoutes`: `POST /api/telemetry`, optional auth, 60 events/min, 20-event batches, allowlisted names, no PII. Register in `setup-server.ts` before the `/api` 404.
- `client/lib/telemetry.ts` — queue + `fetch(keepalive)`/`sendBeacon` on `visibilitychange`; `track(event, props)`.
- Events carry `gameId` from the start: `session_start`, `hub_view`, `game_selected{gameId, source}`, `run_start{gameId, mode, difficulty, rounds}`, `round_end{gameId, won, turns, duration}`, `run_end{gameId, won, difficulty, duration, abandoned}`, `daily_challenge_start`, `daily_challenge_end{score}`, `tutorial_step`, `rule_sheet_open{gameId, source}`, `error_shown{code}`.
- `client/lib/settings-store.ts` — typed versioned localStorage (`remi.settings.v1`): `masterVolume`, `sfxVolume`, `musicVolume`, `reducedMotion`, `hints`, `turbo`.
- Audio section in `client/settings-screen.ts`; `prefers-reduced-motion` as the initial default.
- Admin "Retention" panel (read-only SQL): DAU, D1/D7 proxy, runs/day, per-game breakdown, daily-challenge participation.

**Acceptance:** telemetry rejects unknown events; admin shows DAU; settings persist across reload.

---

## Phase 1 — Solo backbone (M)

**Goal:** solo becomes a first-class, fast, server-trusted loop. Remi only; the hub shell exists but has one tile.

### 1.1 Game identity plumbing
- `shared/games/id.ts`: `type GameId = "remi"` now; extended per game later. `GAME_META` entry for `remi`.
- `matches.game_id` (default `'remi'`), `matches.mode` (`'solo' | 'online'`).
- **Exclude `mode='solo'`** from `getStatsByPlayerId`, both leaderboards and ELO qualification in `server/src/db/match.repository.ts`. Non-negotiable: otherwise solo bot farming inflates wins and ELO.

### 1.2 Deterministic RNG
- `shared/AI/utils.ts` already has `seededRng`; `shared/AI/deck.ts` uses `Math.random`. Add `new Deck(numDecks, rng = Math.random)` and `shuffleArray(list, rng)`.
- `shared/AI/remi.ts`: `NewGameOptions.seed?: number` passed to `Deck` and to AI RNG. Default path unchanged; every existing test must still pass.
- This unlocks tutorials and the daily challenge, so it lands now, not later.

### 1.3 Server-authoritative solo sessions
- New socket event `START_SOLO` (`{ gameId, difficulty, botCount, rounds, preset }`), handled in `server/src/game/handlers/` and registered in `socket-handler-registration.ts`.
  - Server creates a private room, seats the caller, adds `botCount` bots at `difficulty`, sets `rounds`, marks `mode='solo'`, starts immediately, replies with the existing `ROOM_JOINED` + `GAME_STARTED` shape.
  - Reuse `RoomManager`, `ADD_BOT` internals and `startNewRound` rather than a parallel path.
  - Rate limit alongside `CREATE_ROOM`.
  - Guests allowed (they simply earn nothing persistent).
- `round-handlers.ts:persistMatch` already requires an authenticated human in the room, so solo persists correctly — pass `mode: 'solo'` and `gameId` into `recordMatch`.
- `docs/protocol.md`: document `START_SOLO` and the solo persistence rule.

### 1.4 Fast pacing
- `client/lib/ai-timing.ts` pins bots to 1000 ms. For solo, bot pacing comes from the room preset: `blitz` 350 ms, `normal` 700 ms.
- Presets: `remi-blitz` = 1 round, no turn timer, 350 ms bots. `remi-standard` = 3 rounds, 60 s timer, 700 ms bots.
- `client/lib/setup-config.ts` gains preset selection while keeping the existing steppers as "Prilagođeno".
- No turn timer in solo by default; the timeout path stays for online.

### 1.5 Hub shell
- New DOM screen `client/hub-screen.ts` (Phaser-free, like `menu-shell.ts`): game tiles, difficulty, preset, "Igraj" and the Dnevni izazov slot (disabled until Phase 4).
- Menu's "🎮 Solo" opens the hub directly; a single tap on the Remi tile starts a blitz run.
- Keep "Prilagođeno" reachable for the existing setup dialog — nothing is removed.

**Acceptance:** tapping Remi starts a 1-round game against bots in under 2 s with no dialog; bot turns at ~350 ms; the match is persisted with `mode='solo'`; solo never changes ELO or win counts; existing online flow unchanged.

---

## Phase 2 — Learn & feel (L)

**Goal:** a new player understands the goal, melds on their first turn, and enjoys doing it.

### 2.1 Tutorial runner (per-game from the start)
- `client/tutorial/tutorial-controller.ts` + `tutorial-overlay.ts` (DOM, Phaser-free). The runner takes `{ gameId, lessons }`, each `{ id, text, highlight, expect, hintAfterMs }` — no Remi logic inside, so Durak/Bela/Golf add lessons only.
- `shared/tutorial/remi-lessons.ts` — five lessons: draw · build a run and open at 51+ · discard · add to a meld / replace a joker · go out.
- `shared/tutorial/tutorial-deal.ts` — explicit ordered deck built on the Phase 1 seed.
- First launch shows **"Nauči igrati"**; completion stored in `players.tutorial_completed_at` (per-game column later) and locally. "Preskoči" always available.

### 2.2 Hints (solo + tutorial only)
- `shared/hints/hint-engine.ts` wraps `AIPlayer.planMeldAndDiscard()` / `shouldDrawFromDiscard()` into `{ kind, cards, text }`.
- "💡 Pomoz mi" in `game-scene.ts`, solo only, one per turn, highlights the relevant cards for 3 s.
- Never in online ranked. Gate behind the casual-room flag if ever wanted.

### 2.3 Help & honest error copy
- `?` button in the HUD opens the existing rules overlay in-match, deep-linked to a section.
- `MeldValidator` gains `validateMeldDetailed() → { ok, reason, errorCode, offendingCards }`; `client/lib/meld-selection.ts` already computes `invalidCards` — surface the reason.
- Specific Croatian copy: "Set mora imati 3 različite boje", "Još N poena do otvaranja", "Joker mora zamijeniti kartu koju predstavlja".
- Normalize all UI strings to Croatian, `<html lang="hr">`, move stragglers (`Start Game`, `Back`, `Game Over!`, `Not your turn!`, `Loading cards...`) into `client/lib/error-messages.ts`.

### 2.4 Audio & juice
- `client/lib/sfx.ts` — WebAudio, gain nodes, unlock on first gesture, respects `settings-store`. Procedural ticks for `card_draw`, `card_place`, `card_discard`, `meld_confirm`, `invalid`, `turn_start`, `tick_low`, `coin`, `level_up`; three licensed loop assets (menu, table, victory) documented in `docs/assets.md`.
- Deal animation in `HandManager.reconcile` (currently lays cards out in place): 35 ms stagger, `Back.easeOut`, skipped under `reducedMotion`.
- Meld confirm: settle + score count-up + small particle burst (reuse the confetti emitter).
- "1 karta!" near-miss pulse from `handSize`; last-10-seconds tick in solo-standard.

### 2.5 Results screen
- `client/results-screen.ts` as a shared DOM component, not inside `GameScene`: podium, score count-up, per-round sparkline, XP/coin/ELO block, quest progress, "next goal" strip, buttons **Još jedna runda** (primary), **Promeni igru**, **Podeli rezultat**, **Meni**.
- Replaces `showFinalResults()` and is reused by every game.
- Losers always see what they earned.

**Acceptance:** a fresh account finishes the tutorial unaided; hints never propose an illegal move; invalid melds name the reason; all core actions have audio; reduced motion suppresses particles and stagger; results screen renders progression.

---

## Phase 3 — Progression (L)

**Goal:** every run has a goal and a visible reward.

### 3.1 Data model
```
players += xp int default 0, level int default 1, coins int default 0,
           tutorial_completed_at timestamptz, streak_freezes int default 1,
           equipped_card_back text, equipped_table text,
           equipped_frame text, equipped_emote_pack text

player_quests (player_id, quest_id, period, period_key, progress, target, claimed_at,
               PK (player_id, quest_id, period_key))
player_achievements (player_id, achievement_id, unlocked_at, PK (player_id, achievement_id))
player_inventory (player_id, item_id, acquired_at, PK (player_id, item_id))
daily_runs (player_id, challenge_key, game_id, score, duration_ms, created_at,
            PK (player_id, challenge_key))
```
`quest_id`/`achievement_id` carry their game scope in the id (`durak.defend_5`), so adding a game needs no migration.

### 3.2 Pure rules (shared)
- `shared/progression/match-summary.ts`:
  ```ts
  interface MatchSummary {
    gameId: GameId; mode: "solo" | "online"; difficulty?: AIDifficulty;
    won: boolean; position: number; rounds: number; turns: number;
    durationMs: number; stats: Record<string, number>;
  }
  ```
  Quests, achievements and XP read only this, so new games add `stats` keys rather than query shapes.
- `leveling.ts`: `xpForLevel(n)` = `100 + 50·(N−1)`, cap 100; `applyXp`; `xpForMatch(summary)` with a **difficulty multiplier** (EASY 0.5×, MEDIUM 1×, HARD 1.25×, EXPERT 1.5×) so blitzing easy bots is not the optimal grind.
- `quests.ts`: **cross-game** pool (always shown) — play 3 runs · win 3 rounds · finish a run without timing out · play 2 different games. **Game-specific** pool (shown only for that game) — Remi: open at 51+, finish on the Remi card, replace 3 jokers. Rotation deterministic from `period_key`.
- `achievements.ts`: first win, 10/100 wins, open-and-finish, beat EXPERT, 7-day streak, play every game.
- `rewards.ts`: XP/coin grants and level-milestone cosmetic unlocks.
- `periods.ts`: daily key from the existing `server/src/db/streak.ts:dayKey` logic (move the pure helper to shared); ISO week for weeklies; DST-safe.

### 3.3 Anti-farm limits
- Soft daily caps: full XP for the first 10 solo runs, 50% to 20, none after; coins likewise. Shown as "dnevni limit" only when reached — never as a nag.
- Solo XP has no ELO effect and no win-count effect (Phase 1.1).
- Daily caps live in `shared/progression/caps.ts` (pure, testable).

### 3.4 Server application
- `ServerGameState` gains per-player counters (`roundsWon`, `timeouts`, `jokerReplacements`, `openAndFinish`, `correctPredictions`) exposed on `getGameStats()` as optional `playerStats` — additive, existing tests unaffected.
- `persistMatch` builds a `MatchSummary` per player → `recordMatch` → inside the same transaction call `applyMatchProgression(tx, players, summaries)` in a new `server/src/db/progression.repository.ts` (XP/level/coin, quest upsert with `progress + excluded.progress` capped at target, `onConflictDoNothing` achievements).
- `GAME_OVER` gains optional `progression?: Record<playerId, PlayerProgressionDelta>`; older clients ignore it, so no protocol bump.
- `server/src/http/progression-routes.ts`, registered in `setup-server.ts`:
  - `GET /api/players/me/progression?gameId=`
  - `POST /api/players/me/quests/:questId/claim` (idempotent; verifies progress and period)
  - `POST /api/players/me/streak/claim`
  - `GET /api/players/me/achievements`
  All go through the existing global CSRF header guard and `requireAuth`.

### 3.5 Streaks
- `rewardForDay(streak)`: day 1 → 20 coins, 3 → 50, 5 → 80, 7 → 150 + cosmetic token, then +25/day.
- Streak freeze: `players.streak_freezes` (1/week); `nextStreakState` consumes one on a single missed day instead of resetting.
- Menu badge becomes a button opening a 7-day calendar; claim state server-side.

### 3.6 UI
- `menu-shell.ts`: level ring + XP bar on the avatar, "🎯 Zadaci" with `n/m`, clickable streak.
- `settings-screen.ts`: **Napredak** tab — level, quest list (cross-game / current game), achievements, stats.
- `client/lib/progression.ts` (pure view models, unit-tested).
- Hub shows the level ring and today's quest chips, so the loop is visible before the first game.

**Acceptance:** quest progress survives reload and is idempotent per day; double-claim is a no-op; levels and rewards appear on the results screen; guests play but are prompted to sign in to keep progress; daily caps stop XP farming without blocking play.

---

## Phase 4 — Dnevni izazov (M)

**Goal:** a competitive reason to open the app every day that needs no population at all.

- `challenge_key` = date label (shared `periods.ts`) + `gameId`. Seed = `hash(challenge_key)` — identical deck and bot decisions for every player.
- `START_SOLO` accepts `challengeKey`; the server rejects a key it did not issue that day and runs the room with that seed.
- On completion the server writes `daily_runs` (score, duration) — trusted because the run is server-authoritative.
- `GET /api/daily-challenge?gameId=` → today's challenge, my best, top 50, percentile.
- Client: prominent hub card ("Današnji izazov · Remi · 4 min"), results show percentile and "Podeli rezultat" (`navigator.share`, clipboard fallback) with a spoiler-free text card.
- One attempt per day per game for the leaderboard; extra attempts allowed as practice and explicitly unranked.
- Metrics: participation rate, completion rate, repeat participation next day — the cleanest early retention signal.

**Acceptance:** two clients get identical deals and bot decisions for the same key; a tampered key is rejected; leaderboard excludes practice runs; the card shows "odigrano" after completion.

---

## Phase 5 — Durak (L): the game module contract

**Goal:** prove a second game costs a folder, not a refactor.

### 5.1 Contract
`shared/games/contract.ts`:
```ts
interface GameModule<TState, TAction, TSummary> {
  readonly id: GameId;
  readonly meta: GameMeta;                 // seats, teams, deck spec, turn model
  createInitialState(seats, options, rng): TState;
  legalActions(state, playerId): TAction[]; // validation + AI + hints + UI, one source
  applyAction(state, playerId, action): ActionResult<TState>;
  publicView(state, viewerId): PublicState;
  isRoundOver(state): boolean;
  scoreRound(state): TSummary;
  deadlineAction?(state, playerId): TAction;
}
```
`legalActions` is the important design choice: validation, bot candidates, hint text and UI affordances all read the same list, mirroring the existing "one authoritative validator" rule — and it makes hints nearly free for every future game.

- `GameMeta` absorbs what Remi currently hardcodes globally: `cardSpec` (suits, ranks, jokers, values), `seats`, `teams?: boolean`, `turnModel`. Bela's 32-card values and 4-seat teams live in its module, not the platform.
- Turn model for solo is simple — the module owns its own state machine; no wire-level turn redesign is needed until multiplayer.

### 5.2 Durak
- `shared/games/durak/`: 36 cards, trump suit, attack/defend/transfer/pass, multi-card attacks, endgame "durak".
- AI: cheap heuristics from `legalActions` (defend with the cheapest valid card, attack with the lowest non-trump); HARD/EXPERT add card counting.
- Renderer: `client/scenes/durak/` reusing `PlayerIconManager`, chat, countdown and the results screen; a new table layout for the attack/defend pair.
- 4 tutorial lessons through the Phase 2 runner; own quests and achievements.
- `GameId` union extended; hub gains a second tile.

**Acceptance:** Durak solo vs 2–3 bots start to finish; illegal actions impossible; hints work; own tutorial; own quests; Remi untouched and its suites green.

---

## Phase 6 — Golf, Bela, and Maraton (L)

| Game | Seats | Teams | Deck | Solo appeal | Rules lift | Order |
|---|---|---|---|---|---|---|
| Remi | 2–10 | no | 2–4 × 54 | proven | done | shipped |
| Durak | 2–6 | no | 36 | quick, tense | M | 5th phase |
| Golf | 2–6 | no | 52 | very short rounds, different board | M | next |
| Bela | 4 fixed | yes | 32 | **bot partner** — strong single-player pitch, cultural flagship | L | last |

- **Golf** proves the renderer abstraction (6-card grid, replace-and-reveal, lowest score wins). Short rounds make it an ideal blitz tile.
- **Bela** is the heaviest: bidding, trump, zvanja/declarations, the Bela call, partnership scoring. In solo the bot is your partner, so teams stay inside the module. Do it last, but do it — it is the most requested game for this audience.
- **Maraton** (only once ≥3 games exist): one run, three mini-games back to back, escalating bots, combined score. Structure: `{ games: [Id, Id, Id], bots, scoring: "combined" }` handled by the hub, not by the game modules. This is what makes the roster feel arcade rather than a menu.
- Add each game's tile only when it has tutorial, hints, quests and a working renderer. **Breadth is not retention.**

---

## Phase 7 — Economy & cosmetics (M)

- `shared/cosmetics/catalog.ts`: `{ id, type, name, price, unlockLevel?, games: GameId[] | "all" }`.
- Game-agnostic by design: card backs, table themes, avatar frames, emote packs, victory effects — one purchase works in every game.
- Start with 6 avatar frames, 6 table themes, 4 card-back tints, 2 emote packs, reusing `client/lib/palette.ts` and `theme-modules.ts`.
- `server/src/db/cosmetics.repository.ts`: atomic purchase (deduct + insert, reject if owned/insufficient), equip, list.
- Routes: `GET /api/cosmetics`, `POST /api/players/me/cosmetics/:id/purchase`, `PUT /api/players/me/cosmetics/equip`.
- Faucets: run completion 10, daily-challenge completion 40, quest 30–80, level-up `25 × level`, 7-day streak 150. **No sinks except cosmetics.**

**Acceptance:** purchase atomic and idempotent; coins never negative; equipped cosmetic persists and appears in every game; no gameplay effect.

---

## Phase 8 — Accessibility & polish (M)

- Keyboard play: `Tab` into the hand, arrows to move, `Enter/Space` select, `D` discard, `M` meld; focus ring; `aria-live` for turn/phase/meld results.
- Screen-reader table summary in a hidden live region.
- `reducedMotion` from `settings-store` consumed by Phaser tweens/particles (the CSS query does not reach Phaser).
- `--ui-scale` for larger text / high contrast.
- Fix audit leftovers: commented `HALO_DEBUG_STATE`, dead `lastDrawnFromDiscardId`, `"Igrac"` vs `"Ti"`, dead `updateDropZones`.
- Rules overlay: in-match entry and a 60-second summary above the long article, per game.

---

## Deferred — multiplayer for the new games

Not in this roadmap's critical path. When it happens: the same `shared/games/*` modules get a server adapter, `GameStateUpdate` gains `gameId` + per-game `state`, `PROTOCOL_VERSION` bumps, per-game ratings and teams appear in `Room`/`match_participants`, and the queue becomes per-game. Remi stays online throughout; the new games are solo-only until then.

---

## Data & API summary

**New tables:** `analytics_events`, `player_quests`, `player_achievements`, `player_inventory`, `daily_runs`.
**Match columns:** `game_id`, `mode`.
**Player columns:** `xp`, `level`, `coins`, `tutorial_completed_at`, `streak_freezes`, four `equipped_*`.
**New socket event:** `START_SOLO` (accepts `challengeKey`).
**New REST:** `/api/telemetry`, `/api/players/me/progression`, `/api/players/me/quests/:id/claim`, `/api/players/me/streak/claim`, `/api/players/me/achievements`, `/api/daily-challenge`, `/api/cosmetics`, `/api/players/me/cosmetics/*`.
**Additive payloads:** `GameOverData.progression`, `GameStats.playerStats`, `START_SOLO` response, `visit.claimable`.
**Migration order:** Phase 0 → Phase 1 (`game_id`, `mode`) → Phase 3 → Phase 4 (`daily_runs`) → Phase 7. One generated migration per phase; never hand-edit generated SQL.

## Cross-cutting rules

- **Shared package owns the rules.** Game modules, progression math, quest definitions, cosmetics and tutorial lessons live in `shared/` so solo and (later) online cannot drift.
- **Pure-first.** Level curve, quest evaluation, period keys, streak freeze, caps, hint legality, every `legalActions` — pure functions with Jest tests, following `streak.ts` / `turn-countdown.ts`.
- **Server authoritative.** Solo runs, XP, coins, quest claims, purchases and challenge scores are computed server-side. The client renders optimistic views only.
- **Guests keep playing.** Progression is offered at natural moments, never gated.
- **One game at a time.** No new game until the previous has tutorial, hints, quests and a renderer.

## Verification

```bash
npm run type-check && npm run lint && npm test && npm run build
npm run db:migrate --workspace=server
npm run test:db --workspace=server
npm run bench:loop        # no frame-time regression from juice/results
```

Manual checks:
1. Fresh account → tutorial → first meld → first win, no dead ends.
2. Remi Blitz starts in <2 s, bots act at ~350 ms, match persists as `mode='solo'`.
3. **Solo never changes ELO or win counts**; online match still does.
4. Reload mid-quest → progress intact; double-claim → no reward.
5. Same daily challenge key on two clients → identical deals; tampered key rejected.
6. Results screen correct for winner and loser; XP matches the difficulty multiplier.
7. Daily caps stop farming without blocking play.
8. Durak plays to completion vs bots; Remi suites still green.
9. Reduced motion / keyboard-only run.

## Success measures

Funnel first: **tutorial start → first meld → first run complete → second run**. Then D1/D7 retention, runs per session, session length, daily-challenge participation, quest claim rate, level-up rate, and week-2 return. Per game: share of players who try a second game — the number that decides whether more games are worth building.

## Out of scope

Real-money purchases, loot boxes, energy/timer gates, ads, paid hints, gambling mechanics, and anything that punishes a player for returning after a break.
