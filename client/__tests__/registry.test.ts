// client/__tests__/registry.test.ts
//
// The game registry: every entry is complete, and every entry runs.
//
// This is the cheap guard that catches "added a game, forgot a field" and
// "the adapter throws on the first tap" without needing a canvas.
import { describe, expect, it } from "@jest/globals";
import { MINI_GAMES, gameById } from "../lib/minigame/registry";
import { BEST_KEY_PREFIX } from "../lib/minigame/minigame-best";

describe("the roster", () => {
  it("offers the three games", () => {
    expect(MINI_GAMES.map((game) => game.id)).toEqual([
      "flappy",
      "chip",
      "dino",
    ]);
  });

  it("gives each game a unique id and record key", () => {
    const ids = new Set(MINI_GAMES.map((game) => game.id));
    const keys = new Set(MINI_GAMES.map((game) => game.bestKey));
    expect(ids.size).toBe(MINI_GAMES.length);
    expect(keys.size).toBe(MINI_GAMES.length);
  });

  it("namespaces every record key", () => {
    for (const game of MINI_GAMES) {
      expect(game.bestKey.startsWith(BEST_KEY_PREFIX)).toBe(true);
    }
  });

  it("has a label, a hint and a positive play area for each", () => {
    for (const game of MINI_GAMES) {
      expect(game.label.length).toBeGreaterThan(0);
      expect(game.hint.length).toBeGreaterThan(0);
      expect(game.width).toBeGreaterThan(0);
      expect(game.height).toBeGreaterThan(0);
    }
  });

  it("looks games up by id", () => {
    expect(gameById("chip")?.label).toBe("Čips");
    expect(gameById("nope")).toBeUndefined();
  });
});

describe("every game", () => {
  for (const definition of MINI_GAMES) {
    it(`${definition.id} starts ready, accepts a tap and runs`, () => {
      const game = definition.create();
      expect(game.phase).toBe("ready");
      expect(game.score).toBe(0);

      game.tap();
      expect(game.phase).toBe("playing");

      // A second of frames: enough for spawns, the meter and a possible death.
      for (let i = 0; i < 60; i++) {
        const events = game.update(16, () => 0.5);
        expect(Number.isFinite(game.score)).toBe(true);
        expect(events.scored).toBeGreaterThanOrEqual(0);
      }
    });

    it(`${definition.id} reset returns to a clean round`, () => {
      const game = definition.create();
      game.tap();
      for (let i = 0; i < 120; i++) game.update(16, () => 0.5);
      game.reset();
      expect(game.phase).toBe("ready");
      expect(game.score).toBe(0);
    });
  }
});
