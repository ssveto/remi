// bench/ai-bench.ts
//
// Phase 0 measurement harness for the shared AI engine (AIPlayer).
//
// It drives AIPlayer against the REAL Remi engine (no mocks), matching the
// integration test setup, so the numbers reflect the production solve path
// (validateMelds -> ValidationBridge -> MeldValidator).
//
// Run:  node_modules/.bin/tsx bench/ai-bench.ts
// Optional env:
//   BENCH_ITERS=25   iterations per scenario
//   BENCH_HANDS=1    self-play turns to time (0 to skip)

import { performance } from "node:perf_hooks";
import { AIPlayer, AIDifficulty } from "../shared/AI/ai-player";
import { Remi } from "../shared/AI/remi";
import { Card } from "../shared/AI/card";
import { GamePhase } from "../shared/types/game-state.types";
import type { Suit } from "../shared/types/card-data.types";

const ITERS = Number(process.env.BENCH_ITERS ?? 25);
const SELF_PLAY_TURNS = Number(process.env.BENCH_HANDS ?? 1);

function card(suit: Suit, value: number, id?: string): Card {
  return new Card(suit, value, true, id);
}

function makeAI(): AIPlayer {
  return new AIPlayer({
    difficulty: AIDifficulty.EXPERT,
    thinkDelay: 0,
    randomness: 0,
  });
}

/** Deterministic 14-card turn, player 0 in MELD phase with a top discard. */
function remiInTurn(hand: Card[]): Remi {
  const remi = new Remi();
  remi.newGame(2);
  remi.endTurn();
  remi.endTurn();
  remi.restoreTurnState({
    hand,
    melds: [],
    phase: GamePhase.MELD,
    finishingCard: null,
    discardCard: card("SPADE", 6, "top-discard"),
    playersHaveOpened: [false, false],
  });
  return remi;
}

interface Scenario {
  name: string;
  hand: Card[];
}

// Representative hands: opening-heavy, joker-heavy, scattered, near-meld heavy.
const scenarios: Scenario[] = [
  {
    name: "opening-heavy (set+run)",
    hand: [
      card("HEART", 10, "h10"),
      card("DIAMOND", 10, "d10"),
      card("SPADE", 10, "s10"),
      card("CLUB", 10, "c10"),
      card("HEART", 11, "h11"),
      card("HEART", 12, "h12"),
      card("HEART", 13, "h13"),
      card("CLUB", 2, "spare1"),
      card("CLUB", 5, "spare2"),
      card("DIAMOND", 7, "spare3"),
      card("SPADE", 9, "spare4"),
      card("CLUB", 3, "spare5"),
      card("DIAMOND", 4, "spare6"),
      card("SPADE", 8, "spare7"),
    ],
  },
  {
    name: "joker-heavy",
    hand: [
      card("HEART", 9, "h9"),
      card("DIAMOND", 9, "d9"),
      card("JOKER_RED", 14, "jr"),
      card("HEART", 5, "h5"),
      card("HEART", 6, "h6"),
      card("HEART", 7, "h7"),
      card("JOKER_BLACK", 14, "jb"),
      card("CLUB", 2, "spare1"),
      card("CLUB", 12, "spare2"),
      card("DIAMOND", 13, "spare3"),
      card("SPADE", 14, "spare4"),
      card("CLUB", 8, "spare5"),
      card("DIAMOND", 11, "spare6"),
      card("SPADE", 3, "spare7"),
    ],
  },
  {
    name: "scattered (few melds)",
    hand: [
      card("HEART", 2, "h2"),
      card("DIAMOND", 5, "d5"),
      card("CLUB", 8, "c8"),
      card("SPADE", 11, "s11"),
      card("HEART", 13, "h13"),
      card("CLUB", 3, "c3"),
      card("DIAMOND", 9, "d9"),
      card("SPADE", 4, "s4"),
      card("HEART", 6, "h6"),
      card("CLUB", 12, "c12"),
      card("DIAMOND", 14, "d14"),
      card("SPADE", 7, "s7"),
      card("HEART", 9, "h9"),
      card("CLUB", 5, "c5"),
    ],
  },
  {
    name: "near-meld heavy (many pairs)",
    hand: [
      card("HEART", 10, "h10"),
      card("DIAMOND", 10, "d10"),
      card("HEART", 11, "h11"),
      card("DIAMOND", 11, "d11"),
      card("HEART", 12, "h12"),
      card("DIAMOND", 12, "d12"),
      card("HEART", 13, "h13"),
      card("DIAMOND", 13, "d13"),
      card("CLUB", 10, "c10"),
      card("SPADE", 10, "s10"),
      card("CLUB", 5, "c5"),
      card("SPADE", 6, "s6"),
      card("CLUB", 7, "c7"),
      card("SPADE", 8, "s8"),
    ],
  },
];

interface Timing {
  n: number;
  total: number;
  min: number;
  max: number;
}

function record(t: Timing, ms: number): void {
  t.n++;
  t.total += ms;
  if (t.n === 1 || ms < t.min) t.min = ms;
  if (ms > t.max) t.max = ms;
}

function fmt(t: Timing): string {
  const avg = t.total / t.n;
  return `n=${t.n} avg=${avg.toFixed(2)}ms min=${t.min.toFixed(2)}ms max=${t.max.toFixed(2)}ms total=${t.total.toFixed(0)}ms`;
}

/** Wrap a Remi instance's validateMelds to count calls (hotspot #1 evidence). */
function countingRemi(hand: Card[]): { remi: Remi; calls: () => number } {
  const remi = remiInTurn(hand);
  const orig = remi.validateMelds.bind(remi);
  let n = 0;
  (remi as any).validateMelds = (pi: number, cards: Card[]) => {
    n++;
    return orig(pi, cards);
  };
  return { remi, calls: () => n };
}

async function benchScenario(s: Scenario): Promise<{
  plan: Timing;
  draw: Timing;
  anyMeld: boolean;
  validateCallsPerPlan: number;
  validateCallsPerDraw: number;
}> {
  const plan: Timing = { n: 0, total: 0, min: 0, max: 0 };
  const draw: Timing = { n: 0, total: 0, min: 0, max: 0 };
  let anyMeld = false;
  let validateCallsPerPlan = 0;
  let validateCallsPerDraw = 0;
  let nodesPerPlan = 0;

  for (let i = 0; i < ITERS; i++) {
    // Fresh AI + engine per iteration → worst-case, no cache carry-over.
    {
      const { remi, calls } = countingRemi(s.hand);
      const ai = makeAI();
      const t0 = performance.now();
      const p = await ai.planMeldAndDiscard(remi, 0);
      record(plan, performance.now() - t0);
      if (i === 0) {
        validateCallsPerPlan = calls();
        nodesPerPlan = (ai as any)._recursionCounter;
      }
      if (p.meldsToLay.length > 0) anyMeld = true;
    }
    {
      const { remi, calls } = countingRemi(s.hand);
      const ai = makeAI();
      const t0 = performance.now();
      await ai.shouldDrawFromDiscard(remi, 0);
      record(draw, performance.now() - t0);
      if (i === 0) validateCallsPerDraw = calls();
    }
  }

  return {
    plan,
    draw,
    anyMeld,
    validateCallsPerPlan,
    validateCallsPerDraw,
    nodesPerPlan,
  };
}

/** Bounded self-play to get a realistic average per full AI turn. */
async function benchSelfPlay(maxTurns: number): Promise<Timing> {
  const t: Timing = { n: 0, total: 0, min: 0, max: 0 };
  const remi = new Remi();
  remi.newGame(2);
  const ai = makeAI();

  const startTurn = remi.getState().turnNumber;
  let guard = 0;
  while (
    guard++ < 2000 &&
    remi.getPhase() !== GamePhase.GAME_OVER &&
    remi.getState().turnNumber - startTurn < maxTurns
  ) {
    const p = remi.getCurrentPlayer();
    const phase = remi.getPhase();
    const t0 = performance.now();

    if (phase === GamePhase.DRAW) {
      if (await ai.shouldTakeFinishingCard(remi, p)) remi.takeFinishingCard(p);
      else remi.drawCard(p);
    } else if (phase === GamePhase.MELD) {
      const plan = await ai.planMeldAndDiscard(remi, p);
      if (plan.meldsToLay.length > 0) remi.layDownMelds(p, plan.meldsToLay);
      if (!remi.discardCard(p, plan.cardToDiscard)) {
        const fb = remi
          .getPlayerHand(p)
          .find((c) => c.suit !== "JOKER_RED" && c.suit !== "JOKER_BLACK");
        if (!fb || !remi.discardCard(p, fb)) break;
      }
    } else {
      break;
    }

    record(t, performance.now() - t0);
  }
  return t;
}

async function main(): Promise<void> {
  console.log(
    "=== Remi AI solve benchmark (real engine, EXPERT, randomness=0) ===",
  );
  console.log(`iterations per scenario: ${ITERS}\n`);

  for (const s of scenarios) {
    const {
      plan,
      draw,
      anyMeld,
      validateCallsPerPlan,
      validateCallsPerDraw,
      nodesPerPlan,
    } = await benchScenario(s);
    console.log(`— ${s.name}`);
    console.log(
      `    planMeldAndDiscard   ${fmt(plan)}  (meldsFound=${anyMeld}, validateMelds/solve=${validateCallsPerPlan}, backtrackNodes=${nodesPerPlan})`,
    );
    console.log(
      `    shouldDrawFromDiscard ${fmt(draw)}  (validateMelds/solve=${validateCallsPerDraw})`,
    );
  }

  if (SELF_PLAY_TURNS > 0) {
    console.log(
      `\n— self-play (mixed hands, up to ${SELF_PLAY_TURNS} turns, reuse AI)`,
    );
    const t = await benchSelfPlay(SELF_PLAY_TURNS);
    console.log(`    per-full-turn ${fmt(t)}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
