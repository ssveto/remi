// client/__tests__/ai-manager.test.ts
//
// Focused coverage for the single-player bot turn. Drives AIManager.runTurn()
// against a deterministic fake clock and asserts the fixed pacing contract:
// the whole move sequence (draw -> think -> meld additions -> discard) ends at
// exactly turnStart + AI_TIMING.TURN_DURATION, even when the bot adds cards to
// melds. This is the behaviour counterpart to ai-timing.test.ts (which only
// checks the constants agree).
import { beforeAll, describe, expect, it, jest } from "@jest/globals";

// AIManager imports Phaser for its Scene *type* only; stub the module so the
// suite can run headless under the ESM preset.
jest.unstable_mockModule("phaser", () => ({
  __esModule: true,
  default: {},
  Scene: class {},
}));

let AIManager: typeof import("../scenes/managers/AIManager").AIManager;
let AI_TIMING: typeof import("../lib/ai-timing").AI_TIMING;
let AIDifficulty: typeof import("../lib/ai-player").AIDifficulty;
let GamePhase: typeof import("../../shared/index").GamePhase;
let GAME_CONFIG: typeof import("../../shared/index").GAME_CONFIG;

beforeAll(async () => {
  ({ AIManager } = await import("../scenes/managers/AIManager"));
  ({ AI_TIMING } = await import("../lib/ai-timing"));
  ({ AIDifficulty } = await import("../lib/ai-player"));
  ({ GamePhase } = await import("../../shared/index"));
  ({ GAME_CONFIG } = await import("../../shared/index"));
});

/**
 * A controllable stand-in for Phaser's Time.Clock. Timers are queued with an
 * absolute due time and only fire when the test advances the clock, so the
 * assertions can read the exact time each game action happened.
 */
class FakeClock {
  now = 0;
  private timers: Array<{ at: number; cb: () => void }> = [];

  delayedCall(delay: number, cb: () => void) {
    this.timers.push({ at: this.now + delay, cb });
    return { remove: () => {} } as any;
  }

  private async settle(): Promise<void> {
    // Awaiting handlers resolve on microtasks; the macrotask hop makes sure
    // all of them have run before the next timer is considered.
    for (let i = 0; i < 10; i++) await Promise.resolve();
    await new Promise((resolve) => setImmediate(resolve));
  }

  private async advanceOne(): Promise<void> {
    if (this.timers.length === 0) return;
    this.timers.sort((a, b) => a.at - b.at);
    const next = this.timers.shift()!;
    this.now = next.at;
    next.cb();
    await this.settle();
  }

  async runUntilIdle(maxSteps = 50): Promise<void> {
    for (let i = 0; i < maxSteps; i++) {
      await this.settle();
      if (this.timers.length === 0) return;
      await this.advanceOne();
    }
    throw new Error("FakeClock did not settle — turn never completed");
  }
}

interface RecordedEvent {
  name: string;
  at: number;
}

function makeHarness(additions: number, handSize = 4) {
  const clock = new FakeClock();
  const hand = [
    { id: "c1", suit: "HEART", value: 5 },
    { id: "c2", suit: "HEART", value: 6 },
    { id: "c3", suit: "HEART", value: 7 },
    { id: "c4", suit: "CLUB", value: 9 },
  ];
  // Pad the hand when a test needs the round-starting player's 15 cards.
  for (let i = hand.length; i < handSize; i++) {
    hand.push({ id: `pad${i}`, suit: "SPADE", value: (i % 10) + 2 });
  }

  const events: RecordedEvent[] = [];
  const mark = (name: string) => events.push({ name, at: clock.now });

  const state = { currentPlayer: 1, phase: GamePhase.MELD, numPlayers: 2 };
  const logic: any = {
    getState: () => state,
    getPlayerHand: () => hand.slice(),
    hasPlayerOpened: () => false,
    takeFinishingCard: () => {
      mark("takeFinishingCard");
      return true;
    },
    drawFromDiscard: () => {
      mark("drawFromDiscard");
      return true;
    },
    drawCard: () => {
      mark("draw");
      return true;
    },
    layDownMelds: () => {
      mark("layDownMelds");
      return true;
    },
    getPlayerMelds: () => [],
    addCardToMeld: () => {
      mark("addCardToMeld");
      return true;
    },
    discardCard: () => {
      mark("discard");
      return true;
    },
  };

  const stubAI = {
    shouldTakeFinishingCard: async () => false,
    shouldDrawFromDiscard: async () => false,
    planMeldAndDiscard: async () => ({
      meldsToLay: [],
      cardsToAddToMelds: Array.from({ length: additions }, (_, i) => ({
        card: { id: `add${i}`, suit: "HEART", value: 8 + i },
        meldOwner: 0,
        meldIndex: 0,
      })),
      cardToDiscard: hand[3],
    }),
  };

  const callbacks = {
    getLogic: () => logic,
    showMessage: jest.fn(),
    updatePlayerIcons: jest.fn(),
    onOpponentOpened: jest.fn(),
    onAITurnComplete: jest.fn(),
  };

  const manager = new AIManager({ time: clock } as any, callbacks as any, {
    difficulty: AIDifficulty.EXPERT,
  });
  manager.initializeForPlayers(2, 0);
  // Swap the real AI for a deterministic one that makes no melds.
  (manager as any).aiPlayers.set(1, stubAI);

  return { clock, manager, callbacks, events };
}

function at(events: RecordedEvent[], name: string): number | undefined {
  return events.find((e) => e.name === name)?.at;
}

describe("AIManager single-player turn pacing", () => {
  it("draws at the initial delay and discards at the end of the fixed turn", async () => {
    const { clock, manager, callbacks, events } = makeHarness(0);

    expect(manager.runTurn()).toBe(true);
    await clock.runUntilIdle();

    expect(at(events, "draw")).toBe(AI_TIMING.INITIAL_DELAY);
    expect(at(events, "discard")).toBe(AI_TIMING.TURN_DURATION);
    expect(callbacks.onAITurnComplete).toHaveBeenCalledTimes(1);
    expect(manager.isTurnRunning()).toBe(false);
  });

  it("keeps the total turn fixed when the bot adds cards to melds", async () => {
    const { clock, manager, events } = makeHarness(2);

    manager.runTurn();
    await clock.runUntilIdle();

    // Two additions share the meld-addition budget, then discard is unchanged.
    const thinkEnd = AI_TIMING.INITIAL_DELAY + AI_TIMING.THINK_DELAY;
    const perCard = AI_TIMING.MELD_ADDITION_BUDGET / 2;
    const additions = events.filter((e) => e.name === "addCardToMeld");

    expect(additions.map((e) => e.at)).toEqual([
      thinkEnd + perCard,
      thinkEnd + perCard * 2,
    ]);
    expect(at(events, "discard")).toBe(AI_TIMING.TURN_DURATION);
  });

  it("never ends a turn faster or slower than the fixed duration", async () => {
    const fast = makeHarness(0);
    fast.manager.runTurn();
    await fast.clock.runUntilIdle();

    const slow = makeHarness(4);
    slow.manager.runTurn();
    await slow.clock.runUntilIdle();

    expect(at(fast.events, "discard")).toBe(at(slow.events, "discard"));
    expect(at(slow.events, "discard")).toBe(AI_TIMING.TURN_DURATION);
  });

  it("skips the draw when the bot is the round's starting player (15 cards)", async () => {
    const { clock, manager, callbacks, events } = makeHarness(
      0,
      GAME_CONFIG.STARTING_PLAYER_HAND_SIZE,
    );

    expect(manager.runTurn()).toBe(true);
    await clock.runUntilIdle();

    // No draw of any kind — the extra card was dealt at round start.
    expect(at(events, "draw")).toBeUndefined();
    expect(at(events, "drawFromDiscard")).toBeUndefined();
    expect(at(events, "takeFinishingCard")).toBeUndefined();
    // The turn still runs to completion and discards at the fixed deadline.
    expect(at(events, "discard")).toBe(AI_TIMING.TURN_DURATION);
    expect(callbacks.onAITurnComplete).toHaveBeenCalledTimes(1);
  });
});
