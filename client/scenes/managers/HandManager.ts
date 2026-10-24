// client/scenes/managers/HandManager.ts
import * as Phaser from "phaser";
import { Card } from "../../lib/card";
import { CardData } from "../../../shared/types/socket-events";
import { MeldValidator, GAME_CONFIG } from "../../../shared";
import { DEPTHS, ASSET_KEYS } from "../common";
import { LayoutMetrics } from "../../lib/layout-manager";
import type { DragDropManager } from "./DragDropManager";
import {
  decideHandReflow,
  tweenEndsAt,
  REFLOW_TOLERANCE,
  type TweenDataLike,
} from "./hand-reflow";
import { planHandSync } from "./hand-reconcile";
import { planHandSlots, snapPx, snapTweenPosition } from "./hand-layout";
import { computeGameLayout } from "./game-layout";

// =============================================================================
// CONSTANTS
// =============================================================================

interface HandScene extends Phaser.Scene {
  dragDropManager: DragDropManager;
}

const SUIT_FRAMES: Record<string, number> = {
  HEART: 26,
  DIAMOND: 13,
  SPADE: 39,
  CLUB: 0,
  JOKER_RED: 52,
  JOKER_BLACK: 53,
};

export const HAND_LAYOUT = {
  MAX_HAND_WIDTH_RATIO: 1, // Use 90% of screen width
  /** Cards never squeeze closer than this fraction of their own width. */
  MIN_SPACING_RATIO: 0.2,
  ANIMATION_DURATION: 300,
} as const;

// =============================================================================
// TYPES
// =============================================================================

export interface CardGameObject extends Phaser.GameObjects.Image {
  cardData?: Card | CardData;
  labelText?: Phaser.GameObjects.Text;
}

export interface HandLayout {
  startX: number;
  spacing: number;
  numCards: number;
}

export interface SelectionValidation {
  isValid: boolean;
  validMelds: Card[][];
  error?: string;
}

export interface HandReflowOptions {
  /** Tween length; defaults to the distance-based `reflowDuration()`. */
  duration?: number;
  /** Tween easing; defaults to `Sine.easeOut`. */
  ease?: string;
}

export interface ReconcileOptions {
  /**
   * Where a card that has no sprite yet should enter from (draw pile, discard
   * pile, finishing card, ...). Returning null falls back to the hand's centre.
   */
  sourcePosition?: (
    cardId: string,
    card: Card,
  ) => { x: number; y: number } | null;
  /**
   * Animate newly created cards in from their source. Defaults to true when the
   * hand already had sprites (an incremental update) and false when it was
   * empty (first deal, round start, undo restore) — there is nothing to flow
   * from in those cases.
   */
  animateNew?: boolean;
}

// =============================================================================
// HAND MANAGER
// =============================================================================

/**
 * Manages the player's hand - card sprites, selection, layout, and drop zones.
 *
 * Responsibilities:
 * - Creating and destroying card sprites
 * - Managing card selection state
 * - Calculating and animating hand layout
 * - Managing hand drop zones for reordering
 * - Validating meld selections
 */
export class HandManager {
  private scene: Phaser.Scene;
  // Card state
  private handSprites: CardGameObject[] = [];
  private handCards: Card[] = [];
  private selectedCards: Set<CardGameObject> = new Set();
  private handDropZones: Phaser.GameObjects.Zone[] = [];
  /**
   * Cards still playing their entry animation. They are skipped by
   * `updateHandDisplay` so a concurrent reflow cannot kill or restart it.
   */
  private pendingDraw: Set<CardGameObject> = new Set();

  // Meld validation state
  private currentValidMelds: Card[][] = [];

  // Configuration callbacks
  private isMultiplayer: () => boolean;
  private getCardId: (card: Card) => string;

  private hasPlayerOpened: () => boolean;
  private onSelectionChanged?: () => void;
  private getLayoutMetrics: () => LayoutMetrics;
  private destroyed: boolean = false;

  constructor(
    scene: Phaser.Scene,
    config: {
      isMultiplayer: () => boolean;
      getCardId: (card: Card) => string;
      hasPlayerOpened: () => boolean;
      onSelectionChanged?: () => void;
      getLayoutMetrics: () => LayoutMetrics;
    },
  ) {
    this.scene = scene;
    this.isMultiplayer = config.isMultiplayer;
    this.getCardId = config.getCardId;
    this.hasPlayerOpened = config.hasPlayerOpened;
    this.onSelectionChanged = config.onSelectionChanged;
    this.getLayoutMetrics = config.getLayoutMetrics;
  }

  // ===========================================================================
  // PUBLIC API - HAND MANAGEMENT
  // ===========================================================================

  /**
   * Get current hand cards
   */
  getHandCards(): Card[] {
    return [...this.handCards];
  }

  /**
   * Get current hand sprites
   */
  getHandSprites(): CardGameObject[] {
    return [...this.handSprites];
  }

  /**
   * Set the hand data and reconcile the visuals.
   */
  setHand(cards: Card[]): void {
    this.reconcile(cards, { animateNew: false });
  }

  /**
   * Add a card to the hand.
   */
  addCard(card: Card, fromX?: number, fromY?: number): CardGameObject {
    const { width } = this.scene.scale;
    const origin = {
      x: fromX ?? width / 2,
      y: fromY ?? this.getHandY(),
    };

    const sprites = this.reconcile([...this.handCards, card], {
      sourcePosition: (cardId) => (cardId === card.id ? origin : null),
      animateNew: true,
    });

    return (
      sprites.find((sprite) => (sprite.cardData as Card)?.id === card.id) ??
      sprites[sprites.length - 1]
    );
  }

  /**
   * Reconcile the hand sprites with `cards`.
   *
   * This is the single render path for the hand: full snapshot, incremental
   * add, and removal all go through it. Cards are matched by id, so a card that
   * survives an update keeps its sprite (selection tint, bound listeners and
   * in-flight animation included) instead of being destroyed and recreated.
   * Only genuinely new cards get an entry animation, and only genuinely gone
   * cards are destroyed.
   */
  reconcile(cards: Card[], options: ReconcileOptions = {}): CardGameObject[] {
    const animateNew = options.animateNew ?? this.handSprites.length > 0;
    const desiredKeys = cards.map((card) => card.id);
    const existingKeys = this.handSprites.map(
      (sprite) => (sprite.cardData as Card)?.id ?? "",
    );
    const plan = planHandSync(existingKeys, desiredKeys);

    const spritesByKey = new Map<string, CardGameObject>();
    this.handSprites.forEach((sprite) => {
      const key = (sprite.cardData as Card)?.id;
      if (!key || spritesByKey.has(key)) {
        // A sprite without card data, or a duplicate for the same card, has no
        // slot in the reconciled hand.
        this.selectedCards.delete(sprite);
        this.pendingDraw.delete(sprite);
        this.destroyCardSafely(sprite);
        return;
      }
      spritesByKey.set(key, sprite);
    });

    for (const key of plan.remove) {
      const sprite = spritesByKey.get(key);
      if (!sprite) continue;
      spritesByKey.delete(key);
      this.selectedCards.delete(sprite);
      this.pendingDraw.delete(sprite);
      this.destroyCardSafely(sprite);
    }

    const nextSprites: CardGameObject[] = [];
    const created: Array<{ sprite: CardGameObject; index: number }> = [];

    cards.forEach((card, index) => {
      const existing = spritesByKey.get(card.id);
      if (existing) {
        this.syncSpriteToCard(existing, card);
        nextSprites.push(existing);
        return;
      }

      const origin = options.sourcePosition?.(card.id, card) ?? {
        x: this.scene.scale.width / 2,
        y: this.getHandY(),
      };
      const sprite = this.createCardSprite(card, origin.x, origin.y);
      this.makeCardInteractive(sprite);
      spritesByKey.set(card.id, sprite);
      nextSprites.push(sprite);
      created.push({ sprite, index });
    });

    this.handCards = [...cards];
    this.handSprites = nextSprites;

    if (created.length > 0) {
      const layout = this.calculateHandLayout();
      const handY = this.getHandY();
      for (const { sprite, index } of created) {
        const targetX = layout.startX + index * layout.spacing;
        if (animateNew) {
          this.animateNewCard(sprite, targetX, handY);
        } else {
          // A full hand replacement (deal, round start, undo) lays the cards
          // out directly instead of flying them in from a single point.
          sprite.setPosition(targetX, handY);
        }
      }
    }

    // Existing cards may have shifted slots; new ones are owned by their entry
    // tween and skipped here.
    this.updateHandDisplay();
    this.updateHandDropZones();

    // A card entering or leaving the hand changes what the current selection
    // can meld (and may invalidate the "lay melds" button), so re-check it.
    if (
      this.selectedCards.size > 0 &&
      (created.length > 0 ||
        plan.remove.length > 0 ||
        plan.duplicates.length > 0)
    ) {
      this.validateCurrentSelection();
    }

    return nextSprites;
  }

  /**
   * Keep an existing sprite in sync with the card data of the same id (frame
   * can change if the server re-sends a card as a different value, and the
   * data reference must reflect the newest snapshot).
   */
  private syncSpriteToCard(sprite: CardGameObject, card: Card): void {
    sprite.cardData = card;
    const frame = this.getCardFrame(card);
    if (sprite.getData("cardFrame") !== frame) {
      sprite.setFrame(frame).setData("cardFrame", frame);
    }
  }

  /**
   * Detach a card from the hand by card data, without destroying it, so the
   * caller can animate it (e.g. to the discard pile) or hand it to the meld
   * table. The caller owns the returned sprite and must destroy it when done.
   */
  removeCard(card: Card): CardGameObject | null {
    const index = this.handSprites.findIndex(
      (go) => (go.cardData as Card)?.id === card.id,
    );

    if (index === -1) return null;

    const cardGO = this.handSprites[index];
    this.handSprites.splice(index, 1);
    this.handCards.splice(index, 1);

    // Remove from selection if selected
    if (this.selectedCards.has(cardGO)) {
      this.selectedCards.delete(cardGO);
    }
    this.pendingDraw.delete(cardGO);

    return cardGO;
  }

  /**
   * Detach cards that match the given IDs without destroying them, so the
   * caller can adopt the sprites (e.g. move them onto the meld table).
   * The caller owns the returned sprites and must destroy them when done.
   */
  removeCardsByIds(cardIds: Set<string>): CardGameObject[] {
    const removed: CardGameObject[] = [];

    this.handSprites = this.handSprites.filter((sprite) => {
      const card = sprite.cardData as Card;
      if (card && cardIds.has(card.id)) {
        removed.push(sprite);
        this.selectedCards.delete(sprite);
        this.pendingDraw.delete(sprite);
        sprite.clearTint();
        return false;
      }
      return true;
    });

    this.handCards = this.handCards.filter((card) => !cardIds.has(card.id));
    this.updateHandDisplay();
    this.updateHandDropZones();

    return removed;
  }

  /**
   * Reorder card in hand (for drag-drop reordering)
   */
  reorderCard(fromIndex: number, toIndex: number): void {
    if (fromIndex === toIndex) return;
    if (fromIndex < 0 || fromIndex >= this.handSprites.length) return;
    if (toIndex < 0 || toIndex >= this.handSprites.length) return;

    // Update sprites array
    const [movedSprite] = this.handSprites.splice(fromIndex, 1);
    this.handSprites.splice(toIndex, 0, movedSprite);

    // Update cards array
    const [movedCard] = this.handCards.splice(fromIndex, 1);
    this.handCards.splice(toIndex, 0, movedCard);

    this.updateHandDisplay();
    this.updateHandDropZones();
  }

  /**
   * Find sprite by card index in hand
   */
  getSpriteByIndex(index: number): CardGameObject | null {
    return this.handSprites[index] ?? null;
  }

  /**
   * Find sprite index for a card game object
   */
  getSpriteIndex(cardGO: CardGameObject): number {
    return this.handSprites.indexOf(cardGO);
  }

  // ===========================================================================
  // PUBLIC API - SELECTION
  // ===========================================================================

  /**
   * Handle card click - toggles selection
   */
  handleCardClick(cardGO: CardGameObject): void {
    if (this.selectedCards.has(cardGO)) {
      const card = cardGO.cardData as Card;
      if (card) {
        const meldContainingCard = this.findMeldContainingCard(card);
        if (meldContainingCard) {
          this.deselectEntireMeld(meldContainingCard);
        } else {
          this.deselectCard(cardGO);
        }
      } else {
        this.deselectCard(cardGO);
      }
    } else {
      this.selectCard(cardGO);
    }

    this.validateCurrentSelection();
  }

  findCardSprite(card: Card): CardGameObject | null {
    return (
      this.handSprites.find((go) => (go.cardData as Card)?.id === card.id) ||
      null
    );
  }

  /**
   * Select a card
   */
  selectCard(cardGO: CardGameObject): void {
    this.selectedCards.add(cardGO);
    // Soft warm tint — flags selection without washing out the card face.
    cardGO.setTint(0xffe08a);

    // Lift only through the normal reflow: killing the card's tweens here used
    // to freeze any in-flight horizontal move wherever it happened to be, and
    // the card then sat between its old and new slot until something else
    // reflowed the hand. The reflow targets `handY - 10` for selected cards, so
    // one retarget handles both axes.
    this.updateHandDisplay({ duration: 100, ease: "Back.easeOut" });

    this.scene.input.setDraggable(cardGO, false);
  }

  /**
   * Deselect a card
   */
  deselectCard(cardGO: CardGameObject): void {
    this.selectedCards.delete(cardGO);
    cardGO.clearTint();

    this.updateHandDisplay({ duration: 100, ease: "Back.easeOut" });

    this.scene.input.setDraggable(cardGO, true);
  }

  /**
   * Clear all selections
   */
  clearSelection(): void {
    const handY = this.getHandY();

    this.selectedCards.forEach((cardGO) => {
      cardGO.clearTint();
      cardGO.setY(handY);
      if (cardGO.input) {
        // Selection is being cleared, so the card is selectable/draggable again.
        this.scene.input.setDraggable(cardGO, true);
      }
    });
    this.selectedCards.clear();
    this.currentValidMelds = [];
    this.onSelectionChanged?.();
  }

  clearHand(): void {
    // Destroy all card sprites
    this.handSprites.forEach((sprite) => {
      this.scene.tweens.killTweensOf(sprite);
      sprite.removeAllListeners();
      sprite.destroy();
    });
    this.handSprites = [];
    this.handCards = [];
    this.pendingDraw.clear();

    // Clear drop zones
    this.handDropZones.forEach((zone) => zone.destroy());
    this.handDropZones = [];

    // Clear selection
    this.clearSelection();
  }

  /**
   * Get selected cards in hand order
   */
  getSelectedCardsInOrder(): Card[] {
    const selectedWithIndices: Array<{ card: Card; index: number }> = [];

    this.handSprites.forEach((cardGO, handIndex) => {
      if (this.selectedCards.has(cardGO)) {
        const card = cardGO.cardData as Card;
        if (card) {
          selectedWithIndices.push({ card, index: handIndex });
        }
      }
    });

    selectedWithIndices.sort((a, b) => a.index - b.index);
    return selectedWithIndices.map((item) => item.card);
  }

  /**
   * Get the current valid melds from selection
   */
  getCurrentValidMelds(): Card[][] {
    return this.currentValidMelds;
  }

  /**
   * Check if any cards are selected
   */
  hasSelection(): boolean {
    return this.selectedCards.size > 0;
  }

  /**
   * Get selected card count
   */
  getSelectionCount(): number {
    return this.selectedCards.size;
  }

  /**
   * Check if a specific card is selected
   */
  isSelected(cardGO: CardGameObject): boolean {
    return this.selectedCards.has(cardGO);
  }

  // ===========================================================================
  // PUBLIC API - DISPLAY
  // ===========================================================================

  /**
   * Update hand display positions with animation.
   *
   * This is called several times per reorder — the optimistic drop, the drag
   * end, and then the server acknowledgement — so it must be idempotent. A card
   * that is already *heading* for the same spot is left alone, not restarted:
   * killing and recreating its tween mid-flight resets `Sine.easeOut` back to
   * its fast start, so the card visibly decelerates and then lurches again.
   * That repeated restart is what made reordering feel like it was stuttering.
   */
  updateHandDisplay(options: HandReflowOptions = {}): void {
    if ((this.scene as HandScene).dragDropManager?.isDragging) return;
    const layout = this.calculateHandLayout();
    if (layout.numCards === 0) return;

    const handY = this.getHandY();
    const ease = options.ease ?? "Sine.easeOut";
    const metrics = this.getLayoutMetrics();

    this.handSprites.forEach((sprite, index) => {
      // A card that is still flying in from the deck owns its own animation.
      // If that tween was killed elsewhere, fall through and place it normally.
      if (this.pendingDraw.has(sprite)) {
        if (this.scene.tweens.getTweensOf(sprite).length > 0) return;
        this.pendingDraw.delete(sprite);
      }

      const finalX = layout.startX + index * layout.spacing;
      const isSelected = this.selectedCards.has(sprite);
      const finalY = isSelected ? handY - 10 : handY;

      // Card size is owned by the metrics, so a resize (or a sprite that picked
      // up a scale elsewhere) cannot leave hand cards a different size from the
      // melds and piles.
      if (
        sprite.displayWidth !== metrics.cardWidth ||
        sprite.displayHeight !== metrics.cardHeight
      ) {
        sprite.setDisplaySize(metrics.cardWidth, metrics.cardHeight);
      }

      sprite.setData("cardIndex", index);
      sprite.setData("zoneType", "CARDS_IN_HAND");

      const target = { x: finalX, y: finalY };
      // Already there (e.g. the ack that follows a completed reorder), or
      // already heading there: leave it alone instead of restarting its easing.
      const action = decideHandReflow(
        { x: sprite.x, y: sprite.y },
        target,
        this.isHeadingTo(sprite, finalX, finalY),
      );
      if (action !== "retarget") return;

      this.scene.tweens.killTweensOf(sprite);
      this.setReflowTarget(sprite, finalX, finalY);
      this.scene.tweens.add({
        targets: sprite,
        x: finalX,
        y: finalY,
        // Flat duration. This was briefly scaled with the travel distance, but
        // that shortened a one-slot reorder to ~165 ms, which reads as a snap
        // rather than a slide — especially next to the 300 ms draw animation
        // running at the same time.
        duration: options.duration ?? HAND_LAYOUT.ANIMATION_DURATION,
        ease,
        // Stay on the pixel grid for the whole slide, not just at the ends.
        onUpdate: () => snapTweenPosition(sprite),
        onComplete: () => this.clearReflowTarget(sprite, finalX, finalY),
      });
    });
  }

  /**
   * Does an in-flight tween already end exactly at this point?
   *
   * Phaser only fills in a tween's `end` values on its first update tick, so a
   * tween created in the current tick reports `0,0` and looks like it is not
   * heading anywhere. That used to cause fresh tweens to be killed and
   * recreated until something else moved the card. The intended target is now
   * recorded on the sprite when the tween starts, with the tween data as a
   * fallback for animations started outside this manager.
   */
  private isHeadingTo(sprite: CardGameObject, x: number, y: number): boolean {
    const tweens = this.scene.tweens.getTweensOf(sprite);
    if (tweens.length === 0) {
      this.clearReflowTarget(sprite);
      return false;
    }

    const targetX = sprite.getData("reflowTargetX");
    const targetY = sprite.getData("reflowTargetY");
    if (typeof targetX === "number" && typeof targetY === "number") {
      return (
        Math.abs(targetX - x) < REFLOW_TOLERANCE &&
        Math.abs(targetY - y) < REFLOW_TOLERANCE
      );
    }

    for (const tween of tweens) {
      const data = tween.data as TweenDataLike[] | undefined;
      if (Array.isArray(data) && tweenEndsAt(data, { x, y })) return true;
    }
    return false;
  }

  private setReflowTarget(sprite: CardGameObject, x: number, y: number): void {
    sprite.setData("reflowTargetX", x);
    sprite.setData("reflowTargetY", y);
  }

  private clearReflowTarget(
    sprite: CardGameObject,
    x?: number,
    y?: number,
  ): void {
    if (typeof x === "number" && typeof y === "number") {
      const targetX = sprite.getData("reflowTargetX");
      const targetY = sprite.getData("reflowTargetY");
      // A newer reflow may already own the sprite; only clear our own target.
      if (targetX !== x || targetY !== y) return;
    }
    sprite.setData("reflowTargetX", undefined);
    sprite.setData("reflowTargetY", undefined);
  }

  /** Animate a newly created card from its source into its hand slot. */
  private animateNewCard(sprite: CardGameObject, x: number, y: number): void {
    this.pendingDraw.add(sprite);
    this.setReflowTarget(sprite, x, y);

    // Position only: `setDisplaySize` in `createCardSprite` owns the card size.
    // Tweening `scaleX`/`scaleY` towards a scale factor used to reset the
    // sprite to the atlas raster, so hand cards came out smaller than the
    // melds and piles even though the metrics said otherwise.
    this.scene.tweens.add({
      targets: sprite,
      x,
      y,
      duration: HAND_LAYOUT.ANIMATION_DURATION,
      ease: "Back.easeOut",
      onStart: () => sprite.setDepth(30),
      onUpdate: () => snapTweenPosition(sprite),
      onComplete: () => {
        this.pendingDraw.delete(sprite);
        this.clearReflowTarget(sprite, x, y);
        this.updateHandDisplay();
        this.updateHandDropZones();
      },
    });
  }

  /**
   * Update drop zones for hand reordering
   */
  updateHandDropZones(): void {
    if (this.destroyed || !this.scene?.sys?.displayList) return;
    if ((this.scene as HandScene).dragDropManager?.isDragging) return;
    const m = this.getLayoutMetrics();

    const layout = this.calculateHandLayout();
    const count = layout.numCards;

    // Trim extra zones (this also covers the empty-hand case).
    while (this.handDropZones.length > count) {
      this.handDropZones.pop()!.destroy();
    }

    if (count === 0) return;

    const handY = this.getHandY();
    const zoneWidth = m.cardWidth;
    const zoneHeight = m.cardHeight;

    // Update zones in place; recreating them re-registers input hit areas.
    this.handSprites.forEach((sprite, index) => {
      const finalX = layout.startX + index * layout.spacing;
      const existing = this.handDropZones[index];

      if (existing) {
        if (
          Math.abs(existing.x - finalX) > 0.01 ||
          Math.abs(existing.y - handY) > 0.01
        ) {
          existing.setPosition(finalX, handY);
        }
        // `setRectangleDropZone` allocates a fresh hit-area Rectangle, so only
        // pay for it when the card size actually changed (window resize). A
        // plain reorder only moves the zone, which `setPosition` already did.
        if (
          Math.abs(existing.width - zoneWidth) > 0.01 ||
          Math.abs(existing.height - zoneHeight) > 0.01
        ) {
          existing
            .setSize(zoneWidth, zoneHeight)
            .setRectangleDropZone(zoneWidth, zoneHeight);
        }
        existing.setData("positionIndex", index);
        return;
      }

      const zone = this.scene.add
        .zone(finalX, handY, zoneWidth, zoneHeight)
        .setRectangleDropZone(zoneWidth, zoneHeight)
        .setOrigin(0)
        .setData({
          zoneType: "CARDS_IN_HAND",
          positionIndex: index,
        })
        .setDepth(-1);

      this.handDropZones.push(zone);
    });
  }

  /**
   * Get hand drop zones
   */
  getHandDropZones(): Phaser.GameObjects.Zone[] {
    return this.handDropZones;
  }

  /**
   * Handle screen resize - reposition and rescale all cards
   */
  public handleResize(metrics?: LayoutMetrics): void {
    if (this.destroyed || !this.scene?.sys?.displayList) return;

    // Recalculate and update all positions
    this.updateHandDisplay();
    this.updateHandDropZones();
  }

  // ===========================================================================
  // PUBLIC API - UTILITIES
  // ===========================================================================

  /**
   * Get the frame number for a card
   */

  getCardFrame(card: Card | CardData): number {
    let frameIndex = 0;
    if (
      card.value === 14 ||
      card.suit === "JOKER_RED" ||
      card.suit === "JOKER_BLACK"
    ) {
      frameIndex = card.suit === "JOKER_RED" ? 52 : 53;
    } else {
      frameIndex = (SUIT_FRAMES[card.suit] || 0) + card.value - 1;
    }
    // Validate that this frame index exists in the texture
    const texture = this.scene.textures.get(ASSET_KEYS.CARDS);
    if (texture && texture.source[0] && frameIndex < texture.frameTotal) {
      return frameIndex;
    }
    console.warn(`Frame index ${frameIndex} not ready, using back (index 0)`);
    return 0; // fallback to card back (assuming frame 0 is back)
  }

  // Optional: check texture readiness
  public isCardTextureReady(): boolean {
    const tex = this.scene.textures.get(ASSET_KEYS.CARDS);
    return tex && tex.frameTotal > 54; // ensure all frames loaded
  }

  /**
   * Create a card sprite (public for external use like draw animations)
   */
  createCardSprite(
    card: Card | CardData,
    x: number,
    y: number,
  ): CardGameObject {
    const frame = this.getCardFrame(card);

    const sprite = this.scene.add
      .image(x, y, ASSET_KEYS.CARDS, frame)
      .setOrigin(0)
      .setDisplaySize(
        this.getLayoutMetrics().cardWidth,
        this.getLayoutMetrics().cardHeight,
      )
      .setInteractive()
      .setData({
        cardId: card.id,
        cardFrame: frame,
        isSelected: false,
      }) as CardGameObject;

    if ((card as Card).isFaceUp) {
      this.scene.input.setDraggable(sprite);
    }

    sprite.setDepth(DEPTHS.CARDS);
    sprite.cardData = card;

    return sprite;
  }

  /**
   * Make a card interactive (clickable, draggable)
   */
  makeCardInteractive(cardGO: CardGameObject): void {
    // Re-binding would stack a second pointerup handler, and every click would
    // then select and immediately deselect the card.
    if (cardGO.getData("interactionBound")) return;
    cardGO.setData("interactionBound", true);

    cardGO.setInteractive({ useHandCursor: true });
    this.scene.input.setDraggable(cardGO, true);

    let pointerDownTime = 0;
    let pointerDownPos = { x: 0, y: 0 };

    cardGO.on("pointerdown", (pointer: Phaser.Input.Pointer) => {
      pointerDownTime = this.scene.time.now;
      pointerDownPos = { x: pointer.x, y: pointer.y };
    });

    cardGO.on("pointerup", (pointer: Phaser.Input.Pointer) => {
      const distance = Phaser.Math.Distance.Between(
        pointerDownPos.x,
        pointerDownPos.y,
        pointer.x,
        pointer.y,
      );
      const duration = this.scene.time.now - pointerDownTime;

      // Click (not drag) - toggle selection
      if (distance < 10 && duration < 300) {
        this.handleCardClick(cardGO);
      }
    });
  }

  /**
   * Safely destroy a card game object
   */
  destroyCardSafely(cardGO: Phaser.GameObjects.Image | CardGameObject): void {
    if (!cardGO || !cardGO.scene) return;

    const handSprite = cardGO as CardGameObject;
    this.pendingDraw.delete(handSprite);
    this.selectedCards.delete(handSprite);
    this.clearReflowTarget(handSprite);

    this.scene.tweens.killTweensOf(cardGO);
    cardGO.removeAllListeners();

    try {
      this.scene.input.setDraggable(cardGO, false);
    } catch (e) {
      // Ignore
    }

    // Destroy label text if exists
    if ((cardGO as CardGameObject).labelText) {
      (cardGO as CardGameObject).labelText!.destroy();
    }

    cardGO.destroy();
  }

  /**
   * Clean up all hand resources
   */
  destroy(): void {
    this.destroyed = true;
    this.handSprites.forEach((sprite) => this.destroyCardSafely(sprite));
    this.handSprites = [];
    this.handCards = [];
    this.selectedCards.clear();
    this.pendingDraw.clear();
    this.handDropZones.forEach((zone) => zone.destroy());
    this.handDropZones = [];
    this.currentValidMelds = [];
  }

  // ===========================================================================
  // PRIVATE - LAYOUT CALCULATION
  // ===========================================================================

  private getHandY(): number {
    const m = this.getLayoutMetrics();

    // The hand rests on the bottom of the safe zone and grows upward, so a
    // larger card can never leave it. Geometry lives in `game-layout` so the
    // meld button's clearance above the hand is derived, not hand-maintained.
    // Snapped: a card sprite at a fractional y duplicates and drops texels,
    // which is what makes a dragged card look muddy.
    return snapPx(computeGameLayout(m).hand.top);
  }

  private calculateHandLayout(): HandLayout {
    const m = this.getLayoutMetrics();
    const numCards = this.handSprites.length;
    const geometry = computeGameLayout(m);
    const safeZone = m.safeZone;

    if (numCards === 0) {
      return {
        startX: safeZone.centerX,
        spacing: 0,
        numCards: 0,
      };
    }

    // Snapped to whole pixels — see `planHandSlots`.
    const slots = planHandSlots({
      centerX: safeZone.centerX,
      count: numCards,
      cardWidth: geometry.card.width,
      handGap: geometry.hand.step,
      maxWidth: safeZone.width * HAND_LAYOUT.MAX_HAND_WIDTH_RATIO,
      minSpacingRatio: HAND_LAYOUT.MIN_SPACING_RATIO,
    });

    return {
      startX: slots.startX,
      spacing: slots.spacing,
      numCards,
    };
  }

  // ===========================================================================
  // PRIVATE - SELECTION HELPERS
  // ===========================================================================

  private findMeldContainingCard(card: Card): Card[] | null {
    const cardId = this.getCardId(card);

    for (const meld of this.currentValidMelds) {
      const found = meld.some((m) => this.getCardId(m) === cardId);
      if (found) {
        return meld;
      }
    }
    return null;
  }

  private deselectEntireMeld(meld: Card[]): void {
    meld.forEach((card) => {
      const cardId = this.getCardId(card);

      const cardGO = this.handSprites.find((go) => {
        const goCard = go.cardData as Card;
        if (!goCard) return false;
        return this.getCardId(goCard) === cardId;
      });

      if (cardGO && this.selectedCards.has(cardGO)) {
        this.deselectCard(cardGO);
      }
    });
  }

  private validateCurrentSelection(): void {
    const selectedCards = this.getSelectedCardsInOrder();

    if (selectedCards.length < 3) {
      this.currentValidMelds = [];
      this.onSelectionChanged?.();
      return;
    }

    const hasOpened = this.hasPlayerOpened();

    // Convert to CardData for validator
    const cardDataArray = selectedCards.map((card) =>
      this.cardToCardData(card),
    );

    // Use MeldValidator directly
    const validation = MeldValidator.validateMelds(
      cardDataArray,
      hasOpened,
      GAME_CONFIG.OPENING_REQUIREMENT,
    );

    if (validation.isValid && validation.validMelds.length > 0) {
      // Convert CardData[][] back to Card[][] and store
      this.currentValidMelds = this.cardDataMeldsToCards(
        validation.validMelds,
        selectedCards,
      );
      this.updateMeldVisualFeedback(validation);
    } else {
      this.currentValidMelds = [];
      // Show invalid cards with a soft amber wash (palette warning, not neon)
      this.selectedCards.forEach((cardGO) => {
        cardGO.setTint(0xffd08a);
      });
    }

    this.onSelectionChanged?.();
  }

  private cardToCardData(card: Card): CardData {
    return {
      id: this.getCardId(card),
      suit: card.suit,
      value: card.value,
      isFaceUp: card.isFaceUp ?? true,
    };
  }

  private cardDataMeldsToCards(
    meldData: CardData[][],
    selectedCards: Card[],
  ): Card[][] {
    return meldData.map((meld) =>
      meld
        .map((cardData) => {
          return selectedCards.find(
            (card) => this.getCardId(card) === cardData.id,
          );
        })
        .filter((c): c is Card => c !== undefined),
    );
  }

  private updateMeldVisualFeedback(result: {
    validMelds?: CardData[][];
  }): void {
    if (!result.validMelds) return;

    // Map card IDs to meld index
    const cardIdToMeld = new Map<string, number>();
    result.validMelds.forEach((meld: CardData[], meldIndex: number) => {
      meld.forEach((card) => cardIdToMeld.set(card.id, meldIndex));
    });

    // Soft, palette-derived group colors — distinguish melds while keeping
    // the card faces legible (the old 0x00ff00/0x00ffff/0xff00ff were neon).
    const meldColors = [0x8fe08f, 0x8fb8f0, 0xffd98a, 0xc9a3e8];

    this.selectedCards.forEach((cardGO) => {
      const card = cardGO.cardData as Card;
      if (!card) return;

      const cardId = this.getCardId(card);
      const meldIndex = cardIdToMeld.get(cardId);

      if (meldIndex !== undefined) {
        const color = meldColors[meldIndex % meldColors.length];
        cardGO.setTint(color);
      } else {
        cardGO.setTint(0xffd08a); // Invalid - soft amber
      }
    });
  }
}
