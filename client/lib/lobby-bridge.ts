// client/lib/lobby-bridge.ts
//
// A one-slot bridge between the engine and the DOM lobby.
//
// The multiplayer game scene has a "Igraj opet" action that must return to the
// lobby *with its live socket*. The lobby is DOM and owned by `main.ts`, and
// `game-scene.ts` must not import `main.ts` (circular, and it would drag the
// whole boot path into the engine chunk). So the game side calls through this
// module and `main.ts` installs the handler at boot.

import type { NetworkManager } from "./network-manager";

export type ReturnToLobbyHandler = (
  networkManager: NetworkManager,
  roomId: string | null,
) => void;

let handler: ReturnToLobbyHandler | null = null;

/** Installed once by `main.ts`. */
export function setReturnToLobbyHandler(next: ReturnToLobbyHandler): void {
  handler = next;
}

/**
 * Ask the shell to reopen the lobby with an already-connected manager.
 *
 * No-op when nothing is installed (e.g. the scene is driven by a benchmark),
 * which is preferable to throwing.
 */
export function returnToLobby(
  networkManager: NetworkManager,
  roomId: string | null,
): void {
  handler?.(networkManager, roomId);
}
