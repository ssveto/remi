# Daily visit streak

A small counter of consecutive days on which a player opened the game. It shows as a badge on the
**Nalog** button in the menu: `🔥7`.

## How it works

1. The menu loads and hydrates the session (`hydrateMenuSession` in `client/menu-shell.ts`).
2. `POST /api/players/me/visit` records today's visit and returns the streak.
3. The badge renders only when the streak is positive; guests and failures render nothing.

## The rule

| Stored `last_seen_day` | Result                 |
| ---------------------- | ---------------------- |
| today                  | unchanged (idempotent) |
| yesterday              | `streak + 1`           |
| anything else, or null | `streak = 1`           |
| in the future          | unchanged              |

`longest_streak` is the best run ever reached and is never lowered.

**Idempotency is the load-bearing property.** "Open the page" happens constantly — a refresh, a second
tab, a phone and a laptop. Counting each one would inflate the number to nothing. Two things enforce it:

- `nextStreakState` in `server/src/db/streak.ts` is pure and decides the rule in one place.
- `recordVisit` in `server/src/db/streak.repository.ts` does `SELECT … FOR UPDATE` inside a transaction,
  so concurrent visits serialise and the second one sees `last_seen_day === today`.

Verified live: 12 concurrent `POST /visit` calls after backdating the row to yesterday produced exactly
one increment.

## Reset time

`DAILY_RESET_TIMEZONE` (default `Europe/Berlin`) decides what "today" means.

The **server location does not decide this** — the host's clock setting does, and most VPS images
default to UTC. Relying on that would put the reset at 01:00 or 02:00 for CET players. Instead the
process and the database stay in UTC (so logs and timestamps remain comparable) and only this one
boundary converts, via `Intl.DateTimeFormat`. A typo is rejected at boot by `validateEnv` rather than
failing on every request.

`Europe/Berlin` is offset-identical to `Europe/Zagreb` and `Europe/Sarajevo` — all CET/CEST — so it
matches the player base. Players outside that zone see the reset at their own local offset from CET;
for a UK player that is 23:00, for Finland 03:00.

## Day arithmetic

Day keys are `YYYY-MM-DD` **calendar labels**, not instants. Differences are computed on the label via
`Date.UTC`, never with local `Date` maths — otherwise the 23- and 25-hour days around a DST change
would make a consecutive visit look like a gap. Tested for both transitions.

## Guests

A streak needs an account row. Guests have none, `requireAuth` rejects the request, `recordVisit`
returns null and the badge stays hidden. Signing out hides it too.

## Schema

`players` gained three columns (migration `0009_chief_crystal.sql`, additive and safe):

| Column           | Purpose                                |
| ---------------- | -------------------------------------- |
| `streak`         | current consecutive days               |
| `longest_streak` | best run ever                          |
| `last_seen_day`  | `date` label of the last counted visit |
