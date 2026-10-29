// client/lib/minigame/contracts.ts
//
// What every lounge mini-game has to expose.
//
// The modal drives all of them the same way: it owns the canvas, the loop and
// the input, and asks the game for state changes and drawing. Keeping the state
// inside a closure (rather than a generic `MiniGame<TState>` held in a
// heterogeneous registry) avoids an `any` at every call site while still
// letting all three cores stay pure and unit-testable.

export type GamePhase = "ready" | "playing" | "dead";

export interface GameEvents {
  /** Points scored this frame. */
  scored: number;
  /** True on the frame the round ended. */
  died: boolean;
}

export interface GameInstance {
  readonly phase: GamePhase;
  readonly score: number;
  /** Advance by `dtMs`. `random` is injectable so behaviour is testable. */
  update(dtMs: number, random?: () => number): GameEvents;
  /** Primary action: a tap, a click, or the spacebar. */
  tap(): void;
  /** Start a fresh round. */
  reset(): void;
  /** Draw in logical game units; the canvas transform is already applied. */
  draw(ctx: CanvasRenderingContext2D): void;
}

export interface MiniGameDefinition {
  readonly id: string;
  /** Shown in the tab bar. */
  readonly label: string;
  /** `localStorage` key holding this game's best score. */
  readonly bestKey: string;
  /** Logical play area, in game units. */
  readonly width: number;
  readonly height: number;
  /** One line under the canvas; may contain inline markup. */
  readonly hint: string;
  create(): GameInstance;
}
