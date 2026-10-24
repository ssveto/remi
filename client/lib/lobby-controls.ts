// client/lib/lobby-controls.ts
//
// Which waiting-room controls are usable, given the current roster.
//
// Pure so it can be tested without a DOM. The waiting room used to *add* the
// start button when a second player arrived, which made the whole column grow
// and re-centre — a host clicking "Dodaj bota" twice could land on the start
// button that had just slid under the cursor. The button is now always present
// and only changes between enabled and disabled, so nothing moves.
import { GAME_CONFIG } from "@shared/index";

/** Whether the host may start the match. */
export function canStartGame(playerCount: number): boolean {
  return playerCount >= GAME_CONFIG.MIN_PLAYERS;
}

/** Whether another bot can still fit in the room. */
export function canAddBot(playerCount: number): boolean {
  return playerCount < GAME_CONFIG.MAX_PLAYERS;
}
