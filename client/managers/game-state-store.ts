// client/managers/game-state-store.ts
//
// The client used to treat the last server snapshot as scratch space: handlers
// assigned into it directly (`currentServerState.myHand = ...`). That made the
// "server truth" a patchwork of values from different versions, and it is the
// same class of bug as the boolean soup — state nobody can reason about.
//
// The store owns the snapshot and replaces it immutably. `sealGameState` freezes
// the parts handlers used to mutate, so any future in-place write fails loudly
// in development instead of drifting silently.

import type {
  CardData,
  GamePhase,
  GameStateDelta,
  GameStateUpdate,
  PlayerState,
} from "../../shared/types/socket-events";

function sealCard(card: CardData): CardData {
  return Object.freeze({ ...card }) as CardData;
}

function sealMeld(meld: readonly CardData[]): CardData[] {
  return Object.freeze(meld.map(sealCard)) as unknown as CardData[];
}

function sealPlayer(player: PlayerState): PlayerState {
  const sealed: PlayerState = {
    ...player,
    melds: Object.freeze(player.melds.map(sealMeld)) as unknown as CardData[][],
  };
  return Object.freeze(sealed) as PlayerState;
}

/**
 * Return a frozen copy of a server snapshot.
 *
 * The top level, the player list, each player, every meld, every meld card and
 * the local hand are sealed. This is shallow for scalar fields, which is all
 * the client needs: those are never mutated, only replaced.
 */
export function sealGameState(state: GameStateUpdate): GameStateUpdate {
  const sealed = {
    ...state,
    players: Object.freeze(state.players.map(sealPlayer)),
    myHand: state.myHand
      ? (Object.freeze(state.myHand.map(sealCard)) as unknown as CardData[])
      : state.myHand,
    discardPileTop: state.discardPileTop
      ? sealCard(state.discardPileTop)
      : state.discardPileTop,
    finishingCard: state.finishingCard
      ? sealCard(state.finishingCard)
      : state.finishingCard,
  };
  return Object.freeze(sealed) as unknown as GameStateUpdate;
}

/**
 * Read-only projection of a snapshot for the local player. Rendering and rule
 * checks read this instead of re-deriving the same facts from raw state.
 */
export interface GameView {
  myPlayerId: string;
  /** Index of the local player in `players`, or -1 before the seat is known. */
  myIndex: number;
  me: PlayerState | null;
  players: readonly PlayerState[];
  isMyTurn: boolean;
  phase: GamePhase;
  currentPlayerId: string;
  myHand: readonly CardData[];
}

export function deriveGameView(
  state: GameStateUpdate | null,
  myPlayerId: string,
): GameView | null {
  if (!state) return null;

  const myIndex = state.players.findIndex((player) => player.id === myPlayerId);

  return {
    myPlayerId,
    myIndex,
    me: myIndex >= 0 ? state.players[myIndex] : null,
    players: state.players,
    isMyTurn: state.currentPlayerId === myPlayerId,
    phase: state.phase,
    currentPlayerId: state.currentPlayerId,
    myHand: state.myHand ?? [],
  };
}

/** Immutable owner of the latest full server snapshot. */
export class GameStateStore {
  #snapshot: GameStateUpdate | null = null;
  #version = 0;

  get snapshot(): GameStateUpdate | null {
    return this.#snapshot;
  }

  get version(): number {
    return this.#version;
  }

  /** Replace the snapshot with a fresh full state. */
  replace(state: GameStateUpdate | null): GameStateUpdate | null {
    this.#snapshot = state ? sealGameState(state) : null;
    if (state?.version !== undefined) this.#version = state.version;
    return this.#snapshot;
  }

  /** Forget everything (round/game transitions). */
  clear(): void {
    this.#snapshot = null;
    this.#version = 0;
  }

  /**
   * Apply a mid-turn patch on top of the last full snapshot.
   *
   * @returns the new snapshot, or null when there is no base to patch.
   */
  applyDelta(delta: GameStateDelta): GameStateUpdate | null {
    const prev = this.#snapshot;
    if (!prev) return null;

    const changedById = new Map(
      delta.changedPlayers.map((player) => [player.id, player]),
    );

    const players = prev.players.map((player) => {
      const changed = changedById.get(player.id);
      if (changed) return { ...changed };
      if (player.isCurrentPlayer && player.id !== delta.currentPlayerId) {
        return { ...player, isCurrentPlayer: false };
      }
      if (player.id === delta.currentPlayerId && !player.isCurrentPlayer) {
        return { ...player, isCurrentPlayer: true };
      }
      return player;
    });

    return this.replace({
      ...prev,
      phase: delta.phase,
      currentPlayerId: delta.currentPlayerId,
      drawPileSize: delta.drawPileSize,
      discardPileTop: delta.discardPileTop,
      discardCardDrawnId: delta.discardCardDrawnId,
      jokerDiscardPending: delta.jokerDiscardPending,
      players,
      version: delta.version,
    });
  }

  /** Replace only the private hand, leaving the rest of the snapshot intact. */
  setMyHand(
    myHand: CardData[],
    drewFinishingCard?: boolean,
    version?: number,
  ): GameStateUpdate | null {
    const prev = this.#snapshot;
    if (!prev) return null;
    return this.replace({
      ...prev,
      myHand,
      drewFinishingCard: drewFinishingCard ?? prev.drewFinishingCard,
      version: version ?? prev.version,
    });
  }

  /** Optimistic local removal after a discard (used before the server ack). */
  removeCardFromHand(cardId: string): GameStateUpdate | null {
    const prev = this.#snapshot;
    if (!prev) return null;
    return this.replace({
      ...prev,
      myHand: (prev.myHand ?? []).filter((card) => card.id !== cardId),
    });
  }
}
