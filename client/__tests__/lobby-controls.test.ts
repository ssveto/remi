// client/__tests__/lobby-controls.test.ts
//
// Guards the waiting-room layout regressions that made "Dodaj bota" unreliable:
//
//  1. The start button used to be *rendered* only once a second player arrived.
//     Its appearance grew the host-controls column, which re-centred the whole
//     waiting room, so the button under the pointer moved and the next click
//     landed on "Pokreni igru". The button is now always present and merely
//     toggles `disabled`, so the control predicates below must never depend on
//     anything but the roster size.
//
//  2. `canAddBot` used `<`, so a full room still offered the button and every
//     click came back as a server error.
//
// The DOM half of that fix is asserted against the stylesheet in
// `lobby-layout-css.test.ts`, since the client tests run without jsdom.
import { describe, expect, it } from "@jest/globals";
import { GAME_CONFIG } from "@shared/index";
import { canAddBot, canStartGame } from "../lib/lobby-controls";

describe("canStartGame", () => {
  it("needs at least two players", () => {
    expect(canStartGame(0)).toBe(false);
    expect(canStartGame(1)).toBe(false);
    expect(canStartGame(GAME_CONFIG.MIN_PLAYERS)).toBe(true);
    expect(canStartGame(4)).toBe(true);
  });

  it("tracks the rule rather than a hardcoded number", () => {
    expect(canStartGame(GAME_CONFIG.MIN_PLAYERS - 1)).toBe(false);
  });
});

describe("canAddBot", () => {
  it("allows another bot until the room is full", () => {
    expect(canAddBot(1)).toBe(true);
    expect(canAddBot(GAME_CONFIG.MAX_PLAYERS - 1)).toBe(true);
  });

  it("stops at the room size, not one past it", () => {
    // Used to be `length > MAX_PLAYERS`, which left the button enabled on a
    // full room and produced a server rejection on every click.
    expect(canAddBot(GAME_CONFIG.MAX_PLAYERS)).toBe(false);
    expect(canAddBot(GAME_CONFIG.MAX_PLAYERS + 1)).toBe(false);
  });
});
