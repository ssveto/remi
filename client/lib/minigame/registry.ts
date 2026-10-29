// client/lib/minigame/registry.ts
//
// The games offered in the waiting lounge, in tab order.
//
// Adding a game is: write a pure core, write a `GameInstance` adapter with its
// drawing, append it here. The modal builds its tabs from this list, so nothing
// else needs touching.
import type { MiniGameDefinition } from "./contracts";
import { FLAPPY_GAME } from "./flappy-game";
import { CHIP_GAME } from "./chip-game";
import { DINO_GAME } from "./dino-game";

export const MINI_GAMES: readonly MiniGameDefinition[] = [
  FLAPPY_GAME,
  CHIP_GAME,
  DINO_GAME,
];

export function gameById(id: string): MiniGameDefinition | undefined {
  return MINI_GAMES.find((game) => game.id === id);
}
