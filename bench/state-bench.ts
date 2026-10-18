// bench/state-bench.ts
//
// Phase 0 measurement harness for the server's authoritative state.
//
// Reproduces the hot paths:
//   - getInternalState()   (deep-clones hands/melds + scores all players;
//                           called on EVERY move validation)
//   - getState(playerId)   (full per-client state build)
//   - getPublicState()     (full public state build, every broadcast)
//   - a real draw->skip->discard turn (validators -> getInternalState)
//
// Run:  cd server && ../node_modules/.bin/tsx ../bench/state-bench.ts
// Env:  LOG_LEVEL=silent is recommended (set below if unset).

import { performance } from "node:perf_hooks";
import { ServerGameState } from "../server/src/models/ServerGameState";
import type { CardData } from "../shared/types/card-data.types";
import { GamePhase, isJoker } from "../shared";

if (!process.env.LOG_LEVEL) process.env.LOG_LEVEL = "silent";

const REPEAT = Number(process.env.BENCH_REPEAT ?? 2000);
const TURNS = Number(process.env.BENCH_TURNS ?? 400);

function card(suit: string, value: number, id: string): CardData {
  return { id, suit, value, isFaceUp: true } as CardData;
}

function makeGame(playerCount: number): {
  game: ServerGameState;
  ids: string[];
  names: Map<string, string>;
} {
  const ids = Array.from({ length: playerCount }, (_, i) => `p${i + 1}`);
  const names = new Map(ids.map((id, i) => [id, `Player ${i + 1}`]));
  const game = new ServerGameState(ids, names, 10);
  return { game, ids, names };
}

/** Inject a realistic opening board: each player holds a hand + two melds. */
function seedBoard(game: ServerGameState, ids: string[]): void {
  const handMap = (game as any).playerHands as Map<string, CardData[]>;
  const meldMap = (game as any).playerMelds as Map<string, CardData[][]>;
  const opened = (game as any).playersOpened as Set<string>;

  ids.forEach((id, p) => {
    const hand: CardData[] = [];
    for (let i = 0; i < 10; i++) {
      hand.push(card("CLUB", 2 + (i % 12), `h_${id}_${i}`));
    }
    handMap.set(id, hand);

    const set: CardData[] = [0, 1, 2, 3].map((i) =>
      card(["HEART", "DIAMOND", "SPADE", "CLUB"][i], 10 + p, `s_${id}_${i}`),
    );
    const run: CardData[] = [0, 1, 2].map((i) =>
      card("HEART", 6 + i, `r_${id}_${i}`),
    );
    meldMap.set(id, [set, run]);
    opened.add(id);
  });
}

function timeIt(label: string, fn: () => void, repeat: number): number {
  // Warm up so JIT/IC settles before measuring.
  for (let i = 0; i < Math.min(200, repeat); i++) fn();
  const t0 = performance.now();
  for (let i = 0; i < repeat; i++) fn();
  const total = performance.now() - t0;
  const per = total / repeat;
  console.log(
    `  ${label.padEnd(26)} ${per.toFixed(4)} ms/call  (${repeat} calls, ${total.toFixed(0)} ms)`,
  );
  return per;
}

function main(): void {
  for (const players of [2, 4, 10]) {
    const { game, ids } = makeGame(players);
    seedBoard(game, ids);

    console.log(`\n=== ServerGameState — ${players} players ===`);
    timeIt(
      "getInternalState()",
      () => (game as any).getInternalState(),
      REPEAT,
    );
    timeIt("getState(pid)", () => game.getState(ids[0]), REPEAT);
    timeIt("getPublicState()", () => game.getPublicState(), REPEAT);
  }

  // Real turn loop: draw -> skipMeld -> discard, timed per turn.
  const { game, ids } = makeGame(4);
  seedBoard(game, ids);
  const t0 = performance.now();
  let played = 0;
  for (let i = 0; i < TURNS; i++) {
    const pid = ids[i % ids.length];
    try {
      if (game.getState(pid).phase === GamePhase.DRAW) game.drawCard(pid);
      game.skipMeld(pid);
      const hand = game.getState(pid).myHand ?? [];
      const target =
        [...hand].reverse().find((c) => !isJoker(c)) ?? hand[hand.length - 1];
      if (target) game.discardCard(pid, target.id);
      played++;
    } catch {
      // advance regardless
    }
  }
  const total = performance.now() - t0;
  console.log(
    `\n=== Real turn loop (4 players) ===\n  ${played} turns in ${total.toFixed(0)} ms → ${(total / played).toFixed(3)} ms/turn\n`,
  );
}

main();
