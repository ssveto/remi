// client/scenes/managers/DragDropManager.ts
import * as Phaser from "phaser";
import { Card } from "../../lib/card";
import { CardData, GamePhase } from "../../../shared/types/socket-events";
import { DEPTHS } from "../common";
import { snapPx, snapTweenPosition } from "./hand-layout";
import { computeGameLayout } from "./game-layout";
import type { LayoutMetrics } from "../../lib/layout-manager";

// =============================================================================
// CONSTANTS
// =============================================================================
export const DROP_ZONE_CONFIG = {
  EXPANSION: 60, // Extra size around drop zones for easier targeting
  DRAG_DEPTH: 1000,
} as const;

// =============================================================================
// TYPES
// =============================================================================

export type ZoneType = "DISCARD" | "CARDS_IN_HAND" | "MELD_TABLE";

export interface CardGameObject extends Phaser.GameObjects.Image {
  cardData?: Card | CardData;
  labelText?: Phaser.GameObjects.Text;
}

export interface DropResult {
  success: boolean;
  error?: string;
}

export interface DragDropCallbacks {
  // State queries
  isMyTurn: () => boolean;
  getCurrentPhase: () => GamePhase;
  isMultiplayer: () => boolean;

  // Card queries
  isCardSelected: (cardGO: CardGameObject) => boolean;
  getCardSpriteIndex: (cardGO: CardGameObject) => number;

  // Actions
  onCardDeselect: (cardGO: CardGameObject) => void;
  onHandReorder: (fromIndex: number, toIndex: number) => void;
  onDiscardDrop: (card: Card, cardGO: CardGameObject) => void;
  onMeldDrop: (
    card: Card,
    cardGO: CardGameObject,
    meldOwner: number | string,
    meldIndex: number,
  ) => void;

  updateHandDropZones: () => void;

  // UI feedback
  showMessage: (text: string) => void;
  updateHandDisplay: () => void;

  /** Current layout, so drop targets derive from the card size. */
  getLayoutMetrics: () => LayoutMetrics;
}

export interface DiscardZoneConfig {
  x: number;
  y: number;
  width?: number;
  height?: number;
}

// =============================================================================
// DRAG DROP MANAGER
// =============================================================================

/**
 * Manages all drag and drop functionality for cards.
 *
 * Responsibilities:
 * - Setting up Phaser drag/drop event listeners
 * - Tracking drag state (original position, depth)
 * - Validating drops against game rules (phase, turn)
 * - Routing valid drops to appropriate handlers
 * - Managing the discard pile drop zone
 * - Snap-back animation for invalid drops
 */
export class DragDropManager {
  private scene: Phaser.Scene;
  private callbacks: DragDropCallbacks;

  // Drop zones
  private discardDropZone: Phaser.GameObjects.Zone | null = null;

  // State
  private isDragEnabled: boolean = true;
  public isDragging: boolean = false;

  // Stable handler so teardown can actually remove it (an inline arrow in
  // setup() would leak one listener per scene lifecycle).
  private readonly onPointerUp = (): void => {
    this.isDragging = false;
  };

  constructor(scene: Phaser.Scene, callbacks: DragDropCallbacks) {
    this.scene = scene;
    this.callbacks = callbacks;
  }

  // ===========================================================================
  // PUBLIC API - SETUP
  // ===========================================================================

  /**
   * Initialize all drag and drop event listeners
   */
  setup(): void {
    this.scene.input.on(Phaser.Input.Events.DRAG_START, this.onDragStart, this);

    this.scene.input.on(Phaser.Input.Events.DRAG, this.onDrag, this);

    this.scene.input.on(Phaser.Input.Events.DRAG_END, this.onDragEnd, this);

    this.scene.input.on("pointerup", this.onPointerUp);

    this.scene.input.on(Phaser.Input.Events.DROP, this.onDrop, this);
  }

  /**
   * Remove all drag and drop event listeners
   */
  teardown(): void {
    this.scene.input.off(
      Phaser.Input.Events.DRAG_START,
      this.onDragStart,
      this,
    );
    this.scene.input.off(Phaser.Input.Events.DRAG, this.onDrag, this);
    this.scene.input.off(Phaser.Input.Events.DRAG_END, this.onDragEnd, this);
    this.scene.input.off(Phaser.Input.Events.DROP, this.onDrop, this);
    this.scene.input.off("pointerup", this.onPointerUp);
  }

  // ===========================================================================
  // PUBLIC API - DROP ZONES
  // ===========================================================================

  /**
   * Create the discard pile drop zone
   */

  public updateDropZones(
    x: number,
    y: number,
    width: number,
    height: number,
  ): void {
    const expandedW = width + DROP_ZONE_CONFIG.EXPANSION;
    const expandedH = height + DROP_ZONE_CONFIG.EXPANSION;

    if (this.discardDropZone) {
      this.discardDropZone.setPosition(x, y);
      // Update the input hit area
      this.discardDropZone.setSize(expandedW, expandedH);
      this.discardDropZone.setRectangleDropZone(expandedW, expandedH);
    }
  }
  createDiscardDropZone(config?: Partial<DiscardZoneConfig>): void {
    // Defaults come from the layout, so the target tracks the drawn card size
    // instead of the stale `common.ts` raster constants it used to read.
    const layout = computeGameLayout(this.callbacks.getLayoutMetrics());
    const width =
      config?.width ?? layout.card.width + DROP_ZONE_CONFIG.EXPANSION * 3;
    const height =
      config?.height ?? layout.card.height + DROP_ZONE_CONFIG.EXPANSION * 2.5;

    // Create drop zone
    this.discardDropZone = this.scene.add
      .zone(
        config?.x ?? layout.discardPile.x,
        config?.y ?? layout.discardPile.y,
        width,
        height,
      )
      .setRectangleDropZone(width, height)
      .setData("zoneType", "DISCARD" as ZoneType);
  }

  moveDiscardDropZone(x: number, y: number): void {
    if (this.discardDropZone) {
      this.discardDropZone.setPosition(x, y);
    }
  }

  /**
   * Get the discard drop zone
   */
  getDiscardDropZone(): Phaser.GameObjects.Zone | null {
    return this.discardDropZone;
  }

  // ===========================================================================
  // PUBLIC API - CONTROL
  // ===========================================================================

  /**
   * Enable or disable drag functionality
   */
  setEnabled(enabled: boolean): void {
    this.isDragEnabled = enabled;
  }

  /**
   * Check if drag is enabled
   */
  isEnabled(): boolean {
    return this.isDragEnabled;
  }

  /**
   * Make a game object draggable
   */
  makeDraggable(
    gameObject: Phaser.GameObjects.Image,
    draggable: boolean = true,
  ): void {
    this.scene.input.setDraggable(gameObject, draggable);
  }

  // ===========================================================================
  // PUBLIC API - UTILITIES
  // ===========================================================================

  /**
   * Snap a card back to its original position with animation
   */
  snapBack(cardGO: CardGameObject, animate: boolean = true): void {
    const origX = cardGO.getData("origX") as number;
    const origY = cardGO.getData("origY") as number;

    if (animate) {
      this.scene.tweens.killTweensOf(cardGO);
      this.scene.tweens.add({
        targets: cardGO,
        x: origX,
        y: origY,
        duration: 150,
        ease: "Back.easeOut",
        onUpdate: () => snapTweenPosition(cardGO),
      });
    } else {
      cardGO.setPosition(origX, origY);
    }
  }

  /**
   * Check if a drop would be valid based on current game state
   */
  canDropOnDiscard(): DropResult {
    const phase = this.callbacks.getCurrentPhase();

    if (phase !== GamePhase.MELD && phase !== GamePhase.DISCARD) {
      return { success: false, error: "Draw a card first!" };
    }

    if (!this.callbacks.isMyTurn()) {
      return { success: false, error: "Not your turn!" };
    }

    return { success: true };
  }

  /**
   * Check if a drop on meld would be valid
   */
  canDropOnMeld(): DropResult {
    const phase = this.callbacks.getCurrentPhase();

    if (phase === GamePhase.DRAW) {
      return { success: false, error: "Draw a card first!" };
    }

    if (!this.callbacks.isMyTurn()) {
      return { success: false, error: "Not your turn!" };
    }

    return { success: true };
  }

  // ===========================================================================
  // PUBLIC API - CLEANUP
  // ===========================================================================

  /**
   * Destroy all managed objects and listeners
   */
  destroy(): void {
    this.teardown();

    if (this.discardDropZone) {
      this.discardDropZone.removeAllListeners();
      this.discardDropZone.destroy();
      this.discardDropZone = null;
    }
  }

  resetForNewRound(): void {
    // Destroy discard zone and highlight
    if (this.discardDropZone) {
      this.discardDropZone.removeAllListeners();
      this.discardDropZone.destroy();
      this.discardDropZone = null;
    }

    // Ensure drag remains enabled
    this.isDragEnabled = true;
  }

  // ===========================================================================
  // PRIVATE - EVENT HANDLERS
  // ===========================================================================

  private onDragStart(
    pointer: Phaser.Input.Pointer,
    gameObject: CardGameObject,
  ): void {
    if (!this.isDragEnabled) return;
    this.isDragging = true;

    this.scene.tweens.killTweensOf(gameObject);
    // Store original position for snap-back. Snapped here rather than at each
    // consumer: this is the card's resting slot, and every path that puts it
    // back (animated snap-back, the immediate one, the multiplayer handler and
    // the two undo dialogs) reassigns these values verbatim. A fractional
    // origin would leave the card permanently off the pixel grid.
    gameObject.setData("origX", snapPx(gameObject.x));
    gameObject.setData("origY", snapPx(gameObject.y));
    gameObject.setData("wasDropped", false);

    // Bring to front while dragging
    gameObject.setDepth(DROP_ZONE_CONFIG.DRAG_DEPTH);

    // Deselect if selected (can't drag selected cards)
    if (this.callbacks.isCardSelected(gameObject)) {
      this.callbacks.onCardDeselect(gameObject);
    }
  }

  private onDrag(
    pointer: Phaser.Input.Pointer,
    gameObject: CardGameObject,
    dragX: number,
    dragY: number,
  ): void {
    if (!this.isDragEnabled) return;

    // Snap to whole canvas pixels. Cards are drawn 1:1 from a NEAREST atlas, so
    // a fractional position makes the GPU duplicate and drop texels; the pattern
    // changes with every pointer sample, which is the crawling, muddy edge
    // visible while a card is moved. The pointer itself reports fractions of a
    // canvas pixel, so this also keeps the card from jittering sub-pixel.
    gameObject.setPosition(snapPx(dragX), snapPx(dragY));
  }

  private onDragEnd(
    pointer: Phaser.Input.Pointer,
    gameObject: CardGameObject,
  ): void {
    // Reset depth
    gameObject.setDepth(DEPTHS.CARDS);

    this.isDragging = false;

    const wasDropped = gameObject.getData("wasDropped");
    gameObject.setData("wasDropped", false);

    // A drop handler has already reflowed the hand for its new state (reorder,
    // discard or meld). Reflowing again here starts a second tween batch on the
    // same sprites while the first is still animating, which makes the cards
    // visibly re-ease mid-flight. Only the "dropped nowhere" case needs it.
    if (wasDropped) return;

    this.callbacks.updateHandDisplay?.();
    this.callbacks.updateHandDropZones?.();
    this.snapBack(gameObject, false);
  }

  private onDrop(
    pointer: Phaser.Input.Pointer,
    gameObject: CardGameObject,
    dropZone: Phaser.GameObjects.Zone,
  ): void {
    gameObject.setData("wasDropped", true);

    // The drop handlers below mutate the hand (discard, meld, reorder) and then
    // call updateHandDisplay(), which bails out while `isDragging` is true. The
    // DRAG_END that would normally clear that flag is suppressed whenever the
    // handler destroys or disables the sprite mid-drop (Phaser skips emitting
    // DRAG_END once `gameObject.input.enabled` is false) — which is exactly what
    // a successful discard does. So clear the flag here, at the real end of the
    // drag, to let those reflow calls run and close the gap immediately.
    this.isDragging = false;

    const zoneType = dropZone.getData("zoneType") as ZoneType;

    try {
      switch (zoneType) {
        case "CARDS_IN_HAND":
          this.handleDropOnHand(gameObject, dropZone);
          break;
        case "DISCARD":
          this.handleDropOnDiscard(gameObject);
          break;
        case "MELD_TABLE":
          this.handleDropOnMeld(gameObject, dropZone);
          break;
        default:
          // Unknown zone type - snap back
          this.snapBack(gameObject);
      }
    } catch (err) {
      console.error("Drop handler failed", err);
      this.snapBack(gameObject);
    }
  }

  // ===========================================================================
  // PRIVATE - DROP HANDLERS
  // ===========================================================================

  private handleDropOnHand(
    cardGO: CardGameObject,
    dropZone: Phaser.GameObjects.Zone,
  ): void {
    const targetIndex = dropZone.getData("positionIndex") as number;
    const currentIndex = this.callbacks.getCardSpriteIndex(cardGO);

    if (currentIndex === -1 || currentIndex === targetIndex) {
      // No reorder needed, just update display
      this.callbacks.updateHandDisplay();
      return;
    }

    // Delegate reorder to scene
    this.callbacks.onHandReorder(currentIndex, targetIndex);
  }

  private handleDropOnDiscard(cardGO: CardGameObject): void {
    // Validate drop
    const validation = this.canDropOnDiscard();

    if (!validation.success) {
      this.callbacks.showMessage(validation.error!);
      this.snapBack(cardGO);
      return;
    }

    // Get card data
    const card = cardGO.cardData as Card;

    if (!card) {
      console.error("No card data on sprite");
      this.snapBack(cardGO);
      return;
    }

    // Delegate actual discard handling to scene
    this.callbacks.onDiscardDrop(card, cardGO);
  }

  private handleDropOnMeld(
    cardGO: CardGameObject,
    dropZone: Phaser.GameObjects.Zone,
  ): void {
    // Validate drop
    const validation = this.canDropOnMeld();

    if (!validation.success) {
      this.callbacks.showMessage(validation.error!);
      this.snapBack(cardGO);
      return;
    }

    // Get drop zone data
    const meldIndex = dropZone.getData("meldIndex") as number;
    const meldOwner = dropZone.getData("playerIndex") as string | number;

    // Get card data
    const card = cardGO.cardData as Card;

    if (!card) {
      console.error("No card data on sprite");
      this.snapBack(cardGO);
      return;
    }

    // Delegate actual meld handling to scene
    this.callbacks.onMeldDrop(card, cardGO, meldOwner, meldIndex);
  }
}
