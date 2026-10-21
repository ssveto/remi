// server/src/game/ServerAIManager.difficulty.test.ts
//
// Bots used to all play at the manager default no matter which tier the host
// picked in the lobby. Difficulty is now per seat, with the manager default as
// the fallback.
import { describe, expect, it } from "@jest/globals";
import {
  AIDifficulty,
  randomnessForDifficulty,
} from "../../../shared/AI/ai-player";
import { ServerAIManager } from "./ServerAIManager";

describe("ServerAIManager per-seat difficulty", () => {
  it("uses the configured default when no per-seat tier is given", () => {
    const manager = new ServerAIManager({ difficulty: AIDifficulty.MEDIUM });
    manager.initialize([1, 2]);

    expect(manager.difficultyFor(1)).toBe(AIDifficulty.MEDIUM);
    expect(manager.difficultyFor(2)).toBe(AIDifficulty.MEDIUM);
  });

  it("uses the tier chosen for each seat", () => {
    const manager = new ServerAIManager();
    manager.initialize(
      [1, 2, 3],
      new Map([
        [1, AIDifficulty.EASY],
        [3, AIDifficulty.HARD],
      ]),
    );

    expect(manager.difficultyFor(1)).toBe(AIDifficulty.EASY);
    // Seat 2 had no choice: falls back to the default.
    expect(manager.difficultyFor(2)).toBe(AIDifficulty.EXPERT);
    expect(manager.difficultyFor(3)).toBe(AIDifficulty.HARD);
  });

  it("gives every registered bot its own difficulty", () => {
    const manager = new ServerAIManager();
    manager.initialize(
      [1, 2],
      new Map([
        [1, AIDifficulty.EASY],
        [2, AIDifficulty.EXPERT],
      ]),
    );

    const players = (manager as unknown as { aiPlayers: Map<number, unknown> })
      .aiPlayers;
    const easy = players.get(1) as { config: { difficulty: AIDifficulty } };
    const expert = players.get(2) as { config: { difficulty: AIDifficulty } };

    expect(easy.config.difficulty).toBe(AIDifficulty.EASY);
    expect(expert.config.difficulty).toBe(AIDifficulty.EXPERT);
  });

  it("gives each seat its tier's randomness, not the default", () => {
    const manager = new ServerAIManager();
    manager.initialize(
      [1, 2],
      new Map([
        [1, AIDifficulty.EASY],
        [2, AIDifficulty.EXPERT],
      ]),
    );

    const players = (manager as unknown as { aiPlayers: Map<number, unknown> })
      .aiPlayers;
    const easy = players.get(1) as { config: { randomness: number } };
    const expert = players.get(2) as { config: { randomness: number } };

    expect(easy.config.randomness).toBe(
      randomnessForDifficulty(AIDifficulty.EASY),
    );
    expect(expert.config.randomness).toBe(
      randomnessForDifficulty(AIDifficulty.EXPERT),
    );
    // The two must not collapse onto one value.
    expect(easy.config.randomness).toBeGreaterThan(expert.config.randomness);
  });

  it("forgets previous seat tiers when a game is re-initialized", () => {
    const manager = new ServerAIManager();
    manager.initialize([1], new Map([[1, AIDifficulty.EASY]]));
    expect(manager.difficultyFor(1)).toBe(AIDifficulty.EASY);

    // A new game with no explicit tiers must not inherit the old ones.
    manager.initialize([1]);
    expect(manager.difficultyFor(1)).toBe(AIDifficulty.EXPERT);
  });
});
