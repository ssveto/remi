// client/lib/game-bridge.ts
//
// The seam between the engine and the shell.
//
// There is no `MenuScene` any more: the menu is DOM plus a Canvas 2D layer, and
// Phaser only exists to run a match. So the engine can no longer call
// `scene.start('MenuScene')`, and the shell cannot reach into a scene either.
//
// `main.ts` installs both handlers once; everything else calls through here.
// Keeping it in one tiny module is deliberate — it is the only thing both
// sides import, so it must stay free of Phaser and of the shell's code.
import type { NetworkManager } from "./network-manager";
import type { AIDifficulty } from "@shared/index";

/** What a game scene needs to start. Mirrors `GameSceneLaunchData`. */
export interface GameLaunchOptions {
  isMultiplayer: boolean;
  networkManager?: NetworkManager;
  roomId?: string | null;
  gameConfig?: {
    maxPlayers?: number;
    rounds?: number;
    aiCount?: number;
    /** Bot skill tier chosen on the setup screen. */
    aiDifficulty?: AIDifficulty;
    predictionEnabled?: boolean;
  };
}

type StartHandler = (options: GameLaunchOptions) => void;
type MenuHandler = () => void;
type PauseHandler = (paused: boolean) => void;
type LeaveHandler = () => void;

let startHandler: StartHandler | null = null;
let menuHandler: MenuHandler | null = null;
let pauseHandler: PauseHandler | null = null;
let leaveHandler: LeaveHandler | null = null;

/** Installed once by `main.ts`. */
export function installGameBridge(handlers: {
  startGame: StartHandler;
  showMenu: MenuHandler;
  /** Freeze/unfreeze the live match (the rotate overlay uses this). */
  setPaused?: PauseHandler;
  /**
   * Ask the match to show its own "leave the game?" confirmation.
   *
   * Browser/OS Back cannot unload a live match: the history layer calls this
   * instead, so an accidental swipe cannot silently forfeit a multiplayer game
   * (or leave the seat occupied until the server's reconnect grace expires).
   */
  requestLeaveMatch?: LeaveHandler;
}): void {
  startHandler = handlers.startGame;
  menuHandler = handlers.showMenu;
  pauseHandler = handlers.setPaused ?? null;
  leaveHandler = handlers.requestLeaveMatch ?? null;
}

/** Ask the shell to launch a match. Starts the engine if it is not up yet. */
export function requestGameStart(options: GameLaunchOptions): void {
  if (!startHandler) {
    console.warn("Game bridge is not installed; cannot start a match");
    return;
  }
  startHandler(options);
}

/** Leave the match and return to the menu. */
export function requestMenu(): void {
  menuHandler?.();
}

/** Ask the running match to show its "leave the game?" confirmation. */
export function requestLeaveMatch(): void {
  leaveHandler?.();
}

/**
 * Freeze or resume the running match.
 *
 * Used by the display chrome while the device is in portrait: the old
 * `UIScene` paused `GameScene` directly, but the chrome is Phaser-free, so the
 * engine side is reached through this seam instead.
 */
export function setGamePaused(paused: boolean): void {
  pauseHandler?.(paused);
}
