// client/__tests__/setup-config.test.ts
//
// The setup screen's state -> engine config mapping. The DOM itself needs a
// browser (jest runs headless here), so the mapping is pure and tested directly;
// that is where the invariant lives.
import { describe, expect, it } from "@jest/globals";
import { AIDifficulty, GAME_CONFIG } from "@shared/index";
import {
  SETUP_LIMITS,
  buildSinglePlayerConfig,
  clampBots,
  clampRounds,
} from "../lib/setup-config";

describe("clampBots", () => {
  it("keeps the count inside the offered range", () => {
    expect(clampBots(SETUP_LIMITS.MAX_BOTS + 3)).toBe(SETUP_LIMITS.MAX_BOTS);
    expect(clampBots(SETUP_LIMITS.MIN_BOTS - 3)).toBe(SETUP_LIMITS.MIN_BOTS);
    expect(clampBots(3)).toBe(3);
  });

  it("survives a non-numeric value", () => {
    expect(clampBots(Number.NaN)).toBe(SETUP_LIMITS.MIN_BOTS);
  });
});

describe("clampRounds", () => {
  it("respects the game's round limit", () => {
    expect(clampRounds(GAME_CONFIG.MAX_ROUNDS + 5)).toBe(
      GAME_CONFIG.MAX_ROUNDS,
    );
    expect(clampRounds(0)).toBe(1);
  });
});

describe("buildSinglePlayerConfig", () => {
  it("reserves one seat for the human", () => {
    const config = buildSinglePlayerConfig({
      bots: 3,
      rounds: 5,
      difficulty: AIDifficulty.MEDIUM,
      predictionEnabled: true,
    });

    expect(config.aiCount).toBe(3);
    expect(config.maxPlayers).toBe(4);
  });

  it("carries the chosen difficulty through", () => {
    const config = buildSinglePlayerConfig({
      bots: 2,
      rounds: 3,
      difficulty: AIDifficulty.EASY,
      predictionEnabled: false,
    });

    // The bug this guards: the scene used to hardcode EXPERT, so the choice was
    // discarded between the screen and the engine.
    expect(config.aiDifficulty).toBe(AIDifficulty.EASY);
    expect(config.predictionEnabled).toBe(false);
  });

  it("clamps both counters, so the engine never sees an impossible setup", () => {
    const config = buildSinglePlayerConfig({
      bots: 99,
      rounds: 999,
      difficulty: AIDifficulty.EXPERT,
      predictionEnabled: true,
    });

    expect(config.aiCount).toBe(SETUP_LIMITS.MAX_BOTS);
    expect(config.maxPlayers).toBe(SETUP_LIMITS.MAX_BOTS + 1);
    expect(config.rounds).toBe(GAME_CONFIG.MAX_ROUNDS);
  });
});
